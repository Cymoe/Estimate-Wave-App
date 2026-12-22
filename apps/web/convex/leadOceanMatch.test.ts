import { expect, test } from "vitest";
import { assessLeadOcean, assessLeadOceanReveal, leadOceanContacts, matchLeadOcean } from "./lib/leadOceanMatch";

const company = "Mesa Copper LLC";
const person = {
  name: "Reyes, Dana M.",
  address: "14 Pine Road, Big Spring, TX, 79720",
  title: "Manager",
  source: "tx-comptroller",
};
const input = { name: company, company, person, mailing: { city: "Houston", state: "TX" } };
const portfolio = { city: "Midland", county: "Midland", peers: ["Trinity Oaks LLC"], streets: [], domains: [] };
const id = "10000000000000000001";
const address = { city: "Midland", state: "Texas", country_code: "US" };
const job = { company_name: "Mesa Copper", job_title: "Owner" };
const profile = { profile_full_name: "Dana Reyes", profile_address: address };
const contact = {
  has_phone: true,
  has_email: true,
  contact_current_experiences: [job],
};
const row = { profile_data: profile, contact_data: contact, meta: { source_ids: { person_id: id } } };
const email = { email: "Dana@MesaCopper.com", type: "work", status: "verified" };
const phone = { phone: "+1 432 555 0109", type: "mobile" };
const enriched = { ...row, contact_data: { ...contact, contact_emails: [email], contact_phones: [phone] } };
const match = (...rows: unknown[]) => matchLeadOcean(input, portfolio, rows);
const contacts = (person: unknown) => leadOceanContacts(input, portfolio, id, person);
const none = { phones: [], emails: [] };

test("requires name, current affiliation and city/state on a single record without a domain", () => {
  expect(match(row, row)).toBe(id);
  const phoneOnly = { ...row, contact_data: { ...contact, has_email: false } };
  expect(matchLeadOcean(input, portfolio, [phoneOnly], false, { phone: false, email: true })).toBeUndefined();
  expect(matchLeadOcean(input, portfolio, [phoneOnly], false, { phone: true, email: false })).toBe(id);
  expect(
    match({
      ...row,
      profile_data: { profile_full_name: "Dana Marie Reyes", profile_address: { city: "Big Spring", state: "TX" } },
      contact_data: {
        ...contact,
        contact_current_experiences: [{ company_name: "Trinity Oaks" }],
      },
    }),
  ).toBe(id);
  expect(contacts(enriched)).toEqual({
    emails: [{ email: "dana@mesacopper.com", source: "LeadOcean" }],
    phones: [{ number: "4325550109", type: "mobile", source: "LeadOcean" }],
  });
  expect(
    matchLeadOcean({ ...input, person: { ...person, title: "Registered Agent" } }, portfolio, [row]),
  ).toBeUndefined();
});

test("rejects contradictory or missing identity, agents, former roles, invalid IDs and ambiguous matches", () => {
  const jobs = (overrides: Record<string, unknown>) => ({
    ...row,
    contact_data: { ...contact, contact_current_experiences: [{ ...job, ...overrides }] },
  });
  expect(
    match(null, [], {}, { profile_data: profile }, { contact_data: contact }, row, {
      ...row,
      meta: { source_ids: { person_id: "3" } },
    }),
  ).toBeUndefined();
  for (const bad of [
    { meta: { source_ids: { person_id: 123 } } },
    { meta: { source_ids: { person_id: "abc" } } },
    { person_id: "99" },
    { profile_data: null },
    { contact_data: null },
    { isDnc: true },
    { contact_data: { ...contact, has_email: false, has_phone: false } },
    { contact_data: { ...contact, contact_still_at_company_status: false } },
    ...["Dana T. Reyes", "Dana Reyes, Jr.", "Dana Sosa", "D. Reyes"].map((profile_full_name) => ({
      profile_data: { ...profile, profile_full_name },
    })),
    ...[{ city: "Odessa" }, { state: "MI" }, { country_code: "CA" }, { state: null }].map((fields) => ({
      profile_data: { ...profile, profile_address: { ...address, ...fields } },
    })),
    jobs({ company_name: "Mesa Copper Two" }),
    jobs({ job_title: "Registered agent" }),
    jobs({ current: false }),
    jobs({ end_date: "2022-01-02" }),
  ]) {
    expect(match({ ...row, ...bad })).toBeUndefined();
    expect(contacts({ ...enriched, ...bad })).toEqual(none);
  }
  expect(contacts({ ...enriched, meta: { source_ids: { person_id: "3" } } })).toEqual(none);
  expect(contacts(null)).toEqual(none);
});

