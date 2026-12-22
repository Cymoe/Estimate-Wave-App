import { afterEach, expect, test, vi } from "vitest";
import { oceanAccount, oceanGroup } from "./lib/leadOcean";
const account = { plan: "free", suspended: false, fairUse: false };
const records = { ceiling: 1000, used: 0, remaining: 1000, whenOver: "refused", addOn: 0, overLimit: false };
const free = { account, records, key: { scopes: ["enrich", "search"] }, testPack: null };
const input = {
  name: "Mesa Copper LLC",
  company: "Mesa Copper LLC",
  person: { name: "Dana Reyes", source: "roll" },
  mailing: { city: "Midland", state: "TX" },
};
const portfolio = { city: "Midland", county: "Midland", streets: [], domains: [], peers: [] };
const slot = async () => {};
const sized = (total: number) => Response.json({ data: [], meta: { countOnly: true, total } });
const few = { ...free, records: { ...records, remaining: 3, used: 997 } };
const row = {
  meta: { source_ids: { person_id: "1234" } },
  profile_data: { profile_full_name: "Dana Reyes", profile_address: { city: "Midland", state: "TX" } },
  contact_data: { has_email: true, contact_current_experiences: [{ company_name: "Mesa Copper LLC" }] },
};
afterEach(() => vi.unstubAllGlobals());

test("refuse ambiguous, paid, capped, suspended, trial, add-on and incomplete accounts before submitting any person", async () => {
  const send = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", send);
  for (const overrides of [
    { account: { ...account, plan: "Agency" } },
    { account: { ...account, suspended: true } },
    { account: { ...account, fairUse: true } },
    { records: undefined },
    { records: { ...records, ceiling: null } },
    { records: { ...records, remaining: "1000" } },
    { records: { ...records, used: 50 } },
    { records: { ...records, whenOver: "throttled" } },
    { records: { ...records, overLimit: true } },
    { records: { ...records, addOn: 100 } },
    { records: { ...records, remaining: 0 } },
    { records: { ...records, remaining: 2 } },
    { testPack: { size: 100 } },
    { subscription: { status: "active" } },
    { key: { scopes: ["search"] } },
  ]) {
    send.mockResolvedValueOnce(Response.json({ ...free, ...overrides }));
    const reserve = vi.fn(async () => true);
    expect(await oceanGroup("fake", slot)(input, portfolio, {}, reserve)).toHaveProperty("issue");
    expect(reserve).not.toHaveBeenCalled();
  }
  expect(send.mock.calls.every(([url]) => String(url).endsWith("/account"))).toBe(true);
});

test("cap returned records to leave one free reveal and check the plan again before sending the ID", async () => {
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(few))
    .mockResolvedValueOnce(sized(2))
    .mockResolvedValueOnce(Response.json(few))
    .mockResolvedValueOnce(
      Response.json({ meta: {}, data: [row, { ...row, profile_data: { profile_full_name: "Wrong Name" } }] }),
    )
    .mockResolvedValueOnce(Response.json({ ...free, account: { ...account, plan: "solo" } }));
  vi.stubGlobal("fetch", send);
  const reserve = vi.fn(async () => true);
  expect(await oceanGroup("fake", slot)(input, portfolio, {}, reserve)).toHaveProperty("issue");
  expect(reserve.mock.calls).toEqual([[0], [2]]);
  expect(JSON.parse(String(send.mock.calls[1][1]?.body))).toEqual({
    count: true,
    limit: 1,
    q: "Dana Reyes",
    city: ["midland"],
    country: ["US"],
  });
  expect(JSON.parse(String(send.mock.calls[3][1]?.body))).toEqual({
    limit: 2,
    q: "Dana Reyes",
    city: ["midland"],
    country: ["US"],
  });
  expect(send).toHaveBeenCalledTimes(5);
});

test("no requests on a stale reservation and no extra requests or raw error leaks on a rate limit or refusal", async () => {
  const send = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", send);
  send.mockResolvedValueOnce(Response.json(free));
  expect(await oceanGroup("fake", slot)(input, portfolio, {}, async () => false)).toHaveProperty("issue");
  expect(send).toHaveBeenCalledTimes(1);
  for (const status of [400, 401, 402, 403, 429, 503]) {
    send
      .mockResolvedValueOnce(Response.json(free))
      .mockResolvedValueOnce(Response.json({ error: "sensitive" }, { status }));
    const result = await oceanGroup("fake", slot)(input, portfolio, {}, async () => true);
    expect(result).toHaveProperty("issue");
    expect(JSON.stringify(result)).not.toMatch(/sensitive|fake/);
  }
  expect(send).toHaveBeenCalledTimes(13);
  send.mockRejectedValueOnce(new Error("sensitive"));
  expect(await oceanAccount("fake", slot)).toEqual({ ok: false, message: expect.not.stringMatching(/sensitive/) });
});

