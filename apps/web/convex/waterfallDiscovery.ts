// Evidence for an explicit lookup in the original queue. Only the rejected
// pending address may be cleared here. The queue owns the contact and billing.
import { v, type Infer, type ObjectType, type PropertyValidators } from "convex/values";
import type { RegisteredMutation, RegisteredQuery } from "convex/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type ActionCtx, type QueryCtx } from "./_generated/server";
import { listsState, onDoNotCall } from "./calls";
import { isStaff } from "./lib/access";
import { allowedToRun, eligible, snapshot, suppressed } from "./freePass";
import { cellFor, cellsOf, freeIdentity, isCompany, knownFor, knownOf, savedFreeCandidate } from "./outreach";
import { outreachEmail, outreachPerson } from "./schema";
import { isSampleAddress } from "./lib/emailOutreach";
import { freeCompany } from "./lib/freeCompany";
import type { Check } from "./lib/freeEmail";
import { validEmail, validPhone } from "./lib/individualProviders";
import { businessDomain, type Page, type Portfolio } from "./lib/investorDiscovery";
import { officerRecords } from "./lib/officerRecords";
import { officerEvidence, officerPlan } from "./lib/officerSearch";
import { cityOf, companyKey, COUNTY_PLACES } from "./lib/outreach";
import { individual, ownerMatch, searchIdentity } from "./lib/ownerSearch";
import { plainName, tregToken, type Email, type Found, type Phone, type TraceInput } from "./lib/skipTrace";

const jobArgs = v.object({
  contactId: v.id("outreachContacts"),
  queueId: v.id("outreachQueue"),
  listId: v.optional(v.id("outreachLists")),
});
type Job = Infer<typeof jobArgs>;
const scopeArgs = {
  job: jobArgs,
  fields: v.array(v.union(v.literal("phone"), v.literal("email"), v.literal("person"))),
};
type Scope = ObjectType<typeof scopeArgs>;
const currentArgs = { ...scopeArgs, identity: v.string() };

// Only the field(s) stamped by this explicit request can be treated as
// available to the normal free-pass eligibility check. Never patch the row.
export async function currentDiscovery(ctx: QueryCtx, { job, fields, identity }: Scope & { identity?: string }) {
  const row = await ctx.db.get(job.queueId);
  if (
    !row?.unified ||
    !row.discovery ||
    row.state !== "active" ||
    Boolean(row.free) !== Boolean(row.staffRetryBy) ||
    row.skip?.length ||
    row.attempt ||
    row.screen ||
    row.contactId !== job.contactId ||
    row.listId !== job.listId ||
    !fields.length
  )
    return;
  const c = await ctx.db.get(row.contactId);
  if (!c || c.organizationId !== row.organizationId || (!isCompany(c) && !individual(c))) return;
  const cells = { ...cellsOf(c) };
  const requestedBy = cellFor(cells, fields[0]).requestedBy;
  // Retry authorizations live on the queue. Putting staff in a contact's
  // requestedBy field would bill the customer for an operator retry.
  const actor = row.staffRetryBy ?? requestedBy;
  if (!actor) return;
  if (row.staffRetryBy) {
    const staff = await ctx.db.get(row.staffRetryBy);
    if (requestedBy || !staff || !isStaff(staff) || !row.retryCells) return;
  }
  for (const field of fields) {
    const cell = cellFor(cells, field);
    if (
      !row.fields.includes(field) ||
      cell.status !== "running" ||
      cell.at !== row.at ||
      cell.requestedBy !== requestedBy
    )
      return;
  }
  // A phone already held for screening may share the same request stamp.
  for (const key of ["phone", "email", "person", "research"] as const) {
    const cell = cellFor(cells, key);
    if (cell.status === "running" && cell.at === row.at && cell.requestedBy === requestedBy)
      cells[key] = { ...cell, status: "locked" };
  }
  const contact = { ...c, enrichment: cells };
  if (!eligible(contact, row) || !(await allowedToRun(ctx, { organizationId: c.organizationId, requestedBy: actor }))) return;
  const listId = job.listId ?? c.listIds[0];
  const list = listId && (await ctx.db.get(listId));
  if (job.listId && (!list || !c.listIds.includes(job.listId) || list.archivedAt || list.removing || list.filling))
    return;
  if (list && list.organizationId !== row.organizationId) return;
  const county = list?.definition.county ?? (await ctx.db.get(c.organizationId))?.outreachCounty ?? "";
  const stamp = JSON.stringify([freeIdentity(c), c.person, county, c.kinds]);
  if (identity !== undefined && stamp !== identity) return;
  return { contact, county, identity: stamp, findingOfficer: row.fields.includes("person") };
}

