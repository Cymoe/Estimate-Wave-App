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