test("never reveal an ambiguous profile, even if one of the two has no contacts", async () => {
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(free))
    .mockResolvedValueOnce(sized(2))
    .mockResolvedValueOnce(Response.json(free))
    .mockResolvedValueOnce(
      Response.json({
        meta: {},
        data: [
          row,
          {
            ...row,
            meta: { source_ids: { person_id: "9" } },
            contact_data: { ...row.contact_data, has_email: false, has_phone: false },
          },
        ],
      }),
    );
  vi.stubGlobal("fetch", send);
  expect(await oceanGroup("fake", slot)(input, portfolio, {}, async () => true)).toEqual({ phones: [], emails: [] });
  expect(send).toHaveBeenCalledTimes(4);
});

test("empty or overbroad counts consume no profile reservations and never trigger a reveal", async () => {
  for (const total of [0, 25]) {
    const send = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(free))
      .mockImplementation(async () => sized(total));
    vi.stubGlobal("fetch", send);
    const stats = {};
    const gate = vi.fn<(records: number) => Promise<boolean>>().mockResolvedValue(true);
    expect(await oceanGroup("fake", slot)(input, portfolio, stats, gate)).toEqual({ phones: [], emails: [] });
    expect(stats).toEqual(
      total
        ? { oceanCounts: 2, oceanRefined: 1, oceanOverLimit: 1, oceanCapped: 1, oceanNoMatch: 1 }
        : { oceanCounts: 1, oceanEmpty: 1, oceanNoMatch: 1 },
    );
    expect(gate.mock.calls.flat().every((n) => n === 0)).toBe(true);
    for (const [url, opts] of send.mock.calls.slice(1)) {
      expect(String(url)).toMatch(/people\/search$/);
      expect(JSON.parse(String(opts?.body))).toMatchObject({ count: true, limit: 1 });
    }
    if (total) expect(JSON.parse(String(send.mock.calls[2][1]?.body)).state).toEqual(["TX"]);
  }
});

test("missing countOnly, nonempty, malformed or ignored sizing responses stop before metered requests", async () => {
  for (const overrides of [
    { data: [row] },
    { meta: { total: 1 } },
    { meta: { countOnly: true, total: "1" } },
    { meta: { countOnly: true, total: 1, unsupportedFilters: ["city"] } },
  ]) {
    const send = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(free))
      .mockResolvedValueOnce(Response.json({ data: [], meta: { total: 1, countOnly: true }, ...overrides }));
    vi.stubGlobal("fetch", send);
    const gate = vi.fn<(records: number) => Promise<boolean>>().mockResolvedValue(true);
    expect(await oceanGroup("fake", slot)(input, portfolio, {}, gate)).toHaveProperty("issue");
    expect(send).toHaveBeenCalledTimes(2);
    expect(gate.mock.calls).toEqual([[0]]);
  }
});

