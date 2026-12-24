import { expect, test } from "vitest";
import {
  assessLeadOcean,
  assessLeadOceanReveal,
  isLeadOceanSuppressed,
  leadOceanContacts,
  matchLeadOcean,
} from "./lib/leadOceanMatch";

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
const strength = { score: 85, signals: ["partialName", "city", "state", "country", "employer"] };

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
    decisions: [
      {
        confidence: "confirmed",
        reason: "masked",
        score: 60,
        signals: ["maskedName", "city", "state", "country", "employer"],
      },
    ],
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
    decisions: [
      {
        confidence: "confirmed",
        reason: "address",
        score: 90,
        signals: ["fullName", "city", "state", "filingAddress"],
      },
    ],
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
    score: 55,
    signals: ["fullName", "city", "state"],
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
      { confidence: "confirmed", reason: "employer", ...strength },
      { confidence: "rejected", reason: "invalidId" },
      { confidence: "confirmed", reason: "employer", ...strength },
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
      { confidence: "probable", reason: "ambiguous", ...strength },
      { confidence: "probable", reason: "ambiguous", ...strength },
    ],
  });
  expect(assessLeadOcean(input, portfolio, [other])).toEqual({
    decisions: [{ confidence: "rejected", reason: "noFields" }],
  });
  expect(assessLeadOceanReveal(input, portfolio, id, other)).toEqual({ confidence: "rejected", reason: "invalidId" });
});

test("independent residence evidence can bridge missing middle name and state only with a current company and US city", () => {
  const residence = { city: "Big Spring", state: "TX", source: "residence" as const };
  const business = { ...residence, source: "business" as const };
  const candidate = {
    ...enriched,
    profile_data: { ...profile, profile_address: { city: "Big Spring", country_code: "US" } },
  };
  const home = { ...portfolio, officerPlaces: [residence, residence] };
  const assess = (places: (typeof residence | typeof business)[]) =>
    assessLeadOcean(input, { ...portfolio, officerPlaces: places }, [candidate]);
  for (const places of [[], [business], [residence, { ...business, state: "KY" }]]) {
    expect(assess(places)).toEqual({
      decisions: [
        {
          confidence: "probable",
          reason: "weakLocation",
          score: 75,
          signals: ["partialName", "city", "country", "employer"],
        },
      ],
    });
  }
  expect(assess(home.officerPlaces)).toEqual({
    id,
    selectedIndexes: [0],
    decisions: [
      {
        confidence: "confirmed",
        reason: "employer",
        score: 80,
        signals: ["partialName", "city", "country", "employer", "officerPlace"],
      },
    ],
  });
  expect(leadOceanContacts(input, home, id, candidate)).toEqual(contacts(enriched));
  for (const profile_address of [
    { city: "Big Spring" },
    { city: "Big Spring", state: "CA" },
    { city: "Big Spring", country_code: "CA" },
    { country_code: "US" },
  ])
    expect(leadOceanContacts(input, home, id, { ...candidate, profile_data: { ...profile, profile_address } })).toEqual(
      none,
    );
  const unlinked = {
    ...candidate,
    contact_data: { ...candidate.contact_data, contact_current_experiences: [{ company_name: "Other Business" }] },
  };
  expect(matchLeadOcean(input, home, [unlinked])).toBeUndefined();
  expect(leadOceanContacts(input, home, id, unlinked)).toEqual(none);
});

test("linked firm plus a corroborated office supports a second city without crossing states or double counting companies", () => {
  const business = { city: "Tulsa", state: "OK", source: "business" as const };
  const linked = {
    ...portfolio,
    aliases: ["Red Hills Realty", "Red Hills Realty"],
    officerPlaces: [business, business],
  };
  const candidate = {
    ...row,
    profile_data: {
      ...profile,
      profile_full_name: "Dana Marie Reyes",
      profile_address: { city: "Tulsa", state: "Oklahoma", country_code: "US" },
    },
    contact_data: {
      ...contact,
      contact_current_experiences: [{ company_name: "Red Hills Realty LLC" }, { company_name: "Trinity Oaks LLC" }],
    },
  };
  expect(match(candidate)).toBeUndefined();
  expect(assessLeadOcean(input, linked, [candidate])).toEqual({
    id,
    selectedIndexes: [0],
    decisions: [
      {
        confidence: "confirmed",
        reason: "employer",
        score: 100,
        signals: ["fullName", "city", "state", "country", "linkedEmployer", "officerPlace"],
      },
    ],
  });
  const mismatched = {
    ...candidate,
    profile_data: { ...candidate.profile_data, profile_address: { city: "Tulsa", state: "TX" } },
  };
  expect(assessLeadOcean(input, linked, [mismatched])).toEqual({
    decisions: [{ confidence: "rejected", reason: "locationMismatch" }],
  });
  const multi = {
    ...candidate,
    contact_data: {
      ...contact,
      contact_current_experiences: [...candidate.contact_data.contact_current_experiences, job],
    },
  };
  expect(assessLeadOcean(input, linked, [multi]).decisions[0].signals).toEqual([
    "fullName",
    "city",
    "state",
    "country",
    "employer",
    "officerPlace",
  ]);
  for (const overrides of [{ current: false }, { job_title: "Registered agent" }, { end_date: "2021-03-01" }])
    expect(
      matchLeadOcean(input, linked, [
        {
          ...candidate,
          contact_data: {
            ...contact,
            contact_current_experiences: [{ company_name: "Red Hills Realty", ...overrides }],
          },
        },
      ]),
    ).toBeUndefined();
});

