import { expect, test } from "vitest";
import { officerPlan, officerEvidence } from "./lib/officerSearch";
const company = "Mesa Copper LLC";
const person = {
  name: "Reyes, Dana M.",
  address: "14 Pine Road, Big Spring, TX, 79720",
  title: "Manager",
  source: "tx-comptroller",
};
const input = { company, name: company, person, mailing: { city: "Houston", state: "TX", address: "72 Oak Lane" } };
const portfolio = {
  city: "Midland",
  county: "Midland",
  streets: ["11 Fir Drive"],
  domains: [],
  peers: ["Trinity Oaks LLC"],
};
const page = (text: string, url = "https://directory.example") => ({ text, url, title: "Public directory" });
const match = (...texts: string[]) =>
  officerEvidence(
    input,
    portfolio,
    texts.map((text) => page(text)),
    {},
  );
const address = "Dana M. Reyes, 14 Pine Rd, Big Spring TX";
const profile = "Dana Reyes, managing member, Mesa Copper LLC, Midland, Texas";

test("searches for the individual in the filed location, keeping street and ZIP local", () => {
  const plan = officerPlan(input, portfolio)!;
  expect(plan.name).toBe("Dana M. Reyes");
  expect(new Set(plan.queries).size).toBe(3);
  expect(plan.queries[0]).toMatch(/"Dana Reyes" "Big Spring, TX" directory phone/);
  expect(plan.queries[1]).toContain('"Dana M. Reyes"');
  expect(plan.queries[2]).toContain(company);
  expect(plan.queries.join(" ")).not.toMatch(/Pine|79720|Oak|Fir|Houston|\d/);
  const bad = officerPlan(
    { ...input, company: "14 Pine Rd LLC", person: { ...person, via: "info@example.org" } },
    { ...portfolio, peers: ["432-555-0123"] },
  );
  expect(bad?.queries.join(" ")).not.toMatch(/@|Pine|\d/);
});
test("no company site needed for single, same-record matches", () => {
  expect(match(address + " · dreyes@gmail.com · (432) 555-0119")).toEqual({
    phones: [{ number: "4325550119", type: "unknown", source: "officer-address" }],
    emails: [{ email: "dreyes@gmail.com", source: "officer-address" }],
  });
  expect(match(profile + " | Phone: 432-555-0119 | dana.reyes@gmail.com")).toEqual({
    phones: [{ number: "4325550119", type: "unknown", source: "officer-affiliation" }],
    emails: [{ email: "dana.reyes@gmail.com", source: "officer-affiliation" }],
  });
  const cityOnly = { ...input, person: { ...person, address: "Odessa, TX" } };
  expect(
    officerEvidence(
      cityOnly,
      portfolio,
      [page("Owner Dana Reyes | Trinity Oaks LLC | Odessa TX | direct (432) 555-0119")],
      {},
    ).phones,
  ).toHaveLength(1);
});
test("rejects namesakes, unrelated contacts, generic inboxes, shared agents and fragments", () => {
  for (const text of [
    "Dana Reyes Midland TX",
    "Dana Reyes 140 Pine Road Big Spring TX",
    "Dana Reyes 14 Pine Road New York NY",
    "Dana C. Reyes 14 Pine Road Big Spring TX",
    address + " Jr registered agent",
    "Dana Reyes Mesa Copper LLC Midland TX",
    "Dana Reyes member of Other Co Midland TX",
    "Dana Reyes manager Mesa Copper LLC",
    profile + " Former owner",
    profile + " Fax",
    profile + "\n\nOther Name",
    address + "…Other Contact",
    address + " tenant",
  ])
    expect(match(text + " Phone: 432-555-0109 dreyes@gmail.com"), text).toEqual({ phones: [], emails: [] });
  expect(match(profile + " info@company.com")).toEqual({ phones: [], emails: [] });
  expect(
    officerEvidence(input, portfolio, [page(address + " 432-555-0100", "https://www.tdlr.texas.gov/TABS/xyz")], {})
      .phones,
  ).toEqual([]);
  for (const p of [
    { ...person, name: "D. Reyes" },
    { ...person, title: "Registered agent" },
    { ...person, name: "John LLC" },
  ])
    expect(officerPlan({ ...input, person: p }, portfolio)).toBeUndefined();
});
test("keeps suffixes and rejects conflicting numbers or inboxes across results", () => {
  const junior = { ...input, person: { ...person, name: "Reyes, Dana M., Jr." } };
  expect(officerPlan(junior, portfolio)?.name).toBe("Dana M. Reyes Jr");
  expect(officerEvidence(junior, portfolio, [page(address + " 432-555-0100")], {}).phones).toEqual([]);
  expect(
    officerEvidence(junior, portfolio, [page(address.replace("Reyes", "Reyes Jr") + " 432-555-0100")], {}).phones,
  ).toHaveLength(1);
  expect(match(address + " 432-555-0100 432-555-0101").phones).toEqual([]);
  expect(
    match(address + " 432-555-0100 dreyes@gmail.com", profile + " Phone: 432-555-0101 dreyes@another.org"),
  ).toEqual({ phones: [], emails: [] });
});