test("a masked plan needs one exact employer and location before reveal and a full identity after reveal", () => {
  const masked = {
    meta: { view: "thin" },
    person_id: id,
    profile_data: { profile_address: address },
    contact_data: { contact_current_experiences: [job] },
  };
  const thin = (...rows: unknown[]) => matchLeadOcean(input, portfolio, rows, true);
  expect(match({ ...masked, meta: {} })).toBeUndefined();
  expect(assessLeadOcean(input, portfolio, [masked])).toEqual({
    id,
    selectedIndexes: [0],
    decisions: [{ confidence: "confirmed", reason: "masked" }],
  });
  expect(match({ ...masked, profile_data: { profile_address: { ...address, country_code: null } } })).toBeUndefined();
  expect(
    match({ ...masked, contact_data: { contact_current_experiences: [{ company_name: "Wrong firm" }] } }),
  ).toBeUndefined();
  expect(contacts({ ...masked, contact_data: enriched.contact_data })).toEqual(none);
  expect(thin(masked)).toBe(id);
  expect(thin(masked, { ...masked, person_id: "22" })).toBeUndefined();
  expect(thin({ ...masked, profile_data: { ...masked.profile_data, profile_first_name: "Dana" } })).toBe(id);
  expect(thin({ ...masked, profile_data: { ...masked.profile_data, profile_first_name: "Robert" } })).toBeUndefined();
  expect(thin({ ...masked, profile_data: { profile_address: { ...address, country_code: null } } })).toBeUndefined();
  expect(thin({ ...masked, contact_data: {} })).toBeUndefined();
  expect(contacts({ ...enriched, profile_data: masked.profile_data })).toEqual(none);
  expect(contacts({ ...enriched, meta: masked.meta, person_id: id })).toEqual(none);
});

test("ignore risky, personal, generic and other-company mailboxes and flagged or non-direct phones", () => {
  const rejected = {
    contact_emails: [
      null,
      {},
      ...[
        { type: "personal" },
        { type: "work_other" },
        { email: "info@mesacopper.com" },
        { email: "dana@gmail.com" },
        { email: "rob@mesacopper.com" },
        { status: "derived" },
        { status: "invalid" },
        { opted_out: true },
      ].map((fields) => ({ ...email, ...fields })),
    ],
    contact_phones: [
      null,
      {},
      ...[
        { type: "fax" },
        { type: "switchboard" },
        { type: "unknown" },
        { type: "office" },
        { do_not_call: true },
        { dnc: "1" },
        { litigator: true },
        { status: "disconnected" },
        { phone: "8005550101" },
        { phone: "+44 20 0000 0000" },
        { phone: "4165550111" },
      ].map((fields) => ({ ...phone, ...fields })),
    ],
  };
  expect(contacts({ ...row, contact_data: { ...contact, ...rejected } })).toEqual(none);
  expect(
    contacts({
      ...row,
      contact_data: {
        ...contact,
        contact_emails: [...rejected.contact_emails, email, email],
        contact_phones: [...rejected.contact_phones, phone, phone],
      },
    }),
  ).toEqual(none);
  expect(
    contacts({ ...row, contact_data: { ...contact, contact_emails: [email, email], contact_phones: [phone, phone] } }),
  ).toEqual(contacts(enriched));
});

