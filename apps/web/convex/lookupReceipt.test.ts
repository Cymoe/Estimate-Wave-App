import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { analyzeReceipt, doNotPursue, doubt, labelMarks, mismatched, withMarks, isAmbiguousEnformion, isAmbiguousTrace } from "./lib/lookupReceipt";
import type { TraceInput } from "./lib/skipTrace";

const input: TraceInput = {
  name: "Example Partners LLC", company: "Example Partners LLC", person: { name: "Dana Reyes", source: "tx-comptroller" },
  property: { address: "1 Test St", city: "Midland", state: "TX" }, mailing: {},
};
const person = { first_name: "Dana", last_name: "Reyes", emails: ["dana@example.test"], phones: [{ number: "4325550100" }] };
const hit = { hit: true, credits_deducted: 5, persons: [person], meta: { request_id: "req_0123abcd" } };
const trace = (data: unknown) => analyzeReceipt("tracerfy", JSON.stringify(data), 200, input);

describe("offline lookup receipts", () => {
  const network = vi.fn(() => { throw new Error("No network allowed"); });
  beforeEach(() => vi.stubGlobal("fetch", network));
  afterEach(() => {
    vi.unstubAllGlobals();
    expect(network).not.toHaveBeenCalled();
  });

  const address = "10 Test St Apt 1, Midland, TX 79701";
  const lookup: TraceInput = {
    ...input, person: { ...input.person!, address }, requestedFields: ["email"],
  };
  const direct = {
    name: "Dana Reyes", current_address: address, found: true, credits_charged: 1,
    phones: [{ number: "4325550100", line_type: "Mobile" }, { number: "4325550101", dnc: true }],
    emails: ["dana@example.test"], relatives: [person],
  };
  it.each(["usaskips", "skipreach", "fastappend"])("retains both private candidates from %s for later approved checks", async source => {
    const reply = await analyzeReceipt(source, JSON.stringify(direct), 200, lookup);
    expect(reply).toEqual({
      ...(source === "usaskips" ? { billed: "hit", credits: 1 } : { billed: "unknown" }),
      found: {
        phones: [{ number: "4325550100", type: "mobile", line: "personal", source },
          { number: "4325550101", type: "unknown", line: "personal", source, dnc: true }],
        emails: [{ email: "dana@example.test", source }],
      },
    });
    for (const changed of [
      { ...direct, name: "Pat Reyes" }, { ...direct, current_address: address.replace("Apt 1", "Apt 2") },
      { ...direct, candidates: [person] }, { ...direct, total_matches: 2 }, { ...direct, suppressed: true },
    ]) {
      const rejected = await analyzeReceipt(source, JSON.stringify(changed), 200, lookup);
      expect(rejected).toMatchObject({ found: {}, reason: expect.any(String) });
      if (source === "usaskips") expect(rejected).toMatchObject({ billed: "hit", credits: 1 });
    }
    expect((await analyzeReceipt(source, JSON.stringify(direct), 200, input)).found).toEqual({});
  });

  it("only accepts a zero-credit USASkips miss and ignores legacy job fields", async () => {
    const miss = { found: false, credits_charged: 0 };
    expect(await analyzeReceipt("usaskips", JSON.stringify(miss), 200, lookup))
      .toEqual({ found: {}, billed: "miss", credits: 0 });
    for (const data of [{ ...miss, credits_charged: 1 }, { ...miss, phones: direct.phones }, { ...direct, credits_charged: 0 }]) {
      expect(await analyzeReceipt("usaskips", JSON.stringify(data), 200, lookup))
        .toMatchObject({ found: {}, reason: expect.any(String) });
    }
    for (const data of [{ results: [direct] }, { rows: [direct] }, [direct]]) {
      expect((await analyzeReceipt("usaskips", JSON.stringify(data), 200, lookup)).found).toEqual({});
    }
    expect((await analyzeReceipt("usaskips", JSON.stringify(direct), 202, lookup)).found).toEqual({});
  });

  it("retains the billed hit when a matching person's fields are empty, invalid or not recognized", async () => {
    for (const details of [{}, { phones: [{ number: "123" }], emails: ["email@"] }, { mobile: "4325550123" }]) {
      const result = await trace({ ...hit, persons: [{ first_name: "Dana", last_name: "Reyes", ...details }] });
      expect(result).toEqual({ billed: "hit", credits: 5, requestId: "req_0123abcd", found: {}, reason: expect.stringMatching(/no usable/i) });
    }
    expect(await trace({ ...hit, persons: [] })).toMatchObject({ billed: "hit", reason: expect.stringMatching(/without a person/) });
  });

  it("tracks the four paid responses separately from one attributable result", async () => {
    const responses = await Promise.all([
      trace(hit),
      trace({ ...hit, persons: [{ ...person, first_name: "Pat" }] }),
      trace({ ...hit, persons: [person, person] }),
      trace({ ...hit, persons: [{ last_name: "Reyes", emails: person.emails }] }),
      trace({ hit: false, credits_deducted: 0, persons: [] }),
    ]);
    expect(responses.filter(r => r.billed === "hit")).toHaveLength(4);
    expect(responses.reduce((n, r) => n + (r.credits ?? 0), 0)).toBe(20);
    expect(responses.filter(r => r.found.emails?.length)).toHaveLength(1);
    expect(responses.filter(r => r.reason)).toHaveLength(3);
    expect(responses[4]).toEqual({ billed: "miss", credits: 0, found: {} });
  });

  it("a unique name excludes the other household members and preserves all positive blocks", async () => {
    const actual = { ...person, phones: [
      { number: "4325550100", dnc: false }, { number: "(432) 555-0100", tcpa: true }, { number: "4325550101", litigator: true },
    ], emails: ["Dana@Example.Test", { email: "dana@example.test" }, "bad"] };
    const body = JSON.stringify({ ...hit, persons: [
      { ...person, first_name: "Pat", emails: ["pat@example.test"], phones: [{ number: "4325550123" }] }, actual,
    ] });
    const a = await analyzeReceipt("tracerfy", body, 200, input);
    const b = await analyzeReceipt("tracerfy", body, 200, { name: "REYES DANA", mailing: {}, property: input.property });
    expect(a).toEqual(b);
    expect(a.found.phones).toMatchObject([{ number: "4325550100", dnc: true }, { number: "4325550101", dnc: true, litigator: true }]);
    expect(a.found.emails).toEqual([{ email: "dana@example.test", source: "tracerfy" }]);
    expect(await analyzeReceipt("tracerfy", body, 200, { ...input, person: undefined })).toMatchObject({ reason: expect.any(String), found: {} });
  });

  it("prevents live publication when the surname fallback would add someone else's details", () => {
    const relative = { ...person, first_name: "Pat" };
    const other = { ...person, last_name: "Smith" };
    expect(isAmbiguousTrace(input, hit)).toBe(false);
    expect(isAmbiguousTrace(input, { ...hit, persons: [person, other] })).toBe(false);
    expect(isAmbiguousTrace(input, { ...hit, persons: [{ phones: person.phones }] })).toBe(false);
    expect(isAmbiguousTrace(input, { hit: false })).toBe(false);
    for (const persons of [[relative], [other], [relative, person], [person, person], [{ ...person, deceased: true }]]) {
      expect(isAmbiguousTrace(input, JSON.stringify({ ...hit, persons }))).toBe(true);
    }
  });

  it("requires one consistent, living subject on Enformion enrichments", async () => {
    const named = { ...person, emails: [{ email: "dana@example.test" }] };
    const nested = { name: { firstName: "Dana", lastName: "Reyes" }, emails: named.emails };
    expect(isAmbiguousEnformion(input, { person: nested })).toBe(false);
    expect(isAmbiguousEnformion(input, { person: null })).toBe(false);
    for (const body of [
      { person: { phones: named.phones } },
      { person: { ...named, name: { firstName: "Pat", lastName: "Reyes" } } },
      { person: { ...named, isDeceased: true } }, { person: { ...named, first_name: "Pat" } },
      { person: { ...named, suffix: "Sr." } }, { person: named, persons: [named] },
      { person: named, isError: true }, { person: [named, named] }, {},
    ]) {
      expect(isAmbiguousEnformion(input, body)).toBe(true);
      const answer = await analyzeReceipt("enformion", JSON.stringify(body), 200, input);
      expect(answer).toMatchObject({ found: {}, reason: expect.any(String) });
    }
    const officer = { ...input, person: { ...input.person!, name: "Dana Marie Reyes" } };
    expect(isAmbiguousEnformion(officer, { person: { ...named, middleName: "M." } })).toBe(false);
    expect(isAmbiguousEnformion(officer, { person: { ...named, middleName: "Max" } })).toBe(true);
  });

  it("retains a duplicate Enformion DNC block without honoring positive provider claims", async () => {
    const body = { person: {
      name: { firstName: "Dana", lastName: "Reyes" },
      phones: [{ number: "4325550100", isConnected: true }, { number: "(432) 555-0100", isDNC: true },
        { number: "4325550101", isConnected: false }],
      emails: [{ email: "dana@example.test", verified: true }, { email: "former@example.test", opted_out: true }],
    } };
    const answer = await analyzeReceipt("enformion", JSON.stringify(body), 200, input);
    expect(answer.found).toEqual({
      phones: [{ number: "4325550100", type: "unknown", line: "personal", source: "enformion", dnc: true }],
      emails: [{ email: "dana@example.test", source: "enformion" }],
    });
  });

  it("recovers supported alternate representations only for a matched person and never guesses the price", async () => {
    const fields = { ...person, phones: ["4325550100", { phone: "4325550101", dnc: true }], emails: [{ address: "dana@example.test" }] };
    const result = await trace({ hit: true, persons: [fields] });
    expect(result).toMatchObject({ billed: "unknown", reason: expect.stringMatching(/credit/) });
    expect(result.credits).toBeUndefined();
    expect(result.found.phones).toMatchObject([{ number: "4325550100" }, { number: "4325550101", dnc: true }]);
    expect(result.found.emails).toEqual([{ source: "tracerfy", email: "dana@example.test" }]);
    const mismatch = await trace({ ...hit, persons: [{ ...fields, first_name: "Pat" }] });
    expect(mismatch.found).toEqual({});
  });

  it("withholds contradictory and incomplete hits and never leaks the provider error", async () => {
    for (const data of [{ ...hit, hit: false }, { ...hit, persons_count: 2 }, { ...hit, credits_deducted: 0 }]) {
      expect(await trace(data)).toMatchObject({ reason: expect.any(String), found: {} });
    }
    expect(await trace({ ...hit, hit: false })).toMatchObject({ credits: 5, billed: "hit" });
    expect(await trace({ ...hit, persons: [{ ...person, deceased: true }] })).toMatchObject({ found: {}, reason: expect.any(String) });
    for (const status of [200, 429]) {
      const error = await analyzeReceipt("tracerfy", "secret@example.test", status, input, "secret@example.test");
      expect(error).toMatchObject({ billed: "unknown", found: {}, reason: expect.any(String) });
      expect(JSON.stringify(error)).not.toContain("secret");
    }
    const mismatch = await analyzeReceipt("tracerfy", JSON.stringify(hit), 200, input, "req_header");
    expect(mismatch).toMatchObject({ billed: "hit", requestId: "req_header", reason: expect.any(String), found: {} });
  });

  it("never treats a different service's contact or DNC hit as a billed trace or verification", async () => {
    const data = { results: { persons: [{
      name: { first: "Dana", last: "Reyes" }, phoneNumbers: [{ number: "4325550100", reachable: true }],
      emails: [{ email: "dana@example.test", verified: true }],
    }] } };
    const batch = await analyzeReceipt("batchdata", JSON.stringify(data), 200, input);
    expect(batch.billed).toBe("unknown");
    expect(batch.found.phones?.[0]).toEqual({ number: "4325550100", type: "unknown", source: "batchdata", line: "personal" });
    expect(batch.found.emails).toEqual([{ source: "batchdata", email: "dana@example.test" }]);
    for (const source of ["tracerfy-dnc", "zerobounce", "other"]) {
      expect(await analyzeReceipt(source, JSON.stringify(hit), 200, input)).toEqual({ billed: "unknown", found: {}, requestId: "req_0123abcd" });
    }
  });

  it("keeps explicit empty replies out of the review queue without inferring the invoice", async () => {
    for (const [source, data] of [
      ["batchdata", { results: { persons: [] } }], ["hunter", { data: { email: null } }],
      ["leadmagic", { email: null }], ["leadmagic-mobile", { mobile_number: null }],
      ["cobalt", { results: [] }], ["opensosdata", { success: true, total_results: 0 }],
    ] as const) {
      expect(await analyzeReceipt(source, JSON.stringify(data), 200, input)).toEqual({ billed: "unknown", found: {} });
    }
  });

  it("reads an EnformionGO reply that found nobody as a free miss", async () => {
    const error = { inputErrors: [], warnings: [] };
    for (const data of [
      { person: null }, { isError: false }, { isError: false, person: {}, message: "", error, pagination: { totalResults: 0 }, requestId: "r1" },
      { isError: false, person: { name: { firstName: "", lastName: "" }, phones: [], emails: [] } },
      { isError: true, message: "No strong matches", error }, { isError: true, person: null, error: { ...error, warnings: ["No strong matches found"] } },
    ]) {
      expect(isAmbiguousEnformion(input, data)).toBe(false);
      expect(await analyzeReceipt("enformion", JSON.stringify(data), 200, input)).toMatchObject({ billed: "miss", found: {} });
    }
    for (const data of [
      {}, { isError: true }, { isError: true, person: {} }, { isError: true, error: { ...error, warnings: ["Not enough criteria"] } },
      { isError: true, message: "No match", error: { ...error, inputErrors: ["Bad address"] } }, { isError: false, person: { isDeceased: true } },
      { isError: false, opted_out: true }, { isError: false, results: [person] }, { isError: false, data: { phones: [{ number: "4325550100" }] } },
      { isError: false, person: { name: { firstName: "Pat", lastName: "Reyes" }, phones: [], emails: [] } },
    ]) {
      const answer = await analyzeReceipt("enformion", JSON.stringify(data), 200, input);
      expect(answer).toMatchObject({ billed: "unknown", found: {}, reason: expect.any(String) });
    }
  });

  it("uses the original inputs and local responses for other contact adapters", async () => {
    const who = { first_name: "Dana", last_name: "Reyes", email: "dana@example.test" };
    const original = { ...input, emails: [who.email] };
    for (const [source, data] of [
      ["enformion", { person: { ...who, emails: [{ email: who.email }] } }],
      ["hunter", { data: { ...who, verification: { status: "valid" } } }],
      ["leadmagic", { ...who, status: "valid" }],
    ] as const) {
      const result = await analyzeReceipt(source, JSON.stringify(data), 200, original);
      expect(result.billed).toBe("unknown");
      expect(result.found.emails).toEqual([{ email: who.email, source }]);
    }
    const mobile = await analyzeReceipt("leadmagic-mobile", JSON.stringify({ ...who, mobile_number: "4325550100" }), 200, original);
    expect(mobile.found.phones).toEqual([{ number: "4325550100", line: "personal", type: "mobile", source: "leadmagic-mobile" }]);
    const wrong = await analyzeReceipt("hunter", JSON.stringify({ data: { ...who, first_name: "Pat" } }), 200, original);
    expect(wrong.found).toEqual({});
  });

  it("a registry reply cannot poll again or name the nearest company", async () => {
    for (const data of [{ retryId: "request" }, { results: [{ title: "Example Other LLC", officers: [{ name: "Pat Reyes" }] }] }]) {
      const result = await analyzeReceipt("cobalt", JSON.stringify(data), 200, input);
      expect(result).toMatchObject({ found: {}, reason: expect.any(String), billed: "unknown" });
    }
    const response = { results: [{ title: input.company, officers: [{ name: "Dana Reyes" }] }] };
    const found = await analyzeReceipt("cobalt", JSON.stringify(response), 200, input);
    expect(found.found.person).toMatchObject({ name: "Dana Reyes", source: "cobalt" });
    const registry = { success: true, data: { entityName: input.company, officers: [{ name: "Dana Reyes" }] } };
    const state = await analyzeReceipt("opensosdata", JSON.stringify(registry), 200, input);
    expect(state.found.person).toMatchObject({ name: "Dana Reyes", source: "opensosdata" });
  });
});

