import { expect, test } from "vitest";
import {
  directOfficer,
  companyAlternatives,
  officerName,
  personAlternatives,
  personAttemptKey,
  personRequestKey,
  texasOfficers,
} from "./lib/personAlternatives";
import { comptrollerTexas, TX_TAXPAYER_LIST, type TraceInput } from "./lib/skipTrace";

const company = "Mesa Ridge LLC";
const person = {
  name: "Reyes, Dana M., Jr.",
  title: "Manager",
  source: "tx-comptroller",
  address: "22 Main St, Midland, TX 79706",
};
const alternate = { ...person, name: "Jordan Parks", address: "70 Bell Road, Midland, TX 79706" };
const mailing = { address: "PO Box 1200", city: "Midland", state: "TX", zip: "79706" };
const property = { ...mailing, address: "608 South Street" };
const input: TraceInput = {
  company,
  name: company,
  person,
  mailing,
  property,
  emails: ["dana@example.test"],
  workEmail: { first: "Dana", last: "Reyes", company, domain: "example.test" },
};

test("recognizes only unambiguous name order, rejects agents, initials and multiple people", () => {
  expect(officerName(person)).toMatchObject({
    first: "Dana",
    last: "Reyes",
    middle: ["M."],
    generation: "Jr",
    name: "Dana M. Reyes Jr",
  });
  expect(officerName({ ...person, name: "Dana M. Reyes, Jr." })?.name).toBe("Dana M. Reyes Jr");
  expect(officerName({ ...person, name: "O’Neill, Fran Marie" })?.name).toBe("Fran Marie O’Neill");
  for (const name of [
    "D. Reyes",
    "Bill and Pat Reyes",
    "Reyes Group LLC",
    "De La Cruz, Dana",
    "Reyes, Dana, John",
    "Unknown Owner",
  ]) {
    expect(officerName({ ...person, name })).toBeUndefined();
  }
  for (const title of ["Former Member", "Registered Agent", "Attorney", "Assistant Manager", "Organizer"]) {
    expect(officerName({ ...person, title })).toBeUndefined();
  }
  expect(directOfficer({ ...person, via: "Another LLC" })).toBe(false);
  expect(personAlternatives({ ...input, person: { ...person, via: "Another LLC" } })).toEqual([]);
  expect(personAlternatives({ ...input, person: { ...person, source: "roll" } })).toEqual([]);
  expect(personAlternatives(input, { blocked: true, officers: [alternate] })).toEqual([]);
});

test("direct Texas roster retains all distinct, qualified filings for the same legal entity", () => {
  const record = {
    name: "Chris Green",
    title: "MGR",
    street: "70 Bell Road",
    city: "Midland",
    state: "TX",
    zip: "79706-6121",
  };
  const roster = [
    record,
    { ...record, title: "Director" },
    { ...record, name: "Reyes, Dana", title: "Managing M" },
    { ...record, name: "Jack Jones", title: "Registered Agent" },
    { ...record, name: "Mesa LLC" },
  ];
  expect(texasOfficers(company, "Mesa Ridge, L.L.C.", roster)).toEqual([
    {
      name: "Dana Reyes",
      source: "tx-comptroller",
      address: "70 Bell Road, Midland, TX, 79706",
      title: "Managing Member",
    },
    { name: "Chris Green", source: "tx-comptroller", address: "70 Bell Road, Midland, TX, 79706", title: "Manager" },
  ]);
  for (const filed of [undefined, "Mesa Ridge Inc", "Mesa Ridge II LLC", "Mesa Ridge LLC Northwest"]) {
    expect(texasOfficers(company, filed, roster)).toEqual([]);
  }
});

test("tries a corroborated home before a filed street and keeps each alternate's own address", () => {
  const home = "50 Pine Dr, Midland TX 79706";
  const evidence = {
    officers: [
      alternate,
      { ...alternate, address: "70 Bell Rd, Midland TX" },
      { ...alternate, source: "roll", address: home },
      { ...alternate, via: "Sister", address: home },
      { ...person, name: "Dana M. Reyes Jr", address: "22 Main Street, Midland, TX" },
    ],
    residences: [
      { name: "Dana M. Reyes Jr", address: home },
      { name: "Jordan Reyes", address: home },
    ],
  };
  const options = personAlternatives(input, evidence);
  expect(
    options.map(({ input, alternate, addressSource }) => [
      input.person.name,
      input.person.address,
      alternate,
      addressSource,
    ]),
  ).toEqual([
    ["Dana M. Reyes Jr", home, false, "residence"],
    ["Dana M. Reyes Jr", person.address, false, "filing"],
    ["Jordan Parks", alternate.address, true, "filing"],
  ]);
  expect(options[0].input.workEmail).toBe(input.workEmail);
  expect(options[2].input.workEmail).toBeUndefined();
  expect(options[2].input.emails).toBeUndefined();
  expect(options[2].input.company).toBe(company);
  expect(person.name).toBe("Reyes, Dana M., Jr.");
  expect(input.emails).toEqual(["dana@example.test"]);
});