test("a complete name and exact personal filing street, unit, ZIP and city can stand in for an employer", () => {
  const location = { street: "14 Pine Rd.", city: "Big Spring", state: "TX", postal_code: "79720-1234" };
  const noEmployer = {
    ...enriched,
    profile_data: { profile_full_name: "Reyes, Dana M.", profile_address: location },
    contact_data: { ...enriched.contact_data, contact_current_experiences: [] },
  };
  expect(assessLeadOcean(input, portfolio, [noEmployer])).toEqual({
    id,
    selectedIndexes: [0],
    decisions: [{ confidence: "confirmed", reason: "address" }],
  });
  expect(contacts(noEmployer)).toEqual(contacts(enriched));
  expect(
    match({
      ...noEmployer,
      profile_data: { ...noEmployer.profile_data, profile_address: { ...location, state: null } },
    }),
  ).toBe(id);
  for (const fields of [
    { street: "14 Pine Rd, Ste 2" },
    { address_line_2: "Apt 2" },
    { street: "114 Pine Road" },
    { street: "" },
    { postal_code: "79721" },
    { postal_code: null },
    { city: "Midland" },
    { state: "MI" },
  ]) {
    const candidate = {
      ...noEmployer,
      profile_data: { ...noEmployer.profile_data, profile_address: { ...location, ...fields } },
    };
    expect(match(candidate)).toBeUndefined();
    expect(contacts(candidate)).toEqual(none);
  }
  for (const street of ["PO Box 1234", "14 PMB 42", "14 c/o Office Service", "14 Mailbox 333"]) {
    const owner = { ...input, person: { ...person, address: street + ", Big Spring, TX, 79720" } };
    const candidate = {
      ...noEmployer,
      profile_data: { ...noEmployer.profile_data, profile_address: { ...location, street } },
    };
    expect(matchLeadOcean(owner, portfolio, [candidate])).toBeUndefined();
  }
  const officeOnly = {
    ...noEmployer,
    profile_data: { ...noEmployer.profile_data, profile_address: { city: "Big Spring", state: "TX" } },
    contact_data: {
      ...noEmployer.contact_data,
      contact_current_experiences: [{ company_name: "Other Firm", office_address: location }],
    },
  };
  expect(contacts(officeOnly)).toEqual(none);
  expect(assessLeadOceanReveal(input, portfolio, id, officeOnly)).toEqual({
    confidence: "probable",
    reason: "weakAffiliation",
  });
});

test("exact linked trade names count without guessing similar firms or domains", () => {
  const company_name = "Trinity & Powell";
  const trade = { ...row, contact_data: { ...contact, contact_current_experiences: [{ ...job, company_name }] } };
  const alias = "Blue Springs Holdings LLC D/B/A Trinity and Powell";
  for (const candidate of [
    { ...input, company: alias },
    { ...input, name: alias.replace("D/B/A", "DBA") },
    { ...input, person: { ...person, via: alias.replace("D/B/A", "doing business as") } },
  ])
    expect(matchLeadOcean(candidate, portfolio, [trade])).toBe(id);
  for (const extra of [{ aliases: [alias] }, { alias }, { peers: [alias] }])
    expect(matchLeadOcean(input, { ...portfolio, ...extra }, [trade])).toBe(id);
  expect(
    matchLeadOcean(input, { ...portfolio, alias: alias + " Properties", domains: ["trinitypowell.com"] }, [trade]),
  ).toBeUndefined();
  expect(
    matchLeadOcean(input, { ...portfolio, alias: person.name }, [
      { ...row, contact_data: { ...contact, contact_current_experiences: [{ company_name: person.name }] } },
    ]),
  ).toBeUndefined();
});