it.each([
  [{ persons: [{ first_name: "Dana", last_name: "Reyes", deceased: true }] }, true],
  [{ name: "Dana Reyes", opted_out: true }, true],
  [{ person: { name: { firstName: "Dana", lastName: "Reyes" }, litigator: true } }, true],
  [{ opted_out: true, person: {} }, true],
  [{ name: "Pat Stone", opted_out: true }, false],
  [{ persons: [{ first_name: "Dana", last_name: "Reyes" }, { first_name: "Pat", last_name: "Stone", deceased: true }] }, false],
  [{ name: "Dana Reyes", phones: [{ number: "4325550100", tcpa: true }], relatives: [{ name: "Lee Reyes", deceased: true }] }, false],
])("only a mark on the person asked for ends the lookup (%#)", (body, stop) => {
  expect(doNotPursue(input, JSON.stringify(body))).toBe(stop);
});

it("turns a mark on the person into a label and leaves everyone else's records alone", async () => {
  const other = { first_name: "Pat", last_name: "Stone", deceased: true, phones: [{ number: "4325550199" }] };
  const body = JSON.stringify({ hit: true, credits_deducted: 5, persons: [
    { ...person, opted_out: true, phones: [{ number: "4325550100" }, { number: "4325550101", tcpa: true }] }, other] });
  const { body: labeled, marks } = labelMarks(input, body);
  expect([...marks]).toEqual([["4325550100", "opted out"], ["4325550101", "opted out"], ["dana@example.test", "opted out"]]);
  expect(JSON.parse(labeled).persons[1]).toEqual(other);
  expect(doNotPursue(input, labeled)).toBe(false);
  const { found } = await analyzeReceipt("tracerfy", labeled, 200, input);
  expect(withMarks(found, marks)).toMatchObject({
    phones: [{ number: "4325550100", marked: "opted out" }, { number: "4325550101", marked: "opted out", dnc: true }],
    emails: [{ email: "dana@example.test", marked: "opted out" }],
  });
  // A reply about someone else is never opened up.
  const wrong = JSON.stringify({ name: "Pat Stone", opted_out: true, phones: ["4325550199"] });
  expect(labelMarks(input, wrong).body).toBe(wrong);
});

