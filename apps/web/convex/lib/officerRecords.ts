// Same-organization, read-only links for a named decision maker. A company
// family, a name or a shared office on its own is never a person match.
import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { listsState, onDoNotCall } from "../calls";
import { eligible } from "../freePass";
import { knownFor, knownOf } from "../outreach";
import { isSampleAddress } from "./emailOutreach";
import { validEmail, validPhone } from "./individualProviders";
import { businessDomain, mailbox, note, personLocation, type OfficerPlace } from "./investorDiscovery";
import { companyKey, mailKey } from "./outreach";
import { norm, street } from "./ownerSearch";
import { addressKey } from "./parcels";
import { isCompanyName, plainName, splitName, STATE_NAMES, type Email, type Phone } from "./skipTrace";

type Contact = Doc<"outreachContacts">;
type Result = {
  phones: Phone[];
  emails: Email[];
  stats: Record<string, number>;
  peers: string[];
  aliases: string[];
  officerPlaces: OfficerPlace[];
};
const display = (s?: string) =>
  (s ?? "")
    .trim()
    .replace(/^([^,]+),\s*(.+)$/, "$2 $1")
    .replace(/\s+/g, " ");
const intermediary = (title?: string) =>
  /^\s*agent\s*$|\b(?:registered agent|agent for service|attorney|counsel|former|retired|nominee|deceased)\b/i.test(
    title ?? "",
  );
const residential = (s?: string) =>
  !!s && /^\d+\s+\S/.test(s.trim()) && !/\b(?:p\.?\s*o\.?\s*box|box|pmb|c[ /]o|care of|mailbox)\b/i.test(s);

// Keep the entity suffix for taxpayer comparisons. "Oak LLC" and "Oak Inc"
// at one site do not establish that the operator is also the landlord.
const dba = /\b(?:d[./ ]*b[./ ]*a|doing business as)\b\.?/i;
const legalName = (s: string) => plainName(s.split(dba, 1)[0].replace(/&/g, " AND "));

const filing = (c: Contact) => /^(?:tx-comptroller|comptroller|cobalt|opensosdata)$/i.test(c.person?.source ?? "");

function namedWorkEmails(c: Contact, name: string) {
  return new Set(
    (c.emails ?? []).flatMap((e) => {
      const address = validEmail(e.email);
      return address &&
        e.verified &&
        e.nameMatch &&
        e.grade !== "F" &&
        !e.checked &&
        !isSampleAddress(address) &&
        mailbox(address, name) === "named" &&
        businessDomain(address.split("@")[1])
        ? [address]
        : [];
    }),
  );
}