// Explicit query signatures keep the generated API independent of the
// action's own inferred return type.
type Read<Args extends PropertyValidators, Result> = RegisteredQuery<"internal", ObjectType<Args>, Promise<Result>>;
type Context = {
  identity: string;
  county: string;
  name: string;
  company?: string;
  individual: boolean;
  kinds: string[];
  person?: TraceInput["person"];
  peers: string[];
  domains: string[];
  phones: Phone[];
  emails: Email[];
  pending?: Email;
  pendingId?: Id<"outreachFreeCandidates">;
};
type Site = { id: Id<"parcels">; address: string; key: string };
type Sites = { next: string | null; sites: Site[] };
type Permits = { next: string | null; entries: { phone?: string; email?: string }[] };
const contextArgs = { ...scopeArgs, person: v.optional(outreachPerson) };
export const context: Read<typeof contextArgs, Context | null> = internalQuery({
  args: contextArgs,
  handler: async (ctx, args) => {
    const live = await currentDiscovery(ctx, args);
    if (!live) return null;
    const { contact: c, county, identity } = live;
    if (knownFor(c, await knownOf(ctx, c.organizationId))) return null;
    const company = isCompany(c);
    const cached = args.fields.includes("email") ? await savedFreeCandidate(ctx, c) : null;
    // State filings found earlier in this same lookup are still in memory.
    if (c.person && args.person && snapshot(c) !== snapshot({ ...c, person: args.person })) return null;
    if (!c.person && args.person && !live.findingOfficer) return null;
    const person = c.person ?? args.person;
    const linked =
      company && person && args.fields.some((f) => f !== "person")
        ? await officerRecords(ctx, { ...c, person }, county)
        : undefined;
    const domains = (c.emails ?? []).flatMap((e) => {
      const domain = validEmail(e.email)?.split("@")[1];
      return domain && e.verified === true && e.nameMatch !== false && e.grade !== "F" && businessDomain(domain)
        ? [domain]
        : [];
    });
    return {
      identity,
      county,
      name: c.name,
      company: c.company,
      individual: !company,
      pending: cached?.pending,
      pendingId: cached?.pending ? cached._id : undefined,
      kinds: c.kinds,
      person,
      peers: linked?.peers ?? [],
      domains,
      phones: linked?.phones ?? [],
      emails: linked?.emails ?? [],
    };
  },
});

// A late verifier must never clear a replacement, a phone held for screening,
// or a hold belonging to a changed owner or a canceled job.
const rejectedArgs = { ...currentArgs, pendingId: v.id("outreachFreeCandidates"), pending: outreachEmail };
export const rejectPending: RegisteredMutation<"internal", ObjectType<typeof rejectedArgs>, Promise<null>> =
  internalMutation({
    args: rejectedArgs,
    handler: async (ctx, args) => {
      const live = await currentDiscovery(ctx, args);
      if (!live || !args.fields.includes("email")) return null;
      const cached = await savedFreeCandidate(ctx, live.contact);
      if (cached?._id !== args.pendingId || JSON.stringify(cached.pending) !== JSON.stringify(args.pending))
        return null;
      if (cached.phone) await ctx.db.patch(cached._id, { pending: undefined });
      else await ctx.db.delete(cached._id);
      return null;
    },
  });

// Before verification, accepting a number, and again before returning to the
// queue, check current suppression and organization records.
const allowedArgs = { ...currentArgs, number: v.optional(v.string()), address: v.optional(v.string()) };
export const allowed: Read<typeof allowedArgs, boolean> = internalQuery({
  args: allowedArgs,
  handler: async (ctx, args) => {
    const live = await currentDiscovery(ctx, args);
    if (!live) return false;
    const { number, address } = args;
    const c = live.contact;
    const known = await knownOf(ctx, c.organizationId);
    if (knownFor(c, known)) return false;
    if (
      number &&
      (known.has("p:" + number) ||
        c.phones?.some((p) => validPhone(p.number) === number) ||
        (await onDoNotCall(ctx, number, await listsState(ctx))))
    )
      return false;
    if (
      address &&
      (isSampleAddress(address) ||
        known.has("e:" + address) ||
        c.emails?.some((e) => validEmail(e.email) === address) ||
        (await suppressed(ctx, c.organizationId, address)))
    )
      return false;
    return true;
  },
});

// Follow the owner index, not the first property or a single page of
// holdings. One pagination stream per transaction, with no writes.
const sitesArgs = { ...currentArgs, cursor: v.union(v.string(), v.null()) };
export const sites: Read<typeof sitesArgs, Sites | null> = internalQuery({
  args: sitesArgs,
  handler: async (ctx, args) => {
    const live = await currentDiscovery(ctx, args);
    if (!live?.contact.company || !isCompany(live.contact) || !live.county) return null;
    const { contact, county } = live;
    const batch = await ctx.db
      .query("parcels")
      .withIndex("by_county_and_owner_key", (q) => q.eq("county", county).eq("ownerKey", contact.key))
      .paginate({ cursor: args.cursor, numItems: 60 });
    const owner = plainName(contact.company);
    return {
      next: batch.isDone ? null : batch.continueCursor,
      sites: batch.page.flatMap((p) =>
        !p.retiredAt && p.companyOwned && p.addressKey && p.siteAddress && plainName(p.owner) === owner
          ? [{ id: p._id, address: p.siteAddress, key: p.addressKey }]
          : [],
      ),
    };
  },
});

