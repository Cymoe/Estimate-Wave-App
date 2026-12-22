import { expect, test } from "vitest";
import { leadOceanContacts, matchLeadOcean } from "./lib/leadOceanMatch";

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
  expect(match(masked)).toBeUndefined();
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