test("never assigns a rental, uncorroborated business address or box as a personal residence", () => {
  for (const address of [undefined, "PO Box 123, Midland, TX 79706", "Midland, TX", "1 Main St PMB 58, Midland, TX"]) {
    expect(personAlternatives({ ...input, person: { ...person, address } })).toEqual([]);
  }
  expect(personAlternatives({ ...input, person: undefined }, { officers: [alternate] })).toHaveLength(1);
  expect(personAlternatives({ ...input, company: undefined }, { officers: [alternate] })).toEqual([]);
});

test("conflicting generations or middle names cannot share one vendor payload", () => {
  for (const name of ["Dana M Reyes Sr", "Dana K Reyes Jr"]) {
    expect(personAlternatives(input, { officers: [{ ...person, name }] })).toEqual([]);
  }
  expect(personAlternatives(input, { officers: [{ ...person, name: "Dana Maria Reyes Jr" }] })).toHaveLength(1);
  expect(
    personAlternatives(input, {
      officers: [
        { ...person, name: "Dana Maria Reyes Jr" },
        { ...person, name: "Dana Mary Reyes Jr" },
      ],
    }),
  ).toEqual([]);
  expect(
    personAlternatives(input, {
      officers: [{ ...person, name: "Dana M. Reyes Jr", address: "22 Main Street, Unit 2, Midland, TX" }],
    }),
  ).toHaveLength(2);
});

test("legacy keys mirror the actual original first and last words, not a corrected rerun", async () => {
  const at = { ...mailing, address: "22 Main Street" };
  const corrected = personAlternatives(input)[0].input;
  const old = await personAttemptKey("tracerfy", input);
  expect(old).toBe(await personRequestKey("tracerfy", "Reyes", "M.", at));
  expect(old).not.toBe(await personAttemptKey("tracerfy", corrected));
  expect(await personAttemptKey("tracerfy", corrected)).toBe(await personRequestKey("tracerfy", "DANA", "Reyes", at));
  expect(await personAttemptKey("enformion", corrected)).not.toBe(await personAttemptKey("tracerfy", corrected));
  expect(old).toMatch(/^[A-Za-z0-9_-]{43}$/);
});

test("historical keys cover Tracerfy property, Enformion box or locality and seller street fallbacks", async () => {
  const noHome = { ...input, person: { ...person, name: "Dana Reyes", address: undefined } };
  expect(await personAttemptKey("tracerfy", noHome)).toBe(
    await personRequestKey("tracerfy", "Dana", "Reyes", property),
  );
  expect(await personAttemptKey("enformion", noHome)).toBe(
    await personRequestKey("enformion", "Dana", "Reyes", { ...mailing, address: "P.O. BOX 1200" }),
  );
  const town = { ...noHome, property: undefined, mailing: { city: "Dallas" } };
  expect(await personAttemptKey("enformion", town)).toBe(
    await personRequestKey("enformion", "Dana", "Reyes", { city: "Dallas", state: "TX" }),
  );
  expect(await personAttemptKey("tracerfy", town)).toBeUndefined();
  const seller = { name: "Reyes Dana", mailing: { ...mailing, address: "24 Main St" }, seller: true, property };
  expect(await personAttemptKey("tracerfy", seller)).toBe(
    await personRequestKey("tracerfy", "Dana", "Reyes", seller.mailing),
  );
});