const permitsArgs = { ...currentArgs, parcel: v.id("parcels"), cursor: v.union(v.string(), v.null()) };
export const permits: Read<typeof permitsArgs, Permits | null> = internalQuery({
  args: permitsArgs,
  handler: async (ctx, args) => {
    const live = await currentDiscovery(ctx, args);
    if (!live?.contact.company || !isCompany(live.contact)) return null;
    const parcel = await ctx.db.get(args.parcel);
    const owner = plainName(live.contact.company);
    if (
      !parcel?.addressKey ||
      parcel.retiredAt ||
      !parcel.companyOwned ||
      parcel.county !== live.county ||
      parcel.ownerKey !== live.contact.key ||
      !companyKey(owner) ||
      plainName(parcel.owner) !== owner
    )
      return null;
    const batch = await ctx.db
      .query("permits")
      .withIndex("by_county_and_address_key", (q) => q.eq("county", parcel.county).eq("addressKey", parcel.addressKey))
      .paginate({ cursor: args.cursor, numItems: 100 });
    const entries = batch.page.flatMap((p) => {
      if (
        (parcel.deedDate && p.appliedAt.slice(0, 10) < parcel.deedDate.slice(0, 10)) ||
        /\b(?:void|voided|withdrawn|expired|cancell?ed|denied|rejected)\b/i.test(p.status ?? "")
      )
        return [];
      return (p.contacts ?? []).flatMap((a) =>
        /^owner(?: applicant)?$/i.test(a.role.trim()) && plainName(a.company) === owner
          ? [{ email: a.email, phone: a.phone }]
          : [],
      );
    });
    return { next: batch.isDone ? null : batch.continueCursor, entries };
  },
});

type Live = Scope & { identity: string };
async function permitContacts(ctx: ActionCtx, live: Live, portfolio: Portfolio) {
  const numbers = new Set<string>(),
    addresses = new Set<string>(),
    seen = new Set<string>();
  async function readSite(site: Site) {
    if (seen.has(site.key)) return true;
    seen.add(site.key);
    portfolio.streets.push(site.address);
    let next: string | null = null;
    do {
      const result: Permits | null = await ctx.runQuery(internal.waterfallDiscovery.permits, {
        ...live,
        parcel: site.id,
        cursor: next,
      });
      if (!result) return false;
      for (const entry of result.entries) {
        const number = entry.phone && validPhone(entry.phone);
        const email = entry.email && validEmail(entry.email);
        if (number) numbers.add(number);
        if (email) addresses.add(email);
      }
      next = result.next;
    } while (next);
    return true;
  }
  let cursor: string | null = null;
  do {
    const batch: Sites | null = await ctx.runQuery(internal.waterfallDiscovery.sites, {
      ...live,
      cursor,
    });
    if (!batch) return;
    for (let i = 0; i < batch.sites.length; i += 8) {
      if (!(await Promise.all(batch.sites.slice(i, i + 8).map(readSite))).every(Boolean)) return;
    }
    cursor = batch.next;
  } while (cursor);
  // Separate fields may agree independently. Never choose the first of
  // multiple contacts merely because a permit happened to be first.
  const source = "portfolio-permits";
  return {
    phones:
      numbers.size === 1 ? [{ number: [...numbers][0], source, line: "work" as const, type: "unknown" as const }] : [],
    emails: addresses.size === 1 ? [{ email: [...addresses][0], source }] : [],
  };
}

