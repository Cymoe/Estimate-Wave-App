import { expect, test, vi } from "vitest";
import { ownerMatch, searchIdentity, individual, starterKey } from "./lib/ownerSearch";
import { liteSearch } from "./lib/exa";

const record = { name: "SAMPLE, JANET", mailing: { address: "100 Orchard St", city: "Midland", state: "TX", zip: "79701" } };
const who = searchIdentity(record)!;
const page = (text: string) => ({ title: "Janet Sample", url: "https://example.org/profile", text });
const one = "Janet Sample • 100 Orchard Street Midland TX 79701 • 432-555-0110 • janet.sample@example.org";
test("public searches omit property, street and ZIP and reject weak identities", () => {
  expect(who.query).toBe('"JANET SAMPLE" "Midland, TX" contact phone email');
  expect(individual({ ...record, kinds: ["land"] })).toBe(true);
  for (const name of ["WEST LLC", "SMITH FAMILY TRUST", "SMITH ESTATE"])
    expect(individual({ name, kinds: ["land"] })).toBe(false);
  expect(searchIdentity({ ...record, name: "Sample J" })).toBeUndefined();
  expect(searchIdentity({ ...record, mailing: { ...record.mailing, address: "" } })).toBeUndefined();
  expect(starterKey({ EXA_API_KEY: "paid", OUTREACH_EXA_STARTER_KEY: "unconfirmed" })).toBeUndefined();
  const older = { OUTREACH_EXA_STARTER_ONLY: "true", OUTREACH_EXA_STARTER_KEY: "older" };
  expect(starterKey(older)).toBe("older");
  expect(starterKey({ ...older, OUTREACH_EXA_KEY: "owner" })).toBeUndefined();
});
test("an owner, locality, street and attributable contact must be in the same snippet", () => {
  expect(ownerMatch(who, [page(one)])).toEqual({ phone: "4325550110", email: "janet.sample@example.org" });
  for (const text of [
    one.replace("Janet", "Other"),
    one.replace("100", "1100"),
    one.replace("Midland TX 79701", "Lubbock TX"),
    one.replace("Street", "Street\n\n"),
    "Relatives of " + one,
    "DNC " + one,
  ]) {
    expect(ownerMatch(who, [page(text)])).toEqual({ phone: undefined, email: undefined });
  }
  expect(ownerMatch(who, [page(one.replace("janet.sample", "someone"))]).email).toBeUndefined();
  expect(ownerMatch(who, [page(one), page(one.replace("0110", "0111"))]).phone).toBeUndefined();
});
test("provider-side credit and rate refusals never try another endpoint", async () => {
  for (const [code, expected] of [
    [402, "exhausted"],
    [429, "limited"],
    [403, "configuration"],
  ] as const) {
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: code }));
    expect(await liteSearch(who.query, "fake", request)).toBe(expected);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][1]?.redirect).toBe("error");
  }
});

import { ageRange, isBoomer } from "./lib/ownerAge";

test("Boomer classification uses fixed birth years, independent of the current birthday", () => {
  expect([1945,1946,1964,1965,undefined].map(isBoomer)).toEqual([false,true,true,false,false]);
  expect(ageRange(1964,2026)).toBe("61–62");
  expect(ageRange(1964,2027)).toBe("62–63");
});

test("only unambiguous birth years tied to the matched adult are retained, with no full date", () => {
  const source = (extra: string) => page(one.replace("Janet Sample","Janet Sample " + extra));
  const dated=source("was born on January 15, 1958");
  expect(ownerMatch(who,[dated]).birth).toBeUndefined();
  expect(ownerMatch(who,[dated],true).birth).toEqual({year:1958,domain:"example.org"});
  expect(ownerMatch(who,[dated,source("Born 1968")],true).birth).toBeUndefined();
  for(const wrong of ["Age 71","purchased in 1960","house built in 1958","was born in 2020","and Joyce Example born in 1958"])
    expect(ownerMatch(who,[source(wrong)],true).birth).toBeUndefined();
});

test("across list types a person can be eligible without land, and a brokerage is not a license holder", () => {
  for (const kind of ["commercial","investor","storage","industrial","recent_buyer","home_seller","wealthy","custom"]) {
    expect(individual({ ...record, kinds: [kind] })).toBe(true);
    expect(individual({ ...record, kinds: [kind], company: "An Agency" })).toBe(false);
  }
  const license = { ...record, name: "Janet Sample", kinds: ["realtor"], company:"Agency LLC" };
  expect(individual(license)).toBe(true);
  expect(searchIdentity(license)?.name).toBe("janet sample");
  expect(searchIdentity({...license, mailing:{city:"Midland",state:"TX"}})).toBeUndefined();
});
