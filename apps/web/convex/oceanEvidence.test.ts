import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Report } from "./lib/investorDiscovery";
import { oceanGroup, recheckEvidence } from "./lib/leadOcean";
import { open } from "./lib/secretBox";
import { type EvidenceStore } from "./lib/oceanEvidence";

const input = {
  name: "Orchard Ridge LLC",
  company: "Orchard Ridge LLC",
  person: { name: "Dana Reyes", source: "tx-comptroller" },
  mailing: { city: "Midland", state: "TX" },
};
const portfolio = { city: "Midland", county: "Midland", streets: [], domains: [], peers: [] };
const newLink = { ...portfolio, aliases: ["Pecos Supply LLC"] };
const scope = { listId: "investors", contactId: "investor", identity: "filing 1" };
const free = {
  account: { plan: "Free", suspended: false },
  records: { ceiling: 1000, used: 0, remaining: 1000, whenOver: "refused" },
  key: { scopes: ["enrich", "search"] },
};
const makeRow = (id: string, company = "Pecos Supply", name = "Dana Reyes", state: string | null = "TX") => ({
  profile_data: { profile_full_name: name, profile_address: { city: "Midland", state, country_code: "US" } },
  meta: { source_ids: { person_id: id } },
  contact_data: { contact_current_experiences: [{ company_name: company, job_title: "Owner" }] },
});
const person = makeRow("101010100001");
const send = vi.fn<typeof fetch>();
const reserved = vi.fn<(n: number) => Promise<boolean>>().mockResolvedValue(true);
const offline = () => oceanGroup("test-only", async () => {});
function mockSearch(rows: unknown[], meta: object = {}) {
  send
    .mockResolvedValueOnce(Response.json(free))
    .mockResolvedValueOnce(Response.json({ data: [], meta: { countOnly: true, total: rows.length } }))
    .mockResolvedValueOnce(Response.json(free))
    .mockResolvedValueOnce(Response.json({ data: rows, meta }));
}
function storage(): EvidenceStore {
  return {
    scope,
    save: async function (box) {
      this.previous = box;
      return true;
    },
  };
}
beforeEach(() => {
  vi.stubEnv("MAILBOX_KEY", btoa("e".repeat(32)));
  vi.stubGlobal("fetch", send);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  send.mockReset();
  reserved.mockClear();
});

test("the saved set outlives the worker and a local recheck never reserves or fetches", async () => {
  const store = storage();
  mockSearch([person]);
  await offline()(input, portfolio, {}, reserved, undefined, store);
  expect(send).toHaveBeenCalledTimes(4);
  const box = store.previous!;
  send.mockClear();
  reserved.mockClear();
  const stats = {};
  await offline()(input, portfolio, stats, reserved, undefined, store);
  expect(stats).toMatchObject({ oceanCached: 1, oceanProbable: 1, oceanProfile1_score: 60 });
  expect(await recheckEvidence(input, newLink, scope, box)).toMatchObject({
    oceanConfirmed: 1,
    oceanProfile1_score: 95,
  });
  expect(await recheckEvidence(input, newLink, { ...scope, identity: "edited filing" }, box)).toBeNull();
  expect(store.previous).toEqual(box);
  expect(reserved).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  vi.stubEnv("MAILBOX_KEY", btoa("x".repeat(32)));
  expect(await offline()(input, newLink, {}, reserved, undefined, store)).toHaveProperty("issue");
  expect(send).not.toHaveBeenCalled();
});

