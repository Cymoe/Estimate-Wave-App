import { expect, test } from "vitest";
import type { Page, Portfolio } from "./lib/investorDiscovery";
import { qualifiedOfficer, resolveWorkIdentity, workName } from "./lib/workIdentity";

const company = "Mesa Copper LLC";
const person = {
  name: "Dana Reyes",
  title: "Manager",
  source: "tx-comptroller",
};
const input = {
  company,
  name: company,
  person,
  mailing: { city: "Midland", state: "TX" },
};
const portfolio: Portfolio = {
  county: "Midland",
  city: "Midland",
  domains: [],
  streets: [],
  peers: [],
};
const page: Page = {
  url: "https://www.mesacopper.com/team",
  title: "Mesa Copper | Leadership",
  text: "Dana Reyes, Managing Member of Mesa Copper LLC, Midland, TX.",
};
const other = {
  url: "https://northpeak.com/team",
  title: "North Peak | Leadership",
  text: "Dana Reyes, President at North Peak, Midland, TX.",
};
const profile = {
  url: "https://www.linkedin.com/in/dana-reyes",
  title: "Dana Reyes - Managing Member at Mesa Copper LLC | LinkedIn",
  text: "Midland, Texas",
};
const match = (...pages: Page[]) => resolveWorkIdentity(input, portfolio, pages);
const expected = { person: person.name, domain: "mesacopper.com", company };

test("uses complete filed names, refuses intermediaries, initials and former officers", () => {
  expect(workName({ ...person, name: "Reyes, Dana M., Jr." })).toEqual({
    first: "Dana",
    last: "Reyes",
  });
  expect(qualifiedOfficer(undefined)).toBe(false);
  for (const title of [
    "Registered Agent",
    "agent",
    "Attorney",
    "Nominee",
    "Assistant",
    "Former manager",
    "Trustee",
    "Retired CEO",
  ])
    expect(qualifiedOfficer({ ...person, title }), title).toBe(false);
  for (const name of [
    "J. P. Reyes",
    "D. Reyes",
    "J.P. Reyes",
    "Dana R.",
    "Dana",
    "Jane Doe LLC",
    "UNKNOWN OWNER",
    "Dana and Jeff Reyes",
  ])
    expect(qualifiedOfficer({ ...person, name }), name).toBe(false);
  expect(
    resolveWorkIdentity({ ...input, person: { ...person, title: "Registered Agent" } }, portfolio, [page]),
  ).toBeUndefined();
});

test("links first-party business sites to this officer and a recorded location", () => {
  expect(match(page)).toEqual(expected);
  expect(match({ ...page, text: "Dana Reyes, Founder & CEO of Mesa Copper LLC, Midland, Texas" })).toEqual(expected);
  expect(match(page, { ...page, url: "https://mesacopper.com" })).toEqual(expected);
  expect(match()).toBeUndefined();
  expect(match({ ...page, url: "https://mc-texas.com" })).toBeUndefined();
  expect(
    resolveWorkIdentity(input, { ...portfolio, domains: ["mc-texas.com"] }, [{ ...page, url: "https://mc-texas.com" }]),
  ).toEqual({ ...expected, domain: "mc-texas.com" });
  expect(resolveWorkIdentity(input, { ...portfolio, domains: ["mc-texas.com"] }, [])).toBeUndefined();
  expect(match({ ...page, url: "https://mesacopper.net" }, page)).toBeUndefined();
  for (const url of [
    "http://mesacopper.com",
    "https://mesacopper.com.evil.com",
    "https://bad@mesacopper.com",
    "https://mesacopper.com:8443",
    "https://bizapedia.com",
    "bad url",
  ])
    expect(match({ ...page, url }), url).toBeUndefined();
  for (const text of [
    "Dana Reyes, Managing Member of Mesa Copper LLC, Austin TX.",
    "Dana Reyes, Former Managing Member of Mesa Copper LLC, Midland TX.",
    "Dana Reyes, manager of Mesa Copper Mining, Midland TX.",
    "Dana Reyes, staff. Taylor Garcia, Managing Member of Mesa Copper LLC, Midland TX.",
    "Dana Reyes Jr, Managing Member of Mesa Copper LLC, Midland TX.",
    "Dana Reyes, Managing Member of Mesa Copper LLC… Midland, TX",
    "Dana Reyes, Mesa Copper LLC, Midland TX.",
    "Dana Reyes, Registered Agent of Mesa Copper LLC, Midland TX.",
  ])
    expect(match({ ...page, text }), text).toBeUndefined();
  const mid = { ...input, person: { ...person, name: "Reyes, Dana M." } };
  expect(
    resolveWorkIdentity(mid, portfolio, [{ ...page, text: page.text.replace("Dana", "Dana Q.") }]),
  ).toBeUndefined();
  expect(resolveWorkIdentity(mid, portfolio, [page])?.person).toEqual(mid.person.name);
});

