import { describe, expect, it, vi } from "vitest";
import { tregEmailCandidate } from "./lib/treg";
import { checkTreg } from "./lib/freeEmail";
import { trackTreg, type TregObservation } from "./lib/tregTracking";

const route = "treg.people.email.find";
const slug = "hunter.people.email.find";
const base = "https://treg.to/call/";
const target = base + route + ":free";
const direct = base + "hunter.domain-finder:free?company=Example";
const headers = { "X-Treg-Cost-Micro": "0", "X-Treg-Served-By": slug };
const email = "jamie@sample.example";
const reply = (meta = {}, extra = {}) => Response.json({
  _treg: { served_by: slug, charged_micro: 0, outcome: "hit", domain_match: true, ...meta },
  output: { email, valid: true, status: "deliverable" },
}, { headers: { ...headers, ...extra } });

function mock(response: Response) {
  const observations: TregObservation[] = [];
  const send = vi.fn<typeof fetch>().mockResolvedValue(response);
  const request = trackTreg(send, (item) => observations.push(item));
  return { request, send, observations };
}

describe("Treg request tracking", () => {
  it("keeps the original guarded adapter, caller signal and response intact and only emits public labels", async () => {
    const { request, send, observations } = mock(reply());
    expect(await tregEmailCandidate("secret", "sample.example", "Jamie Reyes", request))
      .toEqual({ email, source: "treg" });
    expect(send).toHaveBeenCalledExactlyOnceWith(target, expect.objectContaining({
      signal: expect.anything(), redirect: "error", headers: expect.objectContaining({ "X-Treg-Route-Max-Cost": "0" }),
    }));
    expect(observations).toEqual([{ route, provider: "hunter", outcome: "hit" }]);
  });

  it("separates verification from finding, and a reported miss from an error", async () => {
    const { request, observations } = mock(reply({ served_by: "hunter" }, { "X-Treg-Served-By": "hunter" }));
    expect(await checkTreg(email, "secret", request)).toEqual({ verdict: "valid", provider: "treg" });
    expect(observations).toEqual([{ route: "treg.people.email.verify", provider: "hunter", outcome: "hit" }]);
    const miss = mock(Response.json({ _treg: { served_by: slug, charged_micro: 0, outcome: "miss" } }, { headers }));
    await miss.request(target);
    expect(miss.observations).toEqual([{ route, provider: "hunter", outcome: "miss" }]);
  });

  it.each(["companies.search", "companies.enrich", "people.search", "people.phone.find"])(
    "keeps separate routed operations for %s", async (tool) => {
      const id = "leadmagic." + tool;
      const { request, observations } = mock(reply({ served_by: id }, { "X-Treg-Served-By": id }));
      await request(base + "treg." + tool + ":free");
      expect(observations).toEqual([{ route: "treg." + tool, provider: "leadmagic", outcome: "hit" }]);
    },
  );

  it("never attributes an untrusted routed response or exposes upstream data", async () => {
    for (const response of [
      reply({ charged_micro: 1 }), reply({ served_by: "unexpected" }), reply({ incomplete: true }),
      reply({ ignored_filters: ["domain"] }), reply({}, { "X-Treg-Route-Incomplete": "true" }),
      reply({}, { "X-Treg-Ignored-Filters": "name" }), reply({}, { "X-Treg-Served-Via": "key" }),
      reply({}, { "X-Treg-Error": "secret" }), reply({}, { "X-Treg-Cost-Micro": "1" }),
      reply({ served_by: "hunter." + email }, { "X-Treg-Served-By": "hunter." + email }),
      reply({ served_by: "hunter" }), reply({ served_by: undefined }), reply({ charged_micro: undefined }),
      reply({ served_by: email }, { "X-Treg-Served-By": email }),
      new Response("secret", { headers }), new Response("error", { status: 429 }), Response.json({}),
    ]) {
      const { request, observations } = mock(response);
      expect(await request(target)).toBe(response);
      expect(response.bodyUsed).toBe(false);
      expect(observations).toEqual([{ route, provider: "unknown", outcome: expect.stringMatching(/^(unknown|error)$/) }]);
    }
  });

  it("does not count ambiguous or incomplete results as hits", async () => {
    for (const response of [reply({ domain_match: false }), reply({ outcome: "other" }),
      reply({}, { "X-Treg-Result-State": "empty" }), Response.json({ output: { email } }, { headers })]) {
      const { request, observations } = mock(response);
      await request(target);
      expect(observations[0].outcome).toBe("unknown");
    }
  });

  it.each([
    "hunter.domain-finder", "akta.companies.search", "companyenrich.companies.autocomplete",
    "forager.companies.autocomplete", "jobspipe.companies.suggest", "dropleads.people.search",
    "quickenrich.people.search", "crustdata.companies.identify", "hlrlookup.people.phone.validate",
  ])("tracks the requested direct tool %s without interpreting raw data as a success", async (tool) => {
    const { request, observations } = mock(Response.json({ data: [email] }, { headers: { "X-Treg-Cost-Micro": "0" } }));
    const result = await request(new URL(base + tool + ":free?company=Example"));
    expect(await result.json()).toEqual({ data: [email] });
    expect(observations).toEqual([{ route: tool, provider: tool.split(".")[0], outcome: "unknown" }]);
  });

  it.each([
    ["hunter.domain-finder", { data: [{ company_name: "Sample", domain: "sample.example" }] }, { data: [] }],
    ["akta.companies.search", { data: [{ name: "Sample", website: "sample.example" }] }, { data: [] }],
    ["companyenrich.companies.autocomplete", { items: [{ name: "Sample", domain: "sample.example" }] }, { items: [] }],
    ["forager.companies.autocomplete", { results: [{ text: "Sample - sample.example" }] }, { results: [] }],
    ["jobspipe.companies.suggest", { candidates: [{ text: "Sample - sample.example" }] }, { candidates: [] }],
    ["quickenrich.people.search", { data: [{ company_name: "Sample", company_url: "https://sample.example/" }] }, { data: [] }],
    ["dropleads.people.search", { data: { leads: [{ fullName: "Sample Name", companyName: "Sample" }] } }, { data: { leads: [] } }],
    ["crustdata.companies.identify", [{ matches: [{ company_data: { basic_info: { name: "Sample", primary_domain: "sample.example" } } }] }], [{ matches: [] }]],
    ["hlrlookup.people.phone.validate", { results: [{ error: "NONE", credits_spent: 0, detected_telephone_number: "14325550183", telephone_number_type: "MOBILE" }] }, { results: [] }],
  ] as const)("distinguishes native results from empty rows on %s", async (tool, found, empty) => {
    for (const data of [found, empty]) {
      const { request, observations } = mock(Response.json(data, { headers: { "X-Treg-Cost-Micro": "0" } }));
      const response = await request(base + tool + ":free");
      expect(await response.json()).toEqual(data);
      expect(observations).toEqual([{ route: tool, provider: tool.split(".")[0], outcome: data === found ? "hit" : "miss" }]);
    }
  });

  it("does not treat conflicting, malformed, paid or error responses as direct hits", async () => {
    const found = { data: [{ company_name: "Sample", domain: "sample.example" }] };
    const zero = { "X-Treg-Cost-Micro": "0" };
    for (const response of [
      Response.json(found, { headers: { ...zero, "X-Treg-Served-By": "companyenrich" } }),
      Response.json(found, { headers: { ...zero, "X-Treg-Result-State": "empty" } }),
      Response.json({ data: [{ domain: "sample.example" }] }, { headers: zero }),
      Response.json({ ...found, error: "private" }, { headers: zero }),
      Response.json(found, { headers: { "X-Treg-Cost-Micro": "1" } }),
      new Response("not json", { headers: zero }),
    ]) {
      const { request, observations } = mock(response);
      expect(await request(direct)).toBe(response);
      expect(response.bodyUsed).toBe(false);
      expect(observations).toEqual([{ route: "hunter.domain-finder", provider: "hunter", outcome: expect.stringMatching(/^(unknown|error)$/) }]);
    }
  });

  it("does not observe other domains, non-free endpoints, or unknown paths", async () => {
    const { request, send, observations } = mock(reply());
    for (const url of [base + route, base + "untrusted.owner:free", target.replace("treg.to", "treg.to.example")]) {
      await request(url);
    }
    expect(send).toHaveBeenCalledTimes(3);
    expect(observations).toEqual([]);
  });

  it("never retries on errors or lets diagnostics mask an exception or result", async () => {
    const error = new Error("private error");
    const response = reply();
    const send = vi.fn<typeof fetch>().mockRejectedValueOnce(error).mockResolvedValueOnce(response);
    const log = vi.fn(() => { throw new Error("cannot record"); });
    const request = trackTreg(send, log);
    await expect(request(direct)).rejects.toBe(error);
    expect(log).toHaveBeenCalledExactlyOnceWith({ route: "hunter.domain-finder", provider: "hunter", outcome: "error" });
    expect(await request(target)).toBe(response);
    expect(send).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenCalledTimes(2);
  });
});
