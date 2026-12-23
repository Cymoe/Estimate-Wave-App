// Read only the target's organization and existing county roll. No enrichment
// jobs, provider calls or changes to other lists are needed to collect evidence.
import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { eligible } from "../freePass";
import { cellsOf, isCompany, knownFor, knownOf } from "../outreach";
import { familyKey, mailKey } from "./outreach";
import { norm, street } from "./ownerSearch";
import { addressKey } from "./parcels";
import { directOfficer, officerName, sameEntity, type PersonEvidence } from "./personAlternatives";
import { streetAddress, type Person, type TraceInput } from "./skipTrace";

type Contact = Doc<"outreachContacts">;
type Place = NonNullable<ReturnType<typeof streetAddress>>;

function line(m: TraceInput["mailing"]) {
  return [m.address, m.city, m.state, m.zip].filter(Boolean).join(", ");
}

function homestead(rows: Doc<"parcels">[], at: Place, officer: Person) {
  const who = officerName(officer);
  if (!who) return;
  // CAD uses surname first. Require all recorded middle names and suffixes
  // exactly; no initials expansion, no partner/joint-owner extrapolation.
  const owner = norm([who.last, who.first, ...who.middle, who.generation].filter(Boolean).join(" "));
  if (rows.length > 16) return;
  // addressKey discards units. Match complete lines, including any unit,
  // on both the appraisal site and the independently recorded mailing.
  const matches = rows.filter(
    (p) =>
      !p.retiredAt &&
      !p.returnedMail &&
      p.ownerOccupied &&
      p.homestead &&
      !p.companyOwned &&
      !p.owner2 &&
      norm(p.owner) === owner &&
      street(p.siteAddress) === street(at.address) &&
      street(p.mailing.address ?? "") === street(at.address) &&
      norm(p.mailing.city ?? "") === norm(at.city) &&
      norm(p.mailing.state ?? "") === norm(at.state) &&
      /^\d{5}(-\d{4})?$/.test(p.mailing.zip ?? "") &&
      (!at.zip || p.mailing.zip?.slice(0, 5) === at.zip),
  );
  if (matches.length === 1) return { name: who.name, address: line(matches[0].mailing) };
}

export async function personRecords(
  ctx: QueryCtx,
  c: Contact,
  county: string,
  roster: readonly Person[] = [],
): Promise<PersonEvidence> {
  // The current job marks its own fields as running. Apply the ordinary
  // restrictions to the target without treating its own lock as a rejection.
  if (
    !isCompany(c) ||
    !eligible({ ...c, enrichment: undefined, unlock: undefined }, c) ||
    Object.values(cellsOf(c)).some((x) => x?.simulated)
  )
    return { blocked: true };
  const { organizationId } = c;
  const known = await knownOf(ctx, organizationId);
  if (knownFor(c, known)) return { blocked: true };
  const matches = new Map<string, Contact>([[c._id, c]]);
  const collect = (rows: Contact[]) => {
    for (const peer of rows) {
      if (isCompany(peer) && sameEntity(c.company, peer.company) && eligible(peer, c) && !knownFor(peer, known))
        matches.set(peer._id, peer);
    }
  };
  const family = c.family ?? familyKey(c.name);
  const mail = c.mail ?? mailKey(c.mailing);
  const home = c.home ?? c.person?.address?.trim().toUpperCase();
  if (family)
    collect(
      await ctx.db
        .query("outreachContacts")
        .withIndex("by_organization_and_family", (q) => q.eq("organizationId", organizationId).eq("family", family))
        .take(64),
    );
  if (mail)
    collect(
      await ctx.db
        .query("outreachContacts")
        .withIndex("by_organization_and_mail", (q) => q.eq("organizationId", organizationId).eq("mail", mail))
        .take(32),
    );
  if (home)
    collect(
      await ctx.db
        .query("outreachContacts")
        .withIndex("by_organization_and_home", (q) => q.eq("organizationId", organizationId).eq("home", home))
        .take(32),
    );

  const officers = new Map<string, Person>();
  const places = new Map<string, Map<string, Place>>();
  const add = (person: Person | undefined, mailing?: TraceInput["mailing"]) => {
    if (!directOfficer(person)) return;
    const name = norm(officerName(person)!.name);
    officers.set(JSON.stringify([name, street(person.address ?? "")]), person);
    const at = places.get(name) ?? new Map<string, Place>();
    places.set(name, at);
    for (const address of [person.address, mailing && line(mailing)]) {
      const place = streetAddress(address);
      if (place) at.set(street(address ?? ""), place);
    }
  };
  for (const row of matches.values()) add(row.person, row.mailing);
  for (const person of roster) add(person, c.mailing);

  const residences: NonNullable<PersonEvidence["residences"]> = [];
  // Bound roll reads even for large company boards; all direct filings are
  // still available. Reject multiple possible current homes for one person.
  const parcels = new Map<string, Doc<"parcels">[]>();
  for (const person of officers.values()) {
    const name = norm(officerName(person)!.name);
    const addresses = places.get(name);
    if (!addresses) continue;
    places.delete(name);
    const keys = new Set(
      [...addresses.values()].map((a) => addressKey(a.address)).filter((key) => key && !parcels.has(key)),
    );
    if (parcels.size + keys.size > 24) continue;
    for (const key of keys) {
      parcels.set(
        key,
        await ctx.db
          .query("parcels")
          .withIndex("by_county_and_address_key", (q) => q.eq("county", county).eq("addressKey", key))
          .take(17),
      );
    }
    const homes = new Map<string, (typeof residences)[number]>();
    for (const address of addresses.values()) {
      const residence = homestead(parcels.get(addressKey(address.address)) ?? [], address, person);
      if (residence) homes.set(street(residence.address), residence);
    }
    if (homes.size === 1) residences.push(...homes.values());
  }
  return { officers: [...officers.values()], residences };
}