describe("replies that don't clearly match", () => {
  const maybe = "may be someone else";
  const elsewhere = "address doesn't match, " + maybe, other = "listed under another name, " + maybe;
  const asked: TraceInput = { ...input, person: { ...input.person!, address: "10 Test St, Midland, TX 79701" } };
  const reach = { phones: [{ number: "4325550100", type: "Mobile" }], emails: ["dana@example.test"] };
  const dana = { first_name: "Dana", last_name: "Reyes", ...reach }, pat = { first_name: "Pat", last_name: "Stone", phones: [{ number: "4325550199" }], emails: [] };
  const read = (source: string, body: unknown) => mismatched(source, asked, JSON.stringify(body));

  it.each([
    ["usaskips", { found: true, name: "Dana Reyes", current_address: "99 Other Ave, Austin, TX 78701", ...reach }, elsewhere],
    ["usaskips", { found: true, name: "Pat Stone", current_address: "10 Test St, Midland, TX 79701", ...reach }, other],
    ["usaskips", { found: true, name: "Dana Reyes", ...reach }, maybe],
    ["tracerfy", { hit: true, persons: [{ ...dana, first_name: "Pat" }] }, other],
    ["enformion", { isError: false, person: { name: { firstName: "Pat", lastName: "Stone" }, phones: reach.phones, emails: [{ email: "dana@example.test" }] } }, other],
  ])("labels what %s sent back", (source, body, marked) => {
    const found = read(source, body);
    expect(found.phones).toMatchObject([{ number: "4325550100", source, marked }]);
    expect(found.emails).toMatchObject([{ email: "dana@example.test", source, marked }]);
  });

  it("puts the right name first when several people came back", () => {
    const found = read("tracerfy", { hit: true, persons: [pat, dana, { ...dana, phones: [{ number: "4325550101" }] }] });
    expect(found.phones?.map(p => [p.number, p.marked])).toEqual([["4325550100", maybe], ["4325550101", maybe], ["4325550199", other]]);
    expect([undefined, "opted out", maybe, elsewhere, other].map(doubt)).toEqual([0, 0, 1, 1, 2]);
  });

  it("keeps the stronger label, and never a dead line", () => {
    expect(read("tracerfy", { hit: true, persons: [{ ...pat, deceased: true }] }).phones?.[0].marked).toMatch(/deceased/i);
    // The same through the live path, which moves the mark off the person first.
    const gone = JSON.stringify({ hit: true, persons: [{ ...dana, deceased: true }, pat] });
    expect(mismatched("tracerfy", asked, labelMarks(asked, gone).body).phones?.map(p => p.marked)).toEqual([expect.stringMatching(/deceased/i), other]);
    const [flagged, ...rest] = read("tracerfy", { hit: true, persons: [{ ...pat, phones: [{ number: "4325550199", dnc: true, litigator: true }, { number: "4325550198", disconnected: true }] }] }).phones!;
    expect(flagged).toMatchObject({ dnc: true, litigator: true });
    expect(rest).toEqual([]);
  });

  it("returns nothing from an unreadable reply, a miss, or another source", () => {
    expect(mismatched("tracerfy", asked, "<html>")).toEqual({});
    expect(read("tracerfy", { hit: false, persons: [pat] })).toEqual({});
    expect(read("batchdata", { persons: [pat] })).toEqual({ phones: [], emails: [] });
  });
});