export async function discoverContacts(
  ctx: ActionCtx,
  job: Job,
  input: TraceInput,
  needs: { phone: boolean; email: boolean; person: boolean },
  search: (query: string) => Promise<Page[]>,
  verify: (address: string) => Promise<Check>,
  send: typeof fetch = fetch,
): Promise<Found> {
  const fields = (["phone", "email", "person"] as const).filter((key) => needs[key]);
  if (!fields.length || process.env.OUTREACH_FREE_DISCOVERY === "off") return {};
  const row = await ctx.runQuery(internal.waterfallDiscovery.context, { job, fields, person: input.person });
  if (!row || row.name !== input.name || row.company !== input.company) return {};
  const live = { job, fields, identity: row.identity };
  const allowed = (number?: string, address?: string) =>
    ctx.runQuery(internal.waterfallDiscovery.allowed, { ...live, number, address });
  const guardedSearch = async (query: string) => {
    if (!(await allowed())) return [];
    try {
      return (await search(query)).filter((page) => {
        try {
          const url = new URL(page.url);
          return url.protocol === "https:" && !url.username && !url.password && !url.port;
        } catch {
          return false;
        }
      });
    } catch {
      return [];
    }
  };
  let phone: Phone | undefined, email: Email | undefined;
  let paused = false;
  const seen = new Set<string>();
  async function check(address: string): Promise<Check> {
    if (paused) return { verdict: "pause" };
    if (seen.has(address) || !(await allowed(undefined, address))) return { verdict: "unsure" };
    seen.add(address);
    const result = await verify(address);
    if (result.verdict === "pause") paused = true;
    return result;
  }
  const wantPhone = () => needs.phone && !phone;
  const wantEmail = () => needs.email && !email && !paused;
  const missing = () => wantPhone() || wantEmail();
  async function keep(hit: { phones: Phone[]; emails: Email[] }) {
    const p = hit.phones[0],
      e = hit.emails[0];
    if (wantPhone() && p && !p.dnc && !p.litigator && p.grade !== "F" && (await allowed(p.number))) phone = p;
    if (wantEmail() && e) {
      const { verdict } = await check(e.email);
      if (verdict === "valid") email = { ...e, verified: true };
      // The parent still has to verify a pending candidate before publishing.
      else if (verdict === "pause") email = { email: e.email, source: e.source };
      return verdict;
    }
  }
  let person: Found["person"];
  const { pending, pendingId } = row;
  if (wantEmail() && pending && pendingId) {
    const address = validEmail(pending.email);
    const rejected = !address || pending.verified === false || pending.nameMatch === false || pending.grade === "F";
    const verdict = !rejected && !pending.checked
      ? await keep({ phones: [], emails: [{ email: address, source: pending.source }] })
      : undefined;
    // A paused or inconclusive check is not a rejection. Leave those holds
    // available until a verified replacement is saved.
    if (rejected || verdict === "invalid")
      await ctx.runMutation(internal.waterfallDiscovery.rejectPending, { ...live, pendingId, pending });
  }
  if (row.individual && missing()) {
    const who = searchIdentity({ name: row.name, kinds: row.kinds, mailing: input.mailing });
    if (who) {
      const found = ownerMatch(who, await guardedSearch(who.query));
      await keep({
        phones: found.phone ? [{ number: found.phone, type: "unknown", line: "personal", source: "exa" }] : [],
        emails: found.email ? [{ email: found.email, source: "exa" }] : [],
      });
    }
  } else if (!row.individual) {
    const portfolio: Portfolio = {
      county: row.county,
      city: COUNTY_PLACES[row.county] ? cityOf(row.county) : "",
      streets: [],
      peers: row.peers,
      domains: row.domains,
    };
    const who = { ...input, person: row.person };
    const plan = /\b(?:former|retired|nominee|deceased|assistant)\b/i.test(who.person?.title ?? "")
      ? undefined
      : officerPlan(who, portfolio);
    const report: Record<string, number> = {};
    if (plan && missing()) await keep(row);
    if (missing() && row.county && !input.seller) {
      const permits = await permitContacts(ctx, live, portfolio);
      if (!permits) return {};
      await keep(permits);
    }
    if (plan && missing()) {
      const pages: Page[] = [];
      for (const query of new Set(plan.queries)) pages.push(...(await guardedSearch(query)));
      await keep(officerEvidence(who, portfolio, pages, report));
    }
    if (missing() || (needs.person && !row.person)) {
      const result = await freeCompany(
        {
          // Do not let a single snippet reintroduce a conflicting officer hit.
          input:
            plan && !report.officerAmbiguousPhone && !report.officerAmbiguousEmail
              ? who
              : { ...who, person: undefined },
          portfolio,
          byField: true,
          token: tregToken(process.env),
          blocked: [],
          needPhone: wantPhone(),
          needEmail: wantEmail(),
          search: guardedSearch,
          acceptPhone: (number) => allowed(number),
          verify: check,
        },
        async (url, init) => {
          if (!(await allowed())) throw new Error("Lookup no longer active");
          return send(url, init);
        },
      );
      phone ??= result.phone;
      if (result.email?.verified) email ??= result.email;
      if (paused && result.pending) email ??= { email: result.pending.email, source: result.pending.source };
      if (needs.person && !row.person) person = result.person;
    }
  }
  if (phone && !(await allowed(phone.number))) phone = undefined;
  if (email && !(await allowed(undefined, email.email))) email = undefined;
  if (person && !(await allowed())) person = undefined;
  return {
    ...(phone ? { phones: [phone] } : {}),
    ...(email ? { emails: [email] } : {}),
    ...(person ? { person } : {}),
  };
}
