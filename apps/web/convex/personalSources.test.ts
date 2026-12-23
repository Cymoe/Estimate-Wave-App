import { describe, expect, it, vi } from "vitest";
import { personalSources, isUsaSkipsRead, personalRequest } from "./lib/personalSources";
import { ReceiptUnavailable, waterfall, type TraceInput } from "./lib/skipTrace";

const company: TraceInput = {
  company: "Example LLC",
  name: "EXAMPLE LLC",
  person: {
    name: "Reyes, Dana",
    title: "Managing Member",
    source: "tx-comptroller",
    address: "10 Test Street Apt 1, Midland, TX 79701",
  },
  mailing: { address: "50 Other Street", city: "Midland", state: "TX", zip: "79701" },
  property: { address: "60 Rental Street", city: "Midland", state: "TX", zip: "79701" },
  requestedFields: ["phone", "email"],
};
const noStreet = { ...company, person: { ...company.person!, address: "Midland, TX" } };
const token = "test-token";
const million = { OUTREACH_MILLIONPHONES_ENABLED: "true", TREG_TOKEN: token };
const good = {
  person: { first_name: "Dana", last_name: "Reyes", company_name: "Example LLC", title: "Owner" },
  phones: [{ number: "+14325550100" }],
  email: "Dana@example.com",
  email_status: "verified",
  credits_charged: 10,
};
function fake(
  env: Record<string, string>,
  data: unknown = good,
  headers: Record<string, string> = { "X-Treg-Cost-Micro": "75000" },
  status = 200,
) {
  const send = vi.fn<typeof fetch>(async () => new Response(JSON.stringify(data), { status, headers }));
  const paid = vi.fn(() => send);
  const vendors = personalSources(env, paid);
  return { send, paid, get: (name: string) => vendors.find((v) => v.name === name)! };
}

describe("Optional paid contact sources", () => {
  it("does not call providers without both opt-in and a metered transport", async () => {
    const { paid, get } = fake({ TREG_TOKEN: token });
    expect(get("millionphones").connected).toBe(false);
    await get("millionphones").trace(company, "email");
    expect(paid).not.toHaveBeenCalled();
    const vendor = personalSources(million).find((v) => v.name === "millionphones")!;
    expect(vendor.connected).toBe(true);
    expect(await vendor.trace(company, "phone")).toEqual({});
  });

  it("uses one metered, pinned Treg request for both missing fields and never marks findings cleared", async () => {
    const { send, paid, get } = fake(million);
    const out = await waterfall(company, [get("millionphones")], ["email", "phone"]);
    expect(paid).toHaveBeenCalledWith("millionphones", false, company);
    expect(send).toHaveBeenCalledTimes(1);
    const [url, init] = send.mock.calls[0];
    const parsed = new URL(String(url));
    expect(parsed.origin + parsed.pathname).toBe("https://treg.to/call/millionphones.people.contact.get");
    expect(Object.fromEntries(parsed.searchParams)).toEqual({
      first_name: "Dana",
      last_name: "Reyes",
      company: "Example LLC",
      phone: "true",
      email: "true",
      verified_only: "true",
    });
    expect(init).toMatchObject({
      method: "GET",
      credentials: "omit",
      redirect: "error",
      headers: { "X-Treg-Token": token },
    });
    expect(out.find((r) => r.field === "email")?.found.emails).toEqual([
      { email: "dana@example.com", source: "millionphones" },
    ]);
    expect(out.find((r) => r.field === "phone")?.found.phones).toEqual([
      { number: "4325550100", line: "personal", type: "unknown", source: "millionphones" },
    ]);
  });

  it("sends field flags, rejects an unwanted field and ignores unsolicited numbers on an email-only call", async () => {
    const { send, get } = fake(million, { ...good, credits_charged: 1 }, { "X-Treg-Cost-Micro": "7500" });
    const email: TraceInput = { ...company, requestedFields: ["email"] };
    const v = get("millionphones");
    expect(await v.trace(email, "phone")).toEqual({});
    expect(send).not.toHaveBeenCalled();
    expect(await v.trace(email, "email")).toEqual({
      emails: [{ email: "dana@example.com", source: "millionphones" }],
    });
    expect(new URL(String(send.mock.calls[0][0])).searchParams.get("phone")).toBe("false");
  });

  it.each([
    { name: "Reyes, Dana", source: "tx-comptroller", title: "Registered agent" },
    { name: "Dana Reyes Jr.", source: "tx-comptroller" },
    { name: "Dana Reyes", source: "tx-comptroller", via: "Other LLC" },
    { name: "Dana Reyes", source: "roll" },
    { name: "D Reyes", source: "tx-comptroller" },
    undefined,
  ])("requires a direct qualified officer for the entity, case %#", async (person) => {
    const { paid, get } = fake(million);
    expect(await get("millionphones").trace({ ...company, person }, "email")).toEqual({});
    expect(paid).not.toHaveBeenCalled();
  });

  it.each([
    { candidates: [good.person], total_matches: 2 },
    { person: { ...good.person, company_name: "Example II LLC" } },
    { person: { ...good.person, first_name: "Danna" } },
    { person: { ...good.person, title: "Former manager" } },
    { person: { ...good.person, suffix: "Sr" } },
    { person: { ...good.person, deceased: true } },
    { phones: [{ number: "4325550100", dnc: true }, { number: "+14325550100" }], email_status: "risky" },
  ])("never reveals a candidate, namesake, blocked number or uncertain email, case %#", async (data) => {
    const { get, send } = fake(million, { ...good, ...data });
    expect(await get("millionphones").trace(company, "email")).toEqual({});
    expect(send).toHaveBeenCalledTimes(1);
  });

  it.each([
    { "X-Treg-Cost-Micro": "75001" },
    { "X-Treg-Cost-Micro": "-1" },
    { "X-Treg-Cost-Micro": "0", "X-Treg-Served-By": "unapproved" },
    { "X-Treg-Cost-Micro": "0", "X-Treg-Ignored-Filters": "company" },
    {},
  ] as Record<string, string>[])("fails closed on an unconfirmed route or cost, case %#", async (headers) => {
    const { get } = fake(million, good, headers);
    await expect(get("millionphones").trace(company, "email")).rejects.toThrow("could not be confirmed");
  });
  it("keeps upstream error text out of the ledger and surfaces a credit hold", async () => {
    const { get } = fake(million, { error: "sensitive" }, {}, 402);
    await expect(get("millionphones").trace(company, "email")).rejects.toThrow(/^Contact source HTTP 402$/);
  });
});