test("a later authorized worker may request only the reveal, and a suppressed reveal removes the saved ID", async () => {
  const store = storage();
  mockSearch([person]);
  await offline()(input, portfolio, {}, reserved, undefined, store);
  send.mockClear();
  reserved.mockClear();
  send
    .mockResolvedValueOnce(Response.json(free))
    .mockResolvedValueOnce(Response.json({ data: { ...person, dnc: true } }));
  const stats = {};
  await offline()(input, newLink, stats, reserved, undefined, store);
  expect(stats).toMatchObject({ oceanCached: 1, oceanRevealRejected: 1, oceanReasonSuppressed: 1 });
  expect(send.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual(["/v1/account", "/v1/people/enrich"]);
  expect(reserved.mock.calls).toEqual([[1]]);
  expect(await open(store.previous!)).not.toContain("101010100001");
  expect(await recheckEvidence(input, newLink, scope, store.previous!)).toBeNull();
  await offline()(input, newLink, {}, reserved, undefined, store);
  expect(send).toHaveBeenCalledTimes(2);
});

test("a full check can downgrade a search. Only the updated, sanitized evidence survives", async () => {
  const store = storage();
  mockSearch([makeRow("101010100001", "Orchard Ridge")], { depthCapped: "false" });
  send.mockResolvedValueOnce(Response.json(free)).mockResolvedValueOnce(
    Response.json({
      data: {
        ...person,
        contact_data: { ...person.contact_data, contact_emails: [{ email: "secret@test.example" }] },
      },
    }),
  );
  const stats = {};
  await offline()(input, portfolio, stats, reserved, undefined, store);
  expect(stats).toMatchObject({ oceanSaved: 1, oceanProbable: 1, oceanRevealRejected: 1 });
  const plain = await open(store.previous!);
  expect(plain).toContain("Pecos Supply");
  expect(plain).not.toContain("secret@test.example");
  expect(await recheckEvidence(input, portfolio, scope, store.previous!)).toMatchObject({ oceanProbable: 1 });
});

test("a cached partial page never reveals even when new evidence identifies a single strong candidate", async () => {
  const store = storage();
  mockSearch([person], { nextCursor: "private cursor", depthCapped: true, total: 6 });
  await offline()(input, portfolio, {}, reserved, undefined, store);
  const review = await recheckEvidence(input, newLink, scope, store.previous!);
  expect(review).toMatchObject({
    oceanCursor: 1,
    oceanDepth: 1,
    oceanMoreTotal: 1,
    oceanProfile1_probable_incomplete: 1,
    oceanProfile1_score: 95,
  });
  expect(await open(store.previous!)).not.toContain("private cursor");
  send.mockClear();
  reserved.mockClear();
  await offline()(input, newLink, {}, reserved, undefined, store);
  expect(send).not.toHaveBeenCalled();
  expect(reserved).not.toHaveBeenCalled();
});

test("two newly qualified IDs remain ambiguous even when one has a higher evidence score", async () => {
  const store = storage();
  mockSearch([person, makeRow("20", "Pecos Supply", "Dana M Reyes")]);
  await offline()(input, portfolio, {}, reserved, undefined, store);
  const review = await recheckEvidence(input, newLink, scope, store.previous!);
  expect(review).toMatchObject({ oceanReasonAmbiguous: 2, oceanProfile1_score: 95, oceanProfile2_score: 85 });
  expect(review?.oceanConfirmed).toBeUndefined();
  expect(send).toHaveBeenCalledTimes(4);
});

test("a partial snapshot and a changed search area both preserve the hold", async () => {
  const store = storage();
  const unsafe = {
    ...makeRow("20000"),
    profile_data: { ...person.profile_data, profile_headline: "Call 432-555-0101" },
  };
  mockSearch([unsafe, person]);
  const stats = {};
  await offline()(input, portfolio, stats, reserved, undefined, store);
  expect(stats).toMatchObject({ oceanSaved: 1, oceanUnstored: 1 });
  const plain = await open(store.previous!);
  expect(plain).not.toMatch(/555-0101|20000/);
  expect(await recheckEvidence(input, { ...newLink, city: "Odessa" }, scope, store.previous!)).toMatchObject({
    oceanScopeChanged: 1,
    oceanOmitted: 1,
    oceanProfile2_probable_incomplete: 1,
  });
});

test("offline regression at the prior run's volume: every eligible profile can be rescored across 44 held pages", async () => {
  // Synthetic fixtures. No uncached owner data, original IDs or real provider metadata.
  const totals: Report = {};
  let offset = 0;
  for (let i = 0; i < 44; i++) {
    const store = storage();
    const rows = Array.from({ length: i < 24 ? 2 : 1 }, () => {
      const n = ++offset,
        id = String(n);
      if (n <= 36) return makeRow(id);
      if (n <= 55) return makeRow(id, "Pecos Supply", "Dana Reyes", null);
      if (n <= 66) return makeRow(id, "Pecos Supply", "Other Name");
      return makeRow(id, "Pecos Supply", "Dana Reyes", "NM");
    });
    mockSearch(rows, { nextCursor: "opaque" });
    const stats: Report = {};
    await offline()(input, portfolio, stats, reserved, undefined, store);
    for (const [key, n] of Object.entries(stats)) totals[key] = (totals[key] ?? 0) + n;
    if (store.previous) {
      const check = await recheckEvidence(input, newLink, scope, store.previous);
      expect(check?.oceanProbable).toBe(stats.oceanProbable);
      expect(check?.oceanConfirmed).toBeUndefined();
    }
  }
  expect(totals).toMatchObject({
    oceanSearches: 44,
    oceanCapped: 44,
    oceanCursor: 44,
    oceanReturned: 68,
    oceanReasonWeakAffiliation: 36,
    oceanReasonWeakLocation: 19,
    oceanSaved: 55,
    oceanRejected: 13,
  });
  expect(send).toHaveBeenCalledTimes(44 * 4);
  expect(send.mock.calls.some(([url]) => String(url).includes("enrich"))).toBe(false);
});