export async function officerRecords(ctx: QueryCtx, c: Contact, county: string, withAliases = false): Promise<Result> {
  const result: Result = { phones: [], emails: [], stats: {}, peers: [], aliases: [], officerPlaces: [] };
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
  const place = (source: OfficerPlace["source"], city?: string, state?: string) => {
    const town = city?.trim(),
      code = state?.trim().toUpperCase();
    if (!town || !code || !STATE_NAMES[code] || !/^[\p{L} .'-]{2,55}$/u.test(town)) return;
    if (
      result.officerPlaces.length >= 8 ||
      result.officerPlaces.some((p) => p.state === code && norm(p.city) === norm(town) && p.source === source)
    )
      return;
    result.officerPlaces.push({ city: town, state: code, source });
  };
  const rollName = (s: string) => {
    const [surname, ...rest] = norm(s).split(" ");
    return [...rest, surname].join(" ") === norm(name);
  };
  // Two independent records: a filing and a current personal homestead.
  // addressKey discards units, so compare both full street lines as well.
  // A roll-derived officer must never independently corroborate itself.
  if (withAliases && filing(c) && location && residential(location.street)) {
    const key = addressKey(location.street);
    const homes = await ctx.db
      .query("parcels")
      .withIndex("by_county_and_address_key", (q) => q.eq("county", county).eq("addressKey", key))
      .take(17);
    const matches = homes.filter(
      (p) =>
        !p.retiredAt &&
        !p.returnedMail &&
        !p.companyOwned &&
        p.ownerOccupied &&
        p.homestead &&
        !p.owner2 &&
        rollName(p.owner) &&
        street(p.siteAddress) === location.street &&
        street(p.mailing.address ?? "") === location.street &&
        norm(p.mailing.city ?? "") === location.city &&
        norm(p.mailing.state ?? "") === location.state &&
        /^\d{5}(-\d{4})?$/.test(p.mailing.zip ?? "") &&
        (!location.zip || p.mailing.zip?.slice(0, 5) === location.zip),
    );
    if (homes.length <= 16 && matches.length === 1) {
      place("residence", matches[0].mailing.city, matches[0].mailing.state);
      note(stats, "linkedHomestead");
    }
  }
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
      if (withAliases && sameHome) {
        addAlias(r.person?.via);
        if (filing(r) && residential(r.mailing.address)) place("business", r.mailing.city, r.mailing.state);
      }
      note(stats, "linkedCompanies");
    } else {
      // Appraisal roll names are surname first. Require the officer's own
      // full address, never the registered office in its place.
      if (
        !location ||
        !homeMail ||
        mailKey(r.mailing) !== homeMail ||
        street(r.mailing.address ?? "") !== location.street ||
        norm(r.mailing.city ?? "") !== location.city ||
        norm(r.mailing.state ?? "") !== location.state ||
        !rollName(r.name)
      )
        continue;
      note(stats, "linkedOwners");
    }
    add("officer-records", r.phones, r.emails);
  }

  // Family gets us a bounded list of possibilities, never proof. Recover
  // alternate filings with a differently formatted street and another
  // business address. Do not inherit contact details through this path.
  if (withAliases && filing(c) && c.family && location?.zip && residential(location.street)) {
    const family = await ctx.db
      .query("outreachContacts")
      .withIndex("by_organization_and_family", (q) => q.eq("organizationId", organizationId).eq("family", c.family))
      .take(24);
    for (const r of family) {
      if (
        r._id === c._id ||
        !r.company ||
        r.kinds.includes("realtor") ||
        !eligible(r, c) ||
        knownFor(r, known) ||
        !filing(r) ||
        intermediary(r.person?.title) ||
        !exact(r.person?.name) ||
        peers.some((p) => p._id === r._id)
      )
        continue;
      const other = personLocation({ name: r.name, mailing: r.mailing, person: r.person }, name);
      if (
        !other ||
        other.street !== location.street ||
        other.zip !== location.zip ||
        other.city !== location.city ||
        other.state !== location.state
      )
        continue;
      addAlias(r.company);
      addAlias(r.person?.via);
      if (residential(r.mailing.address)) place("business", r.mailing.city, r.mailing.state);
      note(stats, "linkedFamily");
    }
  }

  // Only the LeadOcean path needs operator names. The sign at a property
  // can belong to a tenant. Use the Comptroller's outlet name only when its
  // taxpayer matches the legal owner on an active parcel of this company.
  // Share one query budget across the target and all corroborated peers.
  const checkedSites = new Set<string>(),
    taxpayers = new Set<string>();
  const acceptOutlet = (o: Doc<"outlets">, owner: string) => {
    if (o.county !== county || !o.taxpayer || legalName(o.taxpayer) !== owner) return false;
    if (dba.test(o.taxpayer)) addAlias(o.taxpayer);
    if (plainName(o.name) !== owner) addAlias(o.name);
    if (residential(o.mailing?.address)) place("business", o.mailing?.city, o.mailing?.state);
    return true;
  };
  function permitNames(permit: Doc<"permits">, owner: string, deedDate?: string) {
    if (
      (deedDate && permit.appliedAt.slice(0, 10) < deedDate.slice(0, 10)) ||
      /\b(?:void|voided|withdrawn|expired|cancell?ed|denied|rejected)\b/i.test(permit.status ?? "")
    )
      return;
    for (const entry of permit.contacts ?? []) {
      if (
        !/^owner(?: applicant)?$/i.test(entry.role.trim()) ||
        !exact(entry.person) ||
        legalName(entry.company) !== owner
      )
        continue;
      if (dba.test(entry.company)) addAlias(entry.company);
      // Public permit records are from Texas cities. A job site never
      // counts as a residence, even for an officer who applied in person.
      place("business", permit.city, "TX");
    }
  }
  async function operatingNames(company: string, parcels: Doc<"parcels">[], target = false) {
    const owner = legalName(company);
    if (!companyKey(owner) || !isCompanyName(owner)) return;
    for (const parcel of parcels) {
      if (parcel.retiredAt || !parcel.companyOwned || legalName(parcel.owner) !== owner) continue;
      if (dba.test(parcel.owner)) addAlias(parcel.owner);
      const key = parcel.addressKey;
      const site = owner + "|" + key;
      if (!key || checkedSites.size >= (target ? 12 : 20) || checkedSites.has(site)) continue;
      checkedSites.add(site);
      const outlets = await ctx.db
        .query("outlets")
        .withIndex("by_county_and_address_key", (q) => q.eq("county", county).eq("addressKey", key))
        .take(8);
      for (const o of outlets) {
        if (
          !acceptOutlet(o, owner) ||
          taxpayers.size >= 4 ||
          taxpayers.has(o.taxpayerNumber) ||
          !/^\d{11}$/.test(o.taxpayerNumber)
        )
          continue;
        // A brand may trade at a leased branch. Require both the Texas
        // taxpayer ID and legal name of the operator on the owned site.
        taxpayers.add(o.taxpayerNumber);
        const branches = await ctx.db
          .query("outlets")
          .withIndex("by_outlet", (q) => q.eq("taxpayerNumber", o.taxpayerNumber))
          .take(12);
        for (const branch of branches) acceptOutlet(branch, owner);
      }
      if (!target) continue; // Sister companies' permits are read below.
      const permits = await ctx.db
        .query("permits")
        .withIndex("by_county_and_address_key", (q) => q.eq("county", county).eq("addressKey", key))
        .take(12);
      for (const permit of permits) permitNames(permit, owner, parcel.deedDate);
    }
  }
  if (withAliases) {
    const parcels = await ctx.db
      .query("parcels")
      .withIndex("by_county_and_owner_key", (q) => q.eq("county", county).eq("ownerKey", c.key))
      .take(24);
    await operatingNames(c.company, parcels, true);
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
      const owner = legalName(peer.company!);
      const parcel =
        withAliases &&
        parcels.find((p) => p.addressKey === key && !p.retiredAt && p.companyOwned && legalName(p.owner) === owner);
      for (const permit of permits) {
        if (parcel) permitNames(permit, owner, parcel.deedDate);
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
  }

  // TREC does not supply phone numbers or email addresses. Use a unique
  // active license under a corroborated sponsoring firm to locate a saved
  // realtor contact in this organization. Never join by name alone.
  const today = new Date().toISOString().slice(0, 10);
  const licenses = new Set<string>();
  const work = withAliases ? namedWorkEmails(c, name) : new Set<string>();
  const sponsors: Array<{ license: string; sponsor: string }> = [];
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
      sponsors.length = 0;
      break;
    }
    for (const r of rows) {
      if (
        r.type === "brokerage" ||
        !r.first ||
        !r.last ||
        norm(r.first) !== norm(first) ||
        norm(r.last) !== norm(last) ||
        !r.brokerage ||
        r.brokerage.type !== "brokerage" ||
        !r.expiresAt ||
        !/^\d{4}-\d{2}-\d{2}$/.test(r.expiresAt) ||
        r.expiresAt < today ||
        (r.licensedAt && r.licensedAt > today) ||
        (r.brokerageSince && r.brokerageSince > today) ||
        !exact(r.name)
      )
        continue;
      const firm = companyKey(r.brokerage.name);
      if (firm && companies.has(firm)) licenses.add(r.licenseNumber);
      if (firm && work.size && r.licenseNumber && r.brokerage.licenseNumber)
        sponsors.push({ license: r.licenseNumber, sponsor: r.brokerage.name });
    }
  }

  // A different sponsoring firm can be the officer's day job. Require
  // a unique current license AND a shared, verified, name-matched work
  // mailbox on that exact saved license. Never reuse the firm's contacts.
  if (sponsors.length === 1 && !licenses.size) {
    const [{ license, sponsor }] = sponsors;
    const matches = await ctx.db
      .query("outreachContacts")
      .withIndex("by_organization_and_key", (q) =>
        q.eq("organizationId", organizationId).eq("key", "realtor:" + license),
      )
      .take(2);
    const r = matches[0];
    const shared = r && [...namedWorkEmails(r, name)].find((e) => work.has(e));
    if (
      matches.length === 1 &&
      r.kinds.includes("realtor") &&
      exact(r.name) &&
      eligible(r, c) &&
      !knownFor(r, known) &&
      (!r.company || legalName(r.company) === legalName(sponsor)) &&
      shared &&
      !(await ctx.db
        .query("emailOptOuts")
        .withIndex("by_organization_and_email", (q) => q.eq("organizationId", organizationId).eq("email", shared))
        .first())
    ) {
      addAlias(sponsor);
      note(stats, "linkedSponsor");
    }
  }
  result.aliases = [...aliases.values()];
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