// These URLs are fixtures for an operator-supplied contract, not defaults.
const usa = {
  OUTREACH_USASKIPS_ENABLED: "true",
  USASKIPS_API_KEY: "usk_fixture",
};
const fast = {
  OUTREACH_FASTAPPEND_ENABLED: "true",
  Tracerfy: "tf-fixture",
  OUTREACH_FASTAPPEND_CONTRACT: JSON.stringify({
    url: "https://tracerfy.com/v1/api/fastappend/test-only",
    auth: "bearer",
    format: "lookup-v1",
  }),
};
const search = {
  ...usa,
  OUTREACH_USASKIPS_SEARCH_ENABLED: "true",
  OUTREACH_USASKIPS_SEARCH_CONTRACT: JSON.stringify({
    url: "https://usaskips.com/api/public/v1/test-only-search",
    auth: "bearer",
    format: "search-v1",
  }),
};
const skip = {
  OUTREACH_SKIPREACH_ENABLED: "true",
  SKIPREACH_API_KEY: "fixture",
  OUTREACH_SKIPREACH_CONTRACT: JSON.stringify({
    url: "https://api.skipreach.com/test-only",
    auth: "x-api-key",
    format: "lookup-v1",
  }),
};
const addressHit = {
  name: "Dana Reyes",
  current_address: "10 Test St Apt 1, Midland, TX 79701",
  phones: [
    { number: "+14325550100", type: "wireless" },
    "4325550100",
    "1234567890",
    { number: "4325550101", litigator: true },
  ],
  emails: ["Dana@example.com", "DANA@EXAMPLE.COM", "invalid", { email: "spam@example.com", status: "invalid" }],
};

