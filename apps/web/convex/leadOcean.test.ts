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
    .mockResolvedValueOnce(Response.json({ ...free, records: { ...records, remaining: 3, used: 997 } }))
    .mockResolvedValueOnce(Response.json({ data: [row] }))
    .mockResolvedValueOnce(Response.json({ ...free, account: { ...account, plan: "solo" } }));
  vi.stubGlobal("fetch", send);
  const reserve = vi.fn(async () => true);
  expect(await oceanGroup("fake", slot)(input, portfolio, {}, reserve)).toHaveProperty("issue");
  expect(reserve).toHaveBeenCalledExactlyOnceWith(2);
  expect(JSON.parse(String(send.mock.calls[1][1]?.body))).toEqual({
    limit: 2,
    q: "Dana Reyes",
    city: ["midland"],
    country: ["US"],
  });
  expect(send).toHaveBeenCalledTimes(3);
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
    .mockResolvedValueOnce(
      Response.json({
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
  expect(send).toHaveBeenCalledTimes(2);
});