test("a rich filing match cannot outrank another eligible profile or overrule suppression, name conflicts or missing contact fields", () => {
  const strong = {
    ...enriched,
    meta: { source_ids: { person_id: "12" } },
    profile_data: {
      profile_full_name: "Dana M Reyes",
      profile_address: { street: "14 Pine Road", city: "Big Spring", state: "TX", zip: "79720", country: "US" },
    },
  };
  const assessment = assessLeadOcean(input, portfolio, [row, strong]);
  expect(assessment.id).toBeUndefined();
  expect(assessment.decisions.map((d) => [d.score, d.reason])).toEqual([
    [85, "ambiguous"],
    [100, "ambiguous"],
  ]);
  expect(assessment.decisions[1].signals).toEqual([
    "fullName",
    "city",
    "state",
    "country",
    "employer",
    "filingAddress",
  ]);
  for (const suppressed of [
    { ...strong, is_dnc: true },
    { ...strong, profile_data: { ...strong.profile_data, opted_out: true } },
    { ...strong, contact_data: { ...strong.contact_data, status: "suppressed" } },
  ]) {
    expect(isLeadOceanSuppressed(suppressed)).toBe(true);
    expect(match(strong, suppressed)).toBeUndefined();
    expect(leadOceanContacts(input, portfolio, "12", suppressed)).toEqual(none);
  }
  expect(isLeadOceanSuppressed(strong)).toBe(false);
  expect(
    match({ ...strong, profile_data: { ...strong.profile_data, profile_full_name: "Dana Lee Reyes" } }),
  ).toBeUndefined();
  expect(
    match({ ...strong, contact_data: { ...strong.contact_data, has_email: false, has_phone: false } }),
  ).toBeUndefined();
});

test("explain compatible names and geography without promoting people solely on place or sharing profile values", () => {
  const candidate = {
    ...enriched,
    profile_data: { ...profile, profile_full_name: "Dana M Reyes" },
    contact_data: { ...enriched.contact_data, contact_current_experiences: [{ company_name: "Unrelated employer" }] },
  };
  const context = { ...portfolio, officerPlaces: [{ city: "Midland", state: "TX", source: "business" as const }] };
  const result = assessLeadOcean(input, context, [candidate]);
  expect(result).toEqual({
    decisions: [
      {
        confidence: "probable",
        reason: "weakAffiliation",
        score: 65,
        signals: ["fullName", "city", "state", "country", "officerPlace"],
      },
    ],
  });
  expect(JSON.stringify(result)).not.toMatch(/Dana|Reyes|Midland|Unrelated|432555|MesaCopper|100000/);
  expect(leadOceanContacts(input, context, id, candidate)).toEqual(none);
});

test("a suppressed duplicate prevents storing a probable profile in either order", () => {
  const probable = { ...row, contact_data: {} };
  const blocked = { ...row, contact_data: { ...contact, do_not_contact: true } };
  expect(assessLeadOcean(input, portfolio, [probable]).decisions[0].confidence).toBe("probable");
  for (const rows of [
    [probable, blocked],
    [blocked, probable],
  ]) {
    expect(assessLeadOcean(input, portfolio, rows)).toEqual({
      decisions: [
        { confidence: "rejected", reason: "suppressed" },
        { confidence: "rejected", reason: "suppressed" },
      ],
    });
  }
});

test("every unmasked path requires 80 points and a hard link for both search and reveal", () => {
  const context = { ...portfolio, officerPlaces: [{ city: "Big Spring", state: "TX", source: "residence" as const }] };
  const cases = [];
  for (const profile_full_name of ["Dana Marie Reyes", "Dana Reyes", "D. Reyes", "Dana Lee Reyes"]) {
    for (const company_name of ["Mesa Copper", "Trinity Oaks", "Other company"]) {
      for (const city of ["Big Spring", "Midland", undefined]) {
        for (const state of ["TX", undefined]) {
          for (const country of ["US", undefined]) {
            for (const street of ["14 Pine Road", undefined]) {
              const candidate = {
                ...row,
                profile_data: { profile_full_name, profile_address: { street, city, state, country, zip: "79720" } },
                contact_data: { contact_current_experiences: [{ company_name }] },
              };
              const decision = assessLeadOcean(input, context, [candidate]).decisions[0];
              expect(assessLeadOceanReveal(input, context, id, candidate)).toEqual(decision);
              if (decision.confidence !== "confirmed") continue;
              expect(decision.signals).toEqual(
                expect.arrayContaining([expect.stringMatching(/^(?:employer|linkedEmployer|filingAddress)$/)]),
              );
              cases.push(decision.score);
            }
          }
        }
      }
    }
  }
  expect(Math.min(...cases.map((x) => x ?? 0))).toBe(80);
  expect(Math.max(...cases.map((x) => x ?? 0))).toBe(100);
});
