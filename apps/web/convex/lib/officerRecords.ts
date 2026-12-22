// Same-organization, read-only links for a named decision maker. A company
// family, a name or a shared office on its own is never a person match.
import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { listsState, onDoNotCall } from "../calls";
import { eligible } from "../freePass";
import { knownFor, knownOf } from "../outreach";
import { isSampleAddress } from "./emailOutreach";
import { validEmail, validPhone } from "./individualProviders";
import { mailbox, note, personLocation } from "./investorDiscovery";
import { companyKey, mailKey } from "./outreach";
import { norm, street } from "./ownerSearch";
import { isCompanyName, plainName, splitName, type Email, type Phone } from "./skipTrace";

type Contact = Doc<"outreachContacts">;
type Result = { phones: Phone[]; emails: Email[]; stats: Record<string, number>; peers: string[]; aliases: string[] };
const display = (s?: string) =>
  (s ?? "")
    .trim()
    .replace(/^([^,]+),\s*(.+)$/, "$2 $1")
    .replace(/\s+/g, " ");
const intermediary = (title?: string) =>
  /^\s*agent\s*$|\b(?:registered agent|agent for service|attorney|counsel)\b/i.test(title ?? "");
const residential = (s?: string) => !!s && /^\d+\s+\S/.test(s.trim()) && !/\bP\.?\s*O\.?\s*BOX\b/i.test(s);

// Keep the entity suffix for taxpayer comparisons. "Oak LLC" and "Oak Inc"
// at one site do not establish that the operator is also the landlord.
const dba = /\b(?:d[./ ]*b[./ ]*a|doing business as)\b\.?/i;
const legalName = (s: string) => plainName(s.split(dba, 1)[0].replace(/&/g, " AND "));

