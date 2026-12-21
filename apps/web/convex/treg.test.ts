import { describe, expect, it, vi } from "vitest";
import { tregDomain, tregEmail, tregPerson, tregPhone } from "./lib/treg";

const token = "test-only";
const fullName = "Jamie Reyes";
const domain = "redmesa.example";
const company = { name: "Red Mesa, LLC", city: "Midland", state: "TX", country: "US", domain };
const person = { name: fullName, title: "Managing Member", company_domain: domain, location: "Midland, TX, United States" };
const email = "jamie@redmesa.example";
const phone = "+1 (432) 555-0111";
const provider = "demo.people";
const headers = { "X-Treg-Cost-Micro": "0", "X-Treg-Served-By": provider };
const meta = { served_by: provider, outcome: "hit", charged_micro: 0 };
const hit = (output: object, extra = {}, h = headers) => Response.json({ output, _treg: { ...meta, ...extra } }, { headers: h });

describe("Treg complimentary company lookup", () => {
  it("uses fixed free-only requests for each stage and a separate free mailbox verdict", async () => {
    const fetchFn = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(hit({ companies: [company] }))
      .mockResolvedValueOnce(hit({ people: [person] }))
      .mockResolvedValueOnce(hit({ email }, { domain_match: true }))
      .mockResolvedValueOnce(hit({ valid: true, status: "valid" }))
      .mockResolvedValueOnce(hit({ phone }));
    expect(await tregDomain(token, "Red Mesa LLC", "MIDLAND", "TX", fetchFn)).toBe(domain);
    expect(await tregPerson(token, domain, fetchFn)).toEqual({ name: fullName, title: person.title, source: "treg" });
    expect(await tregEmail(token, domain, fullName, fetchFn)).toEqual({ email, source: "treg", verified: true });
    expect(await tregPhone(token, domain, fullName, fetchFn)).toEqual({ number: "4325550111", type: "unknown", source: "treg" });
    expect(fetchFn.mock.calls.map(([u]) => u)).toEqual([
      "companies.search", "people.search", "people.email.find", "people.email.verify", "people.phone.find",
    ].map((id) => "https://treg.to/call/treg." + id + ":free"));
    for (const [, init] of fetchFn.mock.calls) {
      expect(init).toMatchObject({ method: "POST", redirect: "error", signal: expect.anything() });
      const h = new Headers(init?.headers);
      expect(h.get("X-Treg-Token")).toBe(token);
      expect(h.get("X-Treg-Route-Max-Cost")).toBe("0");
      expect(h.get("X-Treg-Route-Strict-Filters")).toBe("1");
      expect(h.has("Authorization")).toBe(false);
      expect(h.has("X-Treg-Route-Verify")).toBe(false);
      expect(h.has("X-Treg-Route-Upgrade")).toBe(false);
    }
    expect(JSON.parse(String(fetchFn.mock.calls[3][1]?.body))).toEqual({ email });
    expect(JSON.parse(String(fetchFn.mock.calls[4][1]?.body))).toEqual({ domain, full_name: fullName });
  });

  it.each([400, 401, 402, 403, 422, 429, 503])("never removes the free suffix or retries after HTTP %i", async (status) => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response("secret", { status }));
    expect(await tregPhone(token, domain, fullName, request)).toBeUndefined();
    expect(request).toHaveBeenCalledExactlyOnceWith("https://treg.to/call/treg.people.phone.find:free", expect.anything());
  });

  it("ignores raw data, missing proof, billed or partial responses and untrusted upstream identities", async () => {
    for (const bad of [
      hit({ phone }, { charged_micro: 1 }), hit({ phone }, { served_by: "someone-else" }),
      hit({ phone }, { incomplete: true }), hit({ phone }, { ignored_filters: ["company_domain"] }),
      hit({ phone }, { outcome: "miss" }), hit({ phone }, {}, { ...headers, "X-Treg-Cost-Micro": "1" }),
      hit({ phone }, {}, { ...headers, "X-Treg-Served-Via": "own-key-fallback" } as typeof headers),
      Response.json({ output: { phone }, _treg: meta }), Response.json({ raw: { phone }, _treg: meta }, { headers }),
      new Response("not json", { headers }),
    ]) expect(await tregPhone(token, domain, fullName, async () => bad)).toBeUndefined();
    expect(await tregPhone(token, domain, fullName, async () => { throw new Error("secret"); })).toBeUndefined();
  });

  it("rejects namesakes, contradictory websites and unconfirmed domains", async () => {
    for (const differences of [{ name: "Red Mesa Inc" }, { city: "Odessa" }, { country: "UK" }, { state: "NM" },
      { website: "https://other.example" }, { domain: "gmail.com" }, { domain: "https://phishing.example/" }]) {
      expect(await tregDomain(token, company.name, "Midland", "TX", async () => hit({ companies: [{ ...company, ...differences }] }))).toBeUndefined();
    }
    expect(await tregDomain(token, company.name, "Midland", "TX", async () =>
      hit({ companies: [company, { ...company, domain: "different.example" }] }))).toBeUndefined();
    expect(await tregDomain(token, company.name, "Midland", "TX", async () =>
      hit({ companies: [{ ...company, domain: undefined, website: "https://www.redmesa.example/about" }] }))).toBe(domain);
  });

  it("rejects mismatched companies, weak roles and missing US evidence", async () => {
    expect(await tregPerson(token, domain, async () => hit({ people: [person, { ...person, name: "Sam Hill" }] }))).toBeUndefined();
    for (const changes of [{ name: "Red Mesa LLC" }, { title: "Assistant to the Owner" }, { title: "Former President" },
      { company_domain: "other.example" }, { location: "" }, { country: "Canada" }]) {
      expect(await tregPerson(token, domain, async () => hit({ people: [{ ...person, ...changes }] }))).toBeUndefined();
    }
  });

  it("requires a matching named mailbox and a positive verification, even if the finder claimed verified", async () => {
    for (const candidate of [hit({ email }), hit({ email }, { domain_match: false }), hit({ email: "x@another.example" }, { domain_match: true }),
      hit({ email: "sales@redmesa.example" }, { domain_match: true })]) {
      const fetchFn = vi.fn<typeof fetch>().mockResolvedValueOnce(candidate);
      expect(await tregEmail(token, domain, fullName, fetchFn)).toBeUndefined();
      expect(fetchFn).toHaveBeenCalledTimes(1);
    }
    for (const answer of [hit({ valid: false, status: "invalid" }), hit({ valid: true, status: "catch-all" }), new Response("", { status: 429 })]) {
      const fetchFn = vi.fn<typeof fetch>().mockResolvedValueOnce(hit({ email, verified: true }, { domain_match: true })).mockResolvedValueOnce(answer);
      expect(await tregEmail(token, domain, fullName, fetchFn)).toBeUndefined();
      expect(fetchFn).toHaveBeenCalledTimes(2);
    }
  });

  it("preserves prior blocks and refuses malformed or explicitly invalid numbers", async () => {
    expect(await tregPhone(token, domain, fullName, async () => hit({ phone, dnc: true, litigator: true }))).toMatchObject({ dnc: true, litigator: true });
    for (const result of [{ phone: "+44 123 45678" }, { phone: "1234567890" }, { phone: "4325550111x5" }, { phone, verified: false }]) {
      expect(await tregPhone(token, domain, fullName, async () => hit(result))).toBeUndefined();
    }
  });

  it("sends no request with missing credentials or an unsafe identifier", async () => {
    const request = vi.fn<typeof fetch>();
    expect(await tregPerson("", domain, request)).toBeUndefined();
    expect(await tregEmail(token, "gmail.com", fullName, request)).toBeUndefined();
    expect(await tregPhone(token, domain, "Red Mesa LLC", request)).toBeUndefined();
    expect(request).not.toHaveBeenCalled();
  });

  it("cancels a stalled request without querying another endpoint", async () => {
    vi.useFakeTimers();
    try {
      const request = vi.fn<typeof fetch>().mockImplementation((_, options) => new Promise((_, reject) =>
        options?.signal?.addEventListener("abort", () => reject(new Error("secret")))));
      const result = tregPerson(token, domain, request);
      await vi.advanceTimersByTimeAsync(8_001);
      expect(await result).toBeUndefined();
      expect(request).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