describe("Operator-confirmed personal address contracts", () => {
  it.each([
    { ...usa, USASKIPS_API_KEY: "" },
    { ...usa, OUTREACH_USASKIPS_ENABLED: "false" },
    { ...usa, OUTREACH_USASKIPS_TRIAL_KEY: "usk_fixture" },
    { ...usa, OUTREACH_USASKIPS_TRIAL_KEY: "usk_fixture", USASKIPS_API_KEY: "" },
    { ...usa, USASKIPS_API_KEY: "other" },
  ])("requires a confirmed paid account, route and format, case %#", async (env) => {
    const { get, paid } = fake(env);
    expect(get("usaskips").connected).toBe(false);
    await get("usaskips").trace(company, "phone");
    expect(paid).not.toHaveBeenCalled();
  });
  it.each([
    "https://api.skipreach.com.evil.invalid/test-only",
    "http://api.skipreach.com/test-only",
    "https://api.skipreach.com@evil.invalid/test-only",
    "https://evil.invalid@api.skipreach.com/test-only",
    "https://api.skipreach.com/test-only?a=1",
    "https://api.skipreach.com/test-only#x",
    "https://api.skipreach.com/jobs",
    "https://api.skipreach.com/v1/orders",
  ])("rejects unsafe URLs or unapproved operations, case %#", async (url) => {
    const { get, paid } = fake({
      ...skip,
      OUTREACH_SKIPREACH_CONTRACT: JSON.stringify({ url, auth: "x-api-key", format: "lookup-v1" }),
    });
    await get("skipreach").trace(company, "email");
    expect(paid).not.toHaveBeenCalled();
  });
  it.each([
    ["fastappend", fast],
    ["skipreach", skip],
  ] as const)("uses only the officer address and normalizes direct contacts for %s", async (id, env) => {
    const { get, paid, send } = fake(env, addressHit);
    const result = await get(id).trace(company, "phone");
    expect(paid).toHaveBeenCalledWith(id, true, company);
    expect(send).toHaveBeenCalledTimes(1);
    const options = send.mock.calls[0][1]!;
    expect(options).toMatchObject({
      method: "POST",
      redirect: "error",
      credentials: "omit",
      headers: id === "fastappend" ? { Authorization: "Bearer tf-fixture" } : { "X-API-Key": "fixture" },
    });
    expect(JSON.parse(String(options.body))).toEqual({
      first_name: "Dana",
      last_name: "Reyes",
      street: "10 Test Street Apt 1",
      city: "Midland",
      state: "TX",
      zip: "79701",
    });
    expect(result).toEqual({
      phones: [{ number: "4325550100", line: "personal", type: "mobile", source: id }],
      emails: [{ email: "dana@example.com", source: id }],
    });
  });
  it.each([
    { ...company, person: undefined },
    { ...company, person: { ...company.person!, address: "Midland, TX" } },
    { ...company, person: { ...company.person!, address: "PO Box 1, Midland, TX 79701" } },
    { ...company, person: { ...company.person!, title: "Registered Agent" } },
    { ...company, person: { ...company.person!, via: "Second LLC" } },
    { name: "REYES DANA & JORDAN", mailing: company.mailing },
    { name: "REYES DANA JR", mailing: company.mailing },
    { name: "EXAMPLE LLC", mailing: company.mailing },
  ])("skips people with no direct evidence or supported street, case %#", async (input) => {
    const { get, paid } = fake(usa, addressHit);
    expect(get("usaskips").applies?.(input)).toBeTruthy();
    await get("usaskips").trace(input, "phone");
    expect(paid).not.toHaveBeenCalled();
  });
  it("traces an individual using surname-first roll order and mailing street only", async () => {
    const { get, send } = fake(skip, addressHit);
    const input: TraceInput = {
      name: "REYES DANA",
      property: company.property,
      requestedFields: ["email"],
      mailing: { address: "10 Test Street Apt 1", city: "Midland", state: "TX", zip: "79701" },
    };
    const result = await get("skipreach").trace(input, "email");
    expect(result).toEqual({ emails: [{ email: "dana@example.com", source: "skipreach" }] });
    expect(JSON.parse(String(send.mock.calls[0][1]?.body))).toMatchObject({
      first_name: "DANA",
      last_name: "REYES",
      street: "10 Test Street Apt 1",
    });
  });
  it.each([
    { current_address: "10 Test St Apt 2, Midland, TX 79701" },
    { current_address: "10 Test St Apt 1, Midland, TX 79702" },
    { current_address: "50 Other Street, Midland, TX 79701" },
    { current_address: undefined },
    { name: "Danna Reyes" },
    { name: "Dana Reyes Jr" },
    { found: false },
    { deceased: true },
  ])("refuses a mismatched identity or deceased individual, case %#", async (overrides) => {
    const { get } = fake(skip, { ...addressHit, ...overrides });
    expect(await get("skipreach").trace(company, "email")).toEqual({});
  });
  it("meters the optional search once and keeps even a single matching name in private review", async () => {
    const { get, paid, send } = fake(search, { total: 1, results: [addressHit] });
    const v = get("usaskips-search");
    await expect(v.trace(noStreet, "email")).rejects.toMatchObject({ review: true });
    expect(await v.trace(noStreet, "phone")).toEqual({});
    expect(send).toHaveBeenCalledTimes(1);
    expect(paid).toHaveBeenCalledWith("usaskips-search", false, noStreet);
    expect(JSON.parse(String(send.mock.calls[0][1]?.body))).toEqual({
      first_name: "Dana",
      last_name: "Reyes",
      city: "Midland",
      state: "TX",
    });
  });
  it("never pays for the city search if a street is available or a lookup was attempted on that person", async () => {
    const { get, send } = fake(search, { total: 1, results: [addressHit] }, {}, 402);
    expect(await get("usaskips-search").trace(company, "email")).toEqual({});
    expect(send).not.toHaveBeenCalled();
    await expect(get("usaskips").trace(company, "email")).rejects.toThrow("402");
    expect(await get("usaskips-search").trace(noStreet, "phone")).toEqual({});
    expect(send).toHaveBeenCalledTimes(1);
  });
  it("never borrows a company or property city", async () => {
    const { get, send } = fake(search);
    expect(
      await get("usaskips-search").trace(
        { ...company, person: { ...company.person!, address: undefined } },
        "email",
      ),
    ).toEqual({});
    expect(send).not.toHaveBeenCalled();
  });
  it("never imports an incomplete or ambiguous city search", async () => {
    await expect(
      fake(search, { total: 3, results: [addressHit] })
        .get("usaskips-search")
        .trace(noStreet, "phone"),
    ).rejects.toThrow("Incomplete");
    await expect(
      fake(search, { total: 2, results: [addressHit, addressHit] })
        .get("usaskips-search")
        .trace(noStreet, "email"),
    ).rejects.toMatchObject({ review: true });
  });
});