test("optional provider keys match only the identity and channels the adapter sends", async () => {
  const named: TraceInput = { ...input, person: alternate, requestedFields: ["phone", "email"] };
  const moved: TraceInput = { ...named, person: { ...alternate, address: "35 Second St, Midland TX 79706" } };
  const town = { ...named, person: { ...alternate, address: "70 Bell Road, Odessa TX 79765" } };
  const companyOnly = await personAttemptKey("millionphones", named);
  expect(companyOnly).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(await personAttemptKey("millionphones", { ...moved, requestedFields: ["email", "phone", "phone"] })).toBe(
    companyOnly,
  );
  expect(await personAttemptKey("millionphones", { ...named, requestedFields: ["phone"] })).not.toBe(companyOnly);
  expect(await personAttemptKey("millionphones", { ...named, company: "Other Company LLC" })).not.toBe(companyOnly);
  expect(await personAttemptKey("millionphones", { ...named, requestedFields: [] })).toBeUndefined();
  for (const source of ["usaskips", "skipreach", "fastappend", "usaskips-search"]) {
    const key = await personAttemptKey(source, named);
    expect(key, source).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await personAttemptKey(source, { ...named, requestedFields: ["email"] })).toBe(key);
    expect(await personAttemptKey(source, town)).not.toBe(key);
    expect(await personAttemptKey(source, input)).toBeUndefined();
    if (source === "usaskips-search") expect(await personAttemptKey(source, moved)).toBe(key);
    else expect(await personAttemptKey(source, moved)).not.toBe(key);
  }
  expect(await personAttemptKey("skipreach", named)).not.toBe(await personAttemptKey("usaskips", named));
  expect(await personAttemptKey("unknown", named)).toBeUndefined();
});

test("the current Texas lookup exposes other officers from the same reply without a new provider request", async () => {
  const calls: string[] = [];
  const fixture: typeof fetch = async (url) => {
    calls.push(String(url));
    if (String(url).startsWith(TX_TAXPAYER_LIST))
      return Response.json([{ taxpayer_name: company, taxpayer_number: "123456" }]);
    if (String(url).endsWith("/franchise-tax/123456"))
      return Response.json({
        data: {
          officerInfo: [
            {
              AGNT_NM: "REYES, DANA",
              AGNT_TITL_TX: "MANAGING M",
              AD_STR_POB_TX: "22 Main St",
              CITY_NM: "Midland",
              ST_CD: "TX",
              AD_ZP: "79706",
            },
            {
              AGNT_NM: "JORDAN PARKS",
              AGNT_TITL_TX: "DIRECTOR",
              AD_STR_POB_TX: "70 Bell Rd",
              CITY_NM: "Midland",
              ST_CD: "TX",
              AD_ZP: "79706",
            },
            {
              AGNT_NM: "RYAN GREEN",
              AGNT_TITL_TX: "REGISTERED AGENT",
              AD_STR_POB_TX: "25 Pine St",
              CITY_NM: "Midland",
              ST_CD: "TX",
              AD_ZP: "79706",
            },
          ],
        },
      });
    throw new Error("Unexpected synthetic request");
  };
  const result = await comptrollerTexas("synthetic", fixture).trace({ name: company, company, mailing });
  expect(calls).toHaveLength(2);
  expect(result.officers?.map((item) => item.name)).toEqual(["DANA REYES", "JORDAN PARKS"]);
  expect(
    personAlternatives({ ...input, person: result.person }, result).map((option) =>
      option.input.person.name.toUpperCase(),
    ),
  ).toEqual(["DANA REYES", "JORDAN PARKS"]);
});

test("company-only sources can search a verified officer without a street, once for any number of addresses", () => {
  const named = { ...input, person: { ...person, name: "Reyes, Dana", address: undefined } };
  const officers = [
    alternate,
    { ...alternate, address: undefined },
    { ...alternate, source: "roll", name: "Other Person" },
  ];
  const options = companyAlternatives(named, { officers });
  expect(options.map((candidate) => candidate.person.name)).toEqual(["Dana Reyes", "Jordan Parks"]);
  expect(options[0].person.address).toBeUndefined();
  const city = { ...named.person, address: "Midland, TX" };
  const withCity = companyAlternatives(named, { officers: [city] });
  expect(withCity[0].person.address).toBe("Midland, TX");
  expect(officerName(withCity[0].person)?.place?.city).toBe("Midland");
  expect(companyAlternatives(named, { officers: [city, { ...city, address: person.address }] })).toHaveLength(1);
  expect(companyAlternatives(named, { officers: [city, { ...city, address: person.address }] })[0].person.address).toBe(
    person.address,
  );
  expect(options[1].emails).toBeUndefined();
  expect(companyAlternatives(named, { officers: [{ ...person, name: "Dana Reyes Sr" }] })).toEqual([]);
  expect(companyAlternatives(named, { blocked: true, officers })).toEqual([]);
});