test("a linked operating business can supply a domain, a sign or unrelated employer by itself cannot", () => {
  const alternate = {
    person: person.name,
    domain: "northpeak.com",
    company: "North Peak",
  };
  for (const source of [{ peers: ["North Peak"] }, { aliases: ["North Peak"] }])
    expect(resolveWorkIdentity(input, { ...portfolio, ...source }, [other])).toEqual(alternate);
  expect(resolveWorkIdentity({ ...input, person: { ...person, via: "North Peak" } }, portfolio, [other])).toEqual(
    alternate,
  );
  expect(resolveWorkIdentity(input, { ...portfolio, alias: "North Peak" }, [other])).toBeUndefined();
  const employer = (text: string) => resolveWorkIdentity(input, portfolio, [{ ...other, text }], ["North Peak"]);
  expect(employer(other.text)).toBeUndefined();
  expect(employer("Dana Reyes, President at North Peak and Managing Member of Mesa Copper LLC, Midland TX.")).toEqual(
    alternate,
  );
  expect(
    employer("Dana Reyes, President at North Peak and Sam Doe, Managing Member of Mesa Copper LLC, Midland TX."),
  ).toBeUndefined();
  expect(
    employer("Dana Reyes, President at North Peak and Managing Member of Mesa Copper West, Midland, TX."),
  ).toBeUndefined();
  expect(resolveWorkIdentity(input, { ...portfolio, aliases: ["North Peak"] }, [page, other])).toBeUndefined();
});

test("requires independent company proof for one matching LinkedIn person profile", () => {
  expect(match(profile)).toBeUndefined();
  expect(match(profile, page)).toEqual({
    ...expected,
    profileUrl: profile.url,
  });
  expect(
    match(page, {
      ...profile,
      url: "https://linkedin.com/in/dana-reyes/?trk=abc",
    }),
  ).toEqual({ ...expected, profileUrl: profile.url });
  expect(
    match(page, profile, {
      ...profile,
      url: "https://www.linkedin.com/in/dana-reyes-123",
    }),
  ).toEqual(expected);
  for (const url of [
    "https://www.linkedin.com/company/mesa-copper",
    "https://www.linkedin.com/in/dana-garcia",
    "https://www.linkedin.com.evil.org/in/dana-reyes",
    "https://example.com@linkedin.com/in/dana-reyes",
    "https://www.linkedin.com/in/dana-reyes/../other",
    "http://www.linkedin.com/in/dana-reyes",
  ])
    expect(match(page, { ...profile, url }), url).toEqual(expected);
  for (const title of [
    "Dana Reyes - Former President at Mesa Copper",
    "Dana Reyes - President at North Peak",
    "Jane Doe - President at Mesa Copper",
    "Dana Reyes | LinkedIn",
  ])
    expect(match(page, { ...profile, title }), title).toEqual(expected);
  expect(match(page, { ...profile, text: "Dallas, TX" })).toEqual(expected);
});