describe("Single-row USASkips jobs", () => {
  const jobs = "https://usaskips.com/api/public/v1/jobs";
  const status = jobs + "/fixture_1";
  const results = status + "/results?page=1&size=500";
  function fixture(
    options: {
      ack?: object;
      stage?: string;
      result?: object;
      wrongRef?: boolean;
      count?: number;
      failure?: string;
    } = {},
  ) {
    let ref = "";
    const send = vi.fn<typeof fetch>(async (url, init) => {
      if (url === options.failure) throw Error("Timeout");
      if (url === jobs && init?.method === "POST") {
        ref = JSON.parse(String(init.body)).rows[0].id;
        return Response.json({ job_id: "fixture_1", credits_held: 1, ...options.ack });
      }
      if (url === status) return Response.json({ status: options.stage ?? "completed" });
      if (url === results)
        return Response.json({
          results: Array.from({ length: options.count ?? 1 }, () => ({
            input: { id: options.wrongRef ? "wrong" : ref },
            result: options.result ?? addressHit,
          })),
        });
      throw Error("Unexpected URL");
    });
    const paid = vi.fn(() => send);
    const vendor = personalSources(usa, paid).find((v) => v.name === "usaskips")!;
    return { send, paid, vendor };
  }
  it("uses one paid submission and only fixed GETs for job status and results", async () => {
    const { vendor, send, paid } = fixture();
    const out = await waterfall(company, [vendor], ["phone", "email"]);
    expect(out.every((result) => result.source === "usaskips")).toBe(true);
    expect(paid).toHaveBeenCalledTimes(1);
    expect(send.mock.calls.map(([url]) => url)).toEqual([jobs, status, results]);
    expect(send.mock.calls.map(([url, init]) => isUsaSkipsRead(url, init))).toEqual([false, true, true]);
    const init = send.mock.calls[0][1]!;
    const ref = new Headers(init.headers).get("Idempotency-Key");
    expect(ref).toMatch(/^[a-f\d-]{36}$/);
    expect(JSON.parse(String(init.body)).rows).toEqual([
      {
        id: ref,
        first_name: "Dana",
        last_name: "Reyes",
        street: "10 Test Street Apt 1",
        city: "Midland",
        state: "TX",
        zip: "79701",
      },
    ]);
    for (const [, options] of send.mock.calls) {
      expect(options).toMatchObject({
        redirect: "error",
        credentials: "omit",
        headers: { Authorization: "Bearer usk_fixture" },
      });
    }
  });
  it.each([
    { ack: { job_id: "bad?target" } },
    { ack: { job_id: "../billing" } },
    { ack: { credits_held: 2 } },
    { stage: "failed" },
    { failure: status },
    { failure: results },
    { wrongRef: true },
    { count: 2 },
    { result: { ...addressHit, current_address: "Other" } },
  ])("keeps unsafe or uncertain jobs in review, no new submission, case %#", async (options) => {
    const { vendor, send } = fixture(options);
    await expect(vendor.trace(company, "email")).rejects.toMatchObject({ review: true });
    expect(send.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
    expect(send.mock.calls.every(([url]) => [jobs, status, results].includes(String(url)))).toBe(true);
  });
  it("does not resubmit on delayed results", async () => {
    vi.useFakeTimers();
    try {
      const { vendor, send } = fixture({ stage: "processing" });
      const expected = expect(vendor.trace(company, "email")).rejects.toBeInstanceOf(ReceiptUnavailable);
      await vi.runAllTimersAsync();
      await expected;
      expect(send.mock.calls.map(([url]) => url)).toEqual([jobs, status, status, status]);
    } finally {
      vi.useRealTimers();
    }
  });
  it("a timeout on submission does not cause another paid attempt", async () => {
    const { vendor, send } = fixture({ failure: jobs });
    const out = await waterfall(company, [vendor], ["phone", "email"]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(out.every((r) => !r.source)).toBe(true);
  });
  it("exempts no POST, extra query, body, alternate host or malformed job ID", () => {
    expect(isUsaSkipsRead(status, { method: "POST" })).toBe(false);
    expect(isUsaSkipsRead(status, { method: "GET", body: "{}" })).toBe(false);
    for (const bad of [
      status + "/",
      status + "/other",
      results + "&buy=true",
      status.replace("usaskips.com", "unauthorized.invalid"),
      jobs + "/../purchase",
      jobs + "/" + "x".repeat(81),
      jobs,
    ]) {
      expect(isUsaSkipsRead(bad, { method: "GET" })).toBe(false);
    }
  });
  it("returns just requested channels, and no collateral names, relatives, addresses, or age", async () => {
    const { vendor } = fixture({
      result: { ...addressHit, age: 60, relatives: [{ name: "Other", phones: ["4325550199"] }] },
    });
    expect(await vendor.trace({ ...company, requestedFields: ["phone"] }, "phone")).toEqual({
      phones: [{ source: "usaskips", line: "personal", type: "mobile", number: "4325550100" }],
    });
  });
  it("describes the transmitted identity for deduplication without including collateral fields", () => {
    const person = { first: "Dana", last: "Reyes" };
    const city = { ...person, city: "Midland", state: "TX" };
    expect(personalRequest("millionphones", company)).toEqual({ ...person, company: "Example LLC" });
    expect(personalRequest("usaskips-search", noStreet)).toEqual(city);
    expect(personalRequest("usaskips-search", company)).toEqual(city);
    for (const source of ["usaskips", "skipreach", "fastappend"]) {
      expect(personalRequest(source, company)).toEqual({ ...city, address: "10 Test Street Apt 1", zip: "79701" });
    }
    expect(personalRequest("other", company)).toBeUndefined();
  });
});

it("a FastAppend name and city reply stays private and cannot release the first match", async () => {
  const { get, send } = fake(fast, addressHit);
  await expect(get("fastappend").trace(noStreet, "email")).rejects.toThrow(ReceiptUnavailable);
  expect(JSON.parse(String(send.mock.calls[0][1]?.body))).toEqual({
    first_name: "Dana", last_name: "Reyes", city: "Midland", state: "TX",
  });
  expect(personalRequest("fastappend", noStreet)).toEqual({
    first: "Dana", last: "Reyes", city: "Midland", state: "TX",
  });
});
