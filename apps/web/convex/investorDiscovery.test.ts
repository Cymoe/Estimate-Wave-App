import { expect, test, vi } from "vitest";
import { freeCompany } from "./lib/freeCompany";
import { evidence, personLocation, mailbox, officeLines } from "./lib/investorDiscovery";
const name = "Dana Reyes",
  company = "Mesa Ridge Land LLC",
  domain = "mesaridgeland.com";
const input = {
  name: company,
  company,
  mailing: { city: "Midland", state: "TX" },
  person: { name, source: "roll", address: "16 Pine St, Odessa, TX, 79760" },
};
const portfolio = { city: "Midland", county: "Midland", streets: ["11 Main St"], peers: [], domains: [] };
const args = {
  input,
  portfolio,
  stats: {},
  byField: true,
  needPhone: true,
  needEmail: true,
  blocked: [],
  verify: async () => ({ verdict: "valid" as const }),
};
const page = (text: string, url = "https://directory.example/page") => ({ url, title: company, text });
test("find a manager without a website and keep the street and ZIP out of the search", async () => {
  const search = vi.fn(async () => [page("Dana Reyes · 16 Pine Street, Odessa TX · dreyes@example.org · 432-555-0123")]);
  const answer = await freeCompany({ ...args, search });
  expect(answer).toMatchObject({ phone: { number: "4325550123" }, email: { email: "dreyes@example.org", verified: true } });
  expect(search).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(search.mock.calls)).not.toMatch(/Pine|79760/);
  expect(personLocation(input, name)?.city).toBe("odessa");
  expect(evidence(input, portfolio, name, [page("Dana Reyes 17 Pine St Odessa TX 432-555-0123")]).contacts).toEqual([]);
});
test("TABS only accepts an owner, Chamber accepts only an exact member, ambiguous numbers remain private", () => {
  const tabs = "https://www.tdlr.texas.gov/TABS/Projects/TABS123";
  const text =
    "11 Main Street\nRAS Phone: 432-555-0100\nOwner Name: " +
    company +
    "\nOwner Address: 1 Harbor\nOwner Phone: (432) 555-0101";
  expect(evidence(input, portfolio, name, [page(text, tabs)]).contacts).toEqual([{ source: "tdlr", number: "4325550101" }]);
  expect(evidence(input, portfolio, name, [page(text.replace(company, "Another LLC"), tabs)]).contacts).toEqual([]);
  const member = page("Midland TX\n(432) 555-0102", "https://business.midlandtxchamber.com/list/member/ex");
  expect(evidence(input, portfolio, name, [member]).contacts[0]?.number).toBe("4325550102");
  expect(evidence(input, portfolio, name, [{ ...member, title: "Wrong company" }]).contacts).toEqual([]);
  expect(mailbox("dreyes@" + domain, name)).toBe("named");
  expect(mailbox("leasing@" + domain, name)).toBe("office");
  expect(officeLines([page("Fax: 432-555-0199\n432-555-0110", "https://" + domain)], domain)).toEqual(["4325550110"]);
  expect(officeLines([page("432-555-0110\n432-555-0111", "https://" + domain)], domain)).toEqual([]);
});
test("new zero-price routes require independent identity evidence, no paid or reveal calls", async () => {
  const request = vi.fn<typeof fetch>(async (url) => {
    const headers = { "X-Treg-Cost-Micro": "0" };
    if (String(url).includes("akta.companies.search"))
      return Response.json({ data: [{ name: company, website: domain }] }, { headers });
    if (String(url).includes("hunter.domain-finder"))
      return Response.json({ data: [{ company_name: company, domain }] }, { headers });
    if (String(url).includes("dropleads.people.search"))
      return Response.json(
        {
          data: {
            leads: [{ companyName: company, fullName: name, phoneNumbers: ["4325550156"], email: "never@example.org" }],
          },
        },
        { headers },
      );
    return Response.json({}, { headers });
  });
  const result = await freeCompany({ ...args, token: "fake", search: async () => [] }, request);
  expect(result.email).toBeUndefined();
  expect(result.phone).toBeUndefined();
  for (const id of ["akta", "forager", "companyenrich", "jobspipe", "dropleads"])
    expect(request.mock.calls.some(([url]) => String(url).includes("/call/" + id + "."))).toBe(true);
  for (const [url, init] of request.mock.calls) {
    expect(String(url)).toMatch(/:free(?:\?|$)/);
    expect(String(url)).not.toContain("unlock");
    expect(new Headers(init?.headers).get("X-Treg-Route-Max-Cost")).toBe("0");
  }
});
test("slow free autocomplete can finish after eight seconds while public records are searched", async () => {
  vi.useFakeTimers();
  try {
    let responseAt = 0;
    let publicAt = 0;
    const stats: Record<string, number> = {};
    const request: typeof fetch = async (url, init) => {
      if (String(url).includes("/forager.")) {
        await new Promise((resolve) => setTimeout(resolve, 11_500));
        init?.signal?.throwIfAborted();
        responseAt = Date.now();
      }
      return Response.json({}, { headers: { "X-Treg-Cost-Micro": "0" } });
    };
    const answer = freeCompany(
      {
        ...args,
        stats,
        token: "fake",
        search: async (q) => {
          if (q.includes("TABS/")) publicAt = Date.now();
          return [];
        },
      },
      request,
    );
    await vi.runAllTimersAsync();
    await answer;
    expect(publicAt).toBeGreaterThan(0);
    expect(responseAt).toBeGreaterThan(publicAt);
    expect(stats["timeout-forager"]).toBeUndefined();
  } finally {
    vi.useRealTimers();
  }
});