export async function officerRecords(ctx: QueryCtx, c: Contact, county: string, withAliases = false): Promise<Result> {
  const result: Result = { phones: [], emails: [], stats: {}, peers: [], aliases: [] };
  const { stats } = result;
  const name = display(c.person?.name);
  const { first, last } = splitName(name, "person");
  if (
    !c.company ||
    !eligible(c, c) ||
    intermediary(c.person?.title) ||
    !first ||
    !last ||
    first.length < 2 ||
    last.length < 2 ||
    isCompanyName(name) ||
    !/^[\p{L}.'’-]+(?: [\p{L}.'’-]+){1,4}$/u.test(name) ||
    /\b(?:unknown|redacted|trustee|deceased|estate|heirs?|et al|and|agent|nominee)\b/i.test(name)
  )
    return result;
  const { organizationId } = c;
  const known = await knownOf(ctx, organizationId);
  if (knownFor(c, known)) return result;
  const location = personLocation({ name: c.name, mailing: c.mailing, person: c.person }, name);
  const home = c.person?.address?.trim().toUpperCase();
  const companyMail = residential(c.mailing.address) && c.mailing.zip && mailKey(c.mailing);
  const related = new Map<string, Contact>();
  const collect = (rows: Contact[]) => {
    for (const r of rows) {
      if (r._id !== c._id && eligible(r, c) && !knownFor(r, known)) related.set(r._id, r);
    }
  };
  if (home && location)
    collect(
      await ctx.db
        .query("outreachContacts")
        .withIndex("by_organization_and_home", (q) => q.eq("organizationId", organizationId).eq("home", home))
        .take(32),
    );
  const homeMail = location?.zip && mailKey({ address: location.street, zip: location.zip });
  for (const mail of new Set([companyMail, homeMail])) {
    if (mail)
      collect(
        await ctx.db
          .query("outreachContacts")
          .withIndex("by_organization_and_mail", (q) => q.eq("organizationId", organizationId).eq("mail", mail))
          .take(32),
      );
  }

  const phones = new Map<string, Phone>();
  const emails = new Map<string, Email>();
  const skipPhone = new Set(c.phones?.map((p) => validPhone(p.number)));
  const skipEmail = new Set(c.emails?.map((e) => validEmail(e.email)));
  const exact = (s?: string) => norm(display(s)) === norm(name);
  // A peer's main office number and role inbox belong to that entity.
  // Strip every prior verdict: the current run must verify and hold afresh.
  function add(source: string, numbers: Phone[] = [], addresses: Email[] = []) {
    for (const p of numbers) {
      const number = validPhone(p.number);
      if (!number) continue;
      if (p.dnc || p.litigator || p.grade === "F" || p.verified === false) skipPhone.add(number);
      else if (
        p.line !== "work" &&
        (p.name ? exact(p.name) : p.line === "personal") &&
        !/^8(?:00|33|44|55|66|77|88)/.test(number)
      )
        phones.set(number, { number, type: p.type, line: "personal", source });
    }
    for (const e of addresses) {
      const email = validEmail(e.email);
      if (!email) continue;
      if (e.grade === "F" || e.verified === false || e.nameMatch === false || e.checked) skipEmail.add(email);
      else if (!isSampleAddress(email) && mailbox(email, name) === "named") emails.set(email, { email, source });
    }
  }
  const peers: Contact[] = [];
  const companies = new Set([companyKey(c.company)]);
  const aliases = new Map<string, string>();
  const addAlias = (value: string | undefined) => {
    const text = value?.trim();
    if (!text || text.length > 150 || aliases.size >= 16 || /[@:\r\n]|\d{7}/.test(text)) return;
    const key = plainName(text);
    if (key.length >= 4 && key !== plainName(name) && !/^(?:NONE|UNKNOWN|REDACTED|NOT APPLICABLE)$/.test(key))
      aliases.set(key, text);
  };
  for (const r of related.values()) {
    if (r.kinds.includes("realtor")) continue;
    if (r.company) {
      if (intermediary(r.person?.title) || !exact(r.person?.name)) continue;
      const sameHome = !!location && r.person?.address?.trim().toUpperCase() === home;
      const sameOffice =
        companyMail &&
        mailKey(r.mailing) === companyMail &&
        street(r.mailing.address ?? "") === street(c.mailing.address ?? "") &&
        r.mailing.city &&
        norm(r.mailing.city) === norm(c.mailing.city ?? "") &&
        r.mailing.state &&
        norm(r.mailing.state) === norm(c.mailing.state ?? "");
      if (!sameHome && (!sameOffice || (home && r.person?.address))) continue;
      peers.push(r);
      companies.add(companyKey(r.company));
      result.peers.push(r.company);
      if (withAliases && sameHome) addAlias(r.person?.via);
      note(stats, "linkedCompanies");
    } else {
      // Appraisal roll names are surname first. Require the officer's own
      // full address, never the registered office in its place.
      const [surname, ...rest] = norm(r.name).split(" ");
      if (
        !location ||
        !homeMail ||
        mailKey(r.mailing) !== homeMail ||
        street(r.mailing.address ?? "") !== location.street ||
        norm(r.mailing.city ?? "") !== location.city ||
        norm(r.mailing.state ?? "") !== location.state ||
        [...rest, surname].join(" ") !== norm(name)
      )
        continue;
      note(stats, "linkedOwners");
    }
    add("officer-records", r.phones, r.emails);
  }

  // Only the LeadOcean path needs operator names. The sign at a property
  // can belong to a tenant. Use the Comptroller's outlet name only when its
  // taxpayer matches the legal owner on an active parcel of this company.
  // Share one query budget across the target and all corroborated peers.
  const checkedSites = new Set<string>();
  async function operatingNames(company: string, parcels: Doc<"parcels">[]) {
    const owner = legalName(company);
    if (!companyKey(owner) || !isCompanyName(owner)) return;
    for (const parcel of parcels) {
      if (parcel.retiredAt || !parcel.companyOwned || legalName(parcel.owner) !== owner) continue;
      if (dba.test(parcel.owner)) addAlias(parcel.owner);
      const key = parcel.addressKey;
      const site = owner + "|" + key;
      if (!key || checkedSites.size >= 8 || checkedSites.has(site)) continue;
      checkedSites.add(site);
      const outlets = await ctx.db
        .query("outlets")
        .withIndex("by_county_and_address_key", (q) => q.eq("county", county).eq("addressKey", key))
        .take(8);
      for (const o of outlets) {
        if (!o.taxpayer || legalName(o.taxpayer) !== owner) continue;
        if (dba.test(o.taxpayer)) addAlias(o.taxpayer);
        if (plainName(o.name) !== owner) addAlias(o.name);
      }
    }
  }
  if (withAliases) {
    const parcels = await ctx.db
      .query("parcels")
      .withIndex("by_county_and_owner_key", (q) => q.eq("county", county).eq("ownerKey", c.key))
      .take(12);
    await operatingNames(c.company, parcels);
  }

  // The target company's own portfolio has a separate paginated pass.
  // Bound extra reads for sister companies and require the officer's name,
  // the exact entity and an explicit owner role on the same permit entry.
  for (const peer of peers.slice(0, 6)) {
    const company = companyKey(peer.company!);
    if (!company) continue;
    const parcels = await ctx.db
      .query("parcels")
      .withIndex("by_county_and_owner_key", (q) => q.eq("county", county).eq("ownerKey", peer.key))
      .take(12);
    if (withAliases) await operatingNames(peer.company!, parcels);
    const keys = new Set(
      parcels.filter((p) => !p.retiredAt && p.addressKey && companyKey(p.owner) === company).map((p) => p.addressKey),
    );
    note(stats, "linkedParcels", keys.size);
    for (const key of keys) {
      const permits = await ctx.db
        .query("permits")
        .withIndex("by_county_and_address_key", (q) => q.eq("county", county).eq("addressKey", key))
        .take(12);
      for (const permit of permits)
        for (const entry of permit.contacts ?? []) {
          if (
            !/^owner(?: applicant)?$/i.test(entry.role.trim()) ||
            companyKey(entry.company) !== company ||
            !exact(entry.person)
          )
            continue;
          note(stats, "linkedPermits");
          // Public owner contacts may be office lines. Keep them private and
          // never label them as personal or as already screened.
          const number = entry.phone && validPhone(entry.phone);
          if (number && !phones.has(number) && !/^8(?:00|33|44|55|66|77|88)/.test(number))
            phones.set(number, { number, type: "unknown", line: "work", source: "officer-permit" });
          if (entry.email) add("officer-permit", [], [{ email: entry.email, source: "officer-permit" }]);
        }
    }
  }

  result.aliases = [...aliases.values()];

  // TREC does not supply phone numbers or email addresses. Use a unique
  // active license under a corroborated sponsoring firm to locate a saved
  // realtor contact in this organization. Never join by name alone.
  const today = new Date().toISOString().slice(0, 10);
  const licenses = new Set<string>();
  for (const surname of new Set([
    last,
    last.toUpperCase(),
    last.toLowerCase(),
    last[0].toUpperCase() + last.slice(1).toLowerCase(),
  ])) {
    const rows = await ctx.db
      .query("realtors")
      .withIndex("by_county_and_last", (q) => q.eq("county", county).eq("last", surname))
      .take(41);
    if (rows.length > 40) {
      licenses.clear();
      break;
    }
    for (const r of rows) {
      if (
        r.type === "brokerage" ||
        !r.first ||
        !r.last ||
        !r.brokerage ||
        r.brokerage.type !== "brokerage" ||
        !r.expiresAt ||
        r.expiresAt < today ||
        (r.licensedAt && r.licensedAt > today) ||
        (r.brokerageSince && r.brokerageSince > today) ||
        !exact(r.first + " " + r.last)
      )
        continue;
      const firm = companyKey(r.brokerage.name);
      if (firm && companies.has(firm)) licenses.add(r.licenseNumber);
    }
  }
  if (licenses.size === 1) {
    note(stats, "linkedLicense");
    const key = "realtor:" + [...licenses][0];
    const matches = await ctx.db
      .query("outreachContacts")
      .withIndex("by_organization_and_key", (q) => q.eq("organizationId", organizationId).eq("key", key))
      .take(2);
    const r = matches[0];
    if (matches.length === 1 && r.kinds.includes("realtor") && exact(r.name) && eligible(r, c) && !knownFor(r, known))
      add("officer-license", r.phones, r.emails);
  }

  for (const number of phones.keys()) if (skipPhone.has(number) || known.has("p:" + number)) phones.delete(number);
  for (const email of emails.keys()) if (skipEmail.has(email) || known.has("e:" + email)) emails.delete(email);
  // Conflicting matches stay out of the automated path.
  if (phones.size === 1) {
    const [phone] = phones.values();
    if (!(await onDoNotCall(ctx, phone.number, await listsState(ctx)))) result.phones.push(phone);
  }
  if (emails.size === 1) {
    const [email] = emails.values();
    if (
      !(await ctx.db
        .query("emailOptOuts")
        .withIndex("by_organization_and_email", (q) => q.eq("organizationId", organizationId).eq("email", email.email))
        .first())
    )
      result.emails.push(email);
  }
  note(stats, "linkedPhones", result.phones.length);
  note(stats, "linkedEmails", result.emails.length);
  return result;
}
