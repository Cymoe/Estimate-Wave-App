import { expect, test, vi } from "vitest";
import { companySite, discoveryVendors } from "./lib/freeDiscovery";
import { waterfall, withDiscovery, type TraceInput, type Vendor } from "./lib/skipTrace";

const place = { company: "Mesa Ridge Land LLC", city: "Midland", state: "TX" };
const input: TraceInput = { name: place.company, company: place.company, mailing: { address: "100 Side St", city: place.city, state: place.state } };
const domain = "mesaridgeland.com";
const name = "Dana Reyes";
const page = { url: "https://www." + domain, title: place.company, text: "Midland, Texas\nOwner: Dana Reyes\ndana.reyes@mesaridgeland.com\nMain: 432-555-0181" };
const env = { TREG_TOKEN: "test-only" };
const fieldNames = ["person", "email", "phone"] as const;
function paidVendor(): Vendor {
  return { name: "fallback", connected: true, fields: [...fieldNames], trace: vi.fn(async () => ({
    person: { name, source: "fallback" }, emails: [{ email: "other@example.com", source: "fallback" }],
    phones: [{ number: "4325550182", type: "unknown" as const, source: "fallback" }],
  })) };
}
const freeResponse = (output: object) => Response.json({
  _treg: { served_by: "demo", outcome: "hit", charged_micro: 0, domain_match: true }, output,
}, { headers: { "X-Treg-Served-By": "demo", "X-Treg-Cost-Micro": "0" } });

test("one public company search fills all three fields without calling Treg or paid providers", async () => {
  const search = vi.fn<(query: string) => Promise<typeof page[]>>(async () => [page]);
  const request = vi.fn<typeof fetch>();
  const paid = paidVendor();
  const result = await waterfall(input, withDiscovery([paid], discoveryVendors(env, search, request)), [...fieldNames]);
  expect(result.map((r) => r.source)).toEqual(["exa", "exa", "exa"]);
  expect(result[1].found.phones).toMatchObject([{ number: "4325550181", line: "work" }]);
  expect(result[2].found.emails).toEqual([{ email: "dana.reyes@" + domain, source: "exa" }]);
  expect(search).toHaveBeenCalledTimes(1);
  expect(search.mock.calls[0][0]).not.toMatch(/Side St/i);
  expect(request).not.toHaveBeenCalled();
  expect(paid.trace).not.toHaveBeenCalled();
});

test("after state records and Exa miss, free Treg can match an officer and contacts before a paid request", async () => {
  const search = vi.fn(async () => []);
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(freeResponse({ companies: [{ ...place, name: place.company, domain }] }))
    .mockResolvedValueOnce(freeResponse({ people: [{ name, title: "Managing Member", company_domain: domain, country: "US" }] }))
    .mockResolvedValueOnce(freeResponse({ email: "dana@" + domain }))
    .mockResolvedValueOnce(freeResponse({ valid: true, status: "valid" }))
    .mockResolvedValueOnce(freeResponse({ phone: "4325550181" }));
  const paid = paidVendor();
  const state = { name: "tx-comptroller", connected: true, fields: ["person"], free: true, trace: vi.fn(async () => ({})) } satisfies Vendor;
  const stack = withDiscovery<Vendor>([state, paid], discoveryVendors(env, search, request));
  const result = await waterfall(input, stack, [...fieldNames]);
  expect(result.map((r) => r.source)).toEqual(["treg", "treg", "treg"]);
  expect(state.trace.mock.invocationCallOrder[0]).toBeLessThan(search.mock.invocationCallOrder[0]);
  expect(search.mock.invocationCallOrder[0]).toBeLessThan(request.mock.invocationCallOrder[0]);
  expect(request).toHaveBeenCalledTimes(5);
  for (const [url, init] of request.mock.calls) {
    expect(url).toMatch(/:free$/);
    expect(new Headers(init?.headers).get("X-Treg-Route-Max-Cost")).toBe("0");
    expect(init?.body).not.toContain("Side St");
  }
  expect(paid.trace).not.toHaveBeenCalled();
});

test("a previous filing wins, with Exa's matched domain reused to fill only the missing field", async () => {
  const state: Vendor = { name: "tx-comptroller", connected: true, fields: ["person"], free: true,
    trace: async () => ({ person: { name: "Sam Knox", source: "tx-comptroller" } }) };
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(freeResponse({ email: "sam@" + domain }))
    .mockResolvedValueOnce(freeResponse({ valid: true, status: "deliverable" }));
  const result = await waterfall(input, withDiscovery([state], discoveryVendors(env, async () => [page], request)), ["person", "email"]);
  expect(result.map((r) => r.source)).toEqual(["tx-comptroller", "treg"]);
  expect(request).toHaveBeenCalledTimes(2);
  expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toEqual({ domain, full_name: "Sam Knox" });
});

test("outages never trigger a paid route at either provider or duplicate existing fallback calls", async () => {
  const paid = paidVendor();
  const search = vi.fn(async () => { throw new Error("limited"); });
  const request = vi.fn<typeof fetch>().mockResolvedValue(new Response("", { status: 402 }));
  const results = await waterfall(input, withDiscovery([paid], discoveryVendors(env, search, request)), [...fieldNames]);
  expect(results.map((r) => r.source)).toEqual(["fallback", "fallback", "fallback"]);
  expect(paid.trace).toHaveBeenCalledTimes(1);
  expect(search).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledExactlyOnceWith("https://treg.to/call/treg.companies.search:free", expect.anything());
});

test("rejects directories, wrong towns, ambiguous people, fax lines and competing domains", () => {
  expect(companySite(place, [{ ...page, url: "https://directory.com" }])).toBeUndefined();
  expect(companySite(place, [{ ...page, url: "http://" + domain }])).toBeUndefined();
  expect(companySite(place, [{ ...page, text: page.text.replace("Texas", "Ohio") }])).toBeUndefined();
  expect(companySite(place, [page, { ...page, url: "https://mesaridgeland.net" }])).toBeUndefined();
  const site = companySite(place, [{ ...page, text: "Midland TX\nFax: 4325550181\nOwner: Dana Reyes\nPresident: Sam Knox\ninfo@gmail.com" }]);
  expect(site).toEqual({ domain, person: undefined, phones: [], emails: [] });
});

test("no company location, personal trust or individual ever triggers discovery", async () => {
  const search = vi.fn(async () => []);
  const request = vi.fn<typeof fetch>();
  for (const values of [{ mailing: {} }, { company: "Dana Reyes Family Trust" }, { company: undefined }]) {
    await waterfall({ ...input, ...values }, discoveryVendors(env, search, request), [...fieldNames]);
  }
  expect(search).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
});