test("handle initials, suffixes and omissions without accepting contradictory names or location", () => {
  const named = (name: string, fields: Record<string, unknown> = {}) => ({
    ...enriched,
    profile_data: { profile_full_name: name, profile_address: { ...address, ...fields } },
  });
  expect(match(named("REYES, Dana Marie", { state: null }))).toBe(id);
  const junior = { ...input, person: { ...person, name: "Reyes, Dana M., Jr." } };
  expect(matchLeadOcean(junior, portfolio, [named("Mr. Dana M Reyes Junior")])).toBe(id);
  expect(matchLeadOcean(junior, portfolio, [named("Reyes Jr., Dana M.")])).toBe(id);
  expect(matchLeadOcean(junior, portfolio, [named("Dana M Reyes Sr.")])).toBeUndefined();
  const probable = [
    named("D. Reyes"),
    named("Dana Reyes Jr."),
    named("Dana Reyes", { state: null }),
    named("Dana M Reyes", { city: null }),
    named("Dana M Reyes", { state: null, country_code: null }),
  ];
  const assessment = assessLeadOcean(input, portfolio, probable);
  expect(assessment.decisions.map((d) => d.reason)).toEqual([
    "weakName",
    "weakName",
    "weakLocation",
    "weakLocation",
    "weakLocation",
  ]);
  expect(assessment.decisions.every((d) => d.confidence === "probable")).toBe(true);
  expect(assessment.id).toBeUndefined();
  expect(assessment.selectedIndexes).toBeUndefined();
  for (const candidate of probable) expect(contacts(candidate)).toEqual(none);
  expect(
    assessLeadOcean(input, portfolio, [named("Dana Lee Reyes"), named("Dana M Reyes", { state: "MI" })]).decisions,
  ).toEqual([
    { confidence: "rejected", reason: "nameMismatch" },
    { confidence: "rejected", reason: "locationMismatch" },
  ]);
});

test("a prior unrelated role is allowed, but a departed or intermediary match never qualifies", () => {
  const headline = (profile_headline: string) => ({ ...enriched, profile_data: { ...profile, profile_headline } });
  expect(match(headline("Owner, Mesa Copper | Former CFO at Big Bend Group"))).toBe(id);
  expect(match(headline("Former teacher • Owner at Mesa Copper"))).toBe(id);
  expect(match(headline("Owner, former teacher"))).toBe(id);
  for (const title of [
    "Former president of Mesa Copper",
    "Former owner",
    "Registered Agent at Mesa Copper",
    "Attorney for Mesa Copper",
  ]) {
    expect(match(headline(title))).toBeUndefined();
    expect(contacts(headline(title))).toEqual(none);
  }
  expect(assessLeadOceanReveal(input, portfolio, id, headline("Former CFO at Mesa Copper"))).toEqual({
    confidence: "rejected",
    reason: "former",
  });
  expect(assessLeadOceanReveal(input, portfolio, id, headline("Registered agent"))).toEqual({
    confidence: "rejected",
    reason: "unsafe",
  });
});

test("count decisions without contacts, keep duplicates indexed, withhold all competing or suppressed IDs", () => {
  expect(assessLeadOcean(input, portfolio, [row, null, row])).toEqual({
    id,
    selectedIndexes: [0, 2],
    decisions: [
      { confidence: "confirmed", reason: "employer" },
      { confidence: "rejected", reason: "invalidId" },
      { confidence: "confirmed", reason: "employer" },
    ],
  });
  expect(assessLeadOcean(input, portfolio, [row, { ...row, is_dnc: true }])).toEqual({
    decisions: [
      { confidence: "rejected", reason: "suppressed" },
      { confidence: "rejected", reason: "suppressed" },
    ],
  });
  const other = {
    ...row,
    meta: { source_ids: { person_id: "23" } },
    contact_data: { ...contact, has_phone: false, has_email: false },
  };
  expect(assessLeadOcean(input, portfolio, [row, other])).toEqual({
    ambiguous: true,
    decisions: [
      { confidence: "probable", reason: "ambiguous" },
      { confidence: "probable", reason: "ambiguous" },
    ],
  });
  expect(assessLeadOcean(input, portfolio, [other])).toEqual({
    decisions: [{ confidence: "rejected", reason: "noFields" }],
  });
  expect(assessLeadOceanReveal(input, portfolio, id, other)).toEqual({ confidence: "rejected", reason: "invalidId" });
});