test("use a bounded full-name refinement and record individual reasons without revealing a probable profile", async () => {
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(free))
    .mockResolvedValueOnce(sized(29))
    .mockResolvedValueOnce(sized(2))
    .mockResolvedValueOnce(Response.json(free))
    .mockResolvedValueOnce(
      Response.json({
        meta: {},
        data: [
          { ...row, contact_data: { has_phone: true } },
          {
            ...row,
            meta: { source_ids: { person_id: "5678" } },
            profile_data: { ...row.profile_data, profile_full_name: "Riley Reyes" },
          },
        ],
      }),
    );
  vi.stubGlobal("fetch", send);
  const stats = {};
  const gate = vi.fn<(records: number) => Promise<boolean>>().mockResolvedValue(true);
  const target = {
    ...input,
    person: { ...input.person, name: "Dana Marie Reyes", address: "14 Pine Road, Midland, TX 79701" },
  };
  const result = await oceanGroup("fake", slot)(target, portfolio, stats, gate);
  expect(result).toEqual({ phones: [], emails: [] });
  expect(gate.mock.calls).toEqual([[0], [0], [2]]);
  expect(send).toHaveBeenCalledTimes(5);
  expect(JSON.parse(String(send.mock.calls[4][1]?.body))).toEqual({
    q: "Dana Marie Reyes",
    city: ["midland"],
    country: ["US"],
    limit: 2,
  });
  expect(JSON.stringify(send.mock.calls)).not.toMatch(/Pine Road|79701/);
  expect(stats).toMatchObject({
    oceanCounts: 2,
    oceanRefined: 1,
    oceanSearches: 1,
    oceanReturned: 2,
    oceanMissingStreetZip: 2,
    oceanMissingEmployer: 1,
    oceanProfile1_probable_weakAffiliation: 1,
    oceanProfile2_rejected_nameMismatch: 1,
    oceanReasonWeakAffiliation: 1,
    oceanReasonNameMismatch: 1,
    oceanProbable: 1,
    oceanRejected: 1,
  });
  expect(JSON.stringify(stats)).not.toMatch(/Dana|Riley|Pine|1234|5678|79701/);
});

test("recheck free plan after sizing, and never enrich a page truncated by changing results", async () => {
  for (const cutoff of ["plan", "size", "cursor"]) {
    const send = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(free))
      .mockResolvedValueOnce(sized(1))
      .mockResolvedValueOnce(
        Response.json(
          cutoff === "plan"
            ? { ...free, account: { ...account, plan: "Solo" } }
            : cutoff === "size"
              ? { ...free, records: { ...records, remaining: 1, used: 999 } }
              : free,
        ),
      )
      .mockResolvedValueOnce(Response.json({ data: [row], meta: { nextCursor: "more" } }));
    vi.stubGlobal("fetch", send);
    const stats = {};
    const result = await oceanGroup("fake", slot)(input, portfolio, stats, async () => true);
    if (cutoff === "cursor") {
      expect(result).toEqual({ phones: [], emails: [] });
      expect(stats).toMatchObject({
        oceanCapped: 1,
        oceanProbable: 1,
        oceanCursor: 1,
        oceanProfile1_probable_incomplete: 1,
      });
    } else expect(result).toHaveProperty("issue");
    expect(send).toHaveBeenCalledTimes(cutoff === "cursor" ? 4 : 3);
  }
});

test("a masked search gets its final reason from the full identity check, never from a tentative match", async () => {
  const masked = {
    person_id: "1234",
    meta: { view: "thin" },
    profile_data: { profile_address: { city: "Midland", state: "TX", country_code: "US" } },
    contact_data: row.contact_data,
  };
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(free))
    .mockResolvedValueOnce(sized(1))
    .mockResolvedValueOnce(Response.json(free))
    .mockResolvedValueOnce(Response.json({ meta: {}, data: [masked] }))
    .mockResolvedValueOnce(Response.json(free))
    .mockResolvedValueOnce(
      Response.json({ data: { ...row, profile_data: { ...row.profile_data, profile_full_name: "Other Person" } } }),
    );
  vi.stubGlobal("fetch", send);
  const stats = {};
  expect(await oceanGroup("fake", slot)(input, portfolio, stats, async () => true)).toEqual({ phones: [], emails: [] });
  expect(stats).toMatchObject({
    oceanEnriched: 1,
    oceanRevealRejected: 1,
    oceanProfile1_rejected_nameMismatch: 1,
    oceanRejected: 1,
  });
  expect(stats).not.toHaveProperty("oceanConfirmed");
  expect(stats).not.toHaveProperty("oceanMasked");
});

test.each([undefined, null, "invalid", [], { depthCapped: 1 }, { total: 0 }])(
  "an absent or malformed page header is held before reveal (%j)",
  async (meta) => {
    const send = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(free))
      .mockResolvedValueOnce(sized(1))
      .mockResolvedValueOnce(Response.json(free))
      .mockResolvedValueOnce(Response.json({ data: [row], meta }));
    vi.stubGlobal("fetch", send);
    const stats = {};
    await oceanGroup("fake", slot)(input, portfolio, stats, async () => true);
    expect(stats).toMatchObject({ oceanInvalidPage: 1, oceanCapped: 1, oceanProfile1_probable_incomplete: 1 });
    expect(send).toHaveBeenCalledTimes(4);
  },
);
