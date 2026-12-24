// Only an explicit, active lookup on the configured investor list can use
// LeadOcean. The parent waterfall still owns verification and phone screening.
import { v, type ObjectType } from "convex/values";
import type { RegisteredMutation, RegisteredQuery } from "convex/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type ActionCtx, type QueryCtx } from "./_generated/server";
import { listsState, onDoNotCall } from "./calls";
import {
  evidenceFor,
  gaps,
  listActive,
  officerContext,
  persistOceanEvidence,
  reserveOceanCredits,
  snapshot,
  suppressed,
} from "./freePass";
import { isSampleAddress } from "./lib/emailOutreach";
import { mutationDef, queryDef } from "./lib/actor";
import { validEmail, validPhone } from "./lib/individualProviders";
import { oceanGroup, oceanKey, oceanSlot, oceanUnavailable } from "./lib/leadOcean";
import { officerPlan } from "./lib/officerSearch";
import type { Email, Phone, TraceInput } from "./lib/skipTrace";
import { isCompany, knownFor, knownOf, savedFreeCandidate } from "./outreach";
import { outreachPerson } from "./schema";
import { currentDiscovery } from "./waterfallDiscovery";

type Job = {
  contactId: Id<"outreachContacts">;
  queueId: Id<"outreachQueue">;
  listId: Id<"outreachLists">;
};
type Needs = { phone: boolean; email: boolean };
const jobArgs = {
  contactId: v.id("outreachContacts"),
  queueId: v.id("outreachQueue"),
  listId: v.id("outreachLists"),
  needs: v.object({ phone: v.boolean(), email: v.boolean() }),
};
const checkedArgs = { ...jobArgs, original: v.string() };

// Check again before each request, including free count-only searches. A
// user can stop a lookup, change an officer or opt out while a call runs.
async function active(ctx: QueryCtx, args: Job & { needs: Needs; original?: string }) {
  const { listId, queueId, contactId, needs, original } = args;
  const q = await ctx.db.get(queueId);
  if (!oceanKey(listId) || !q || !!q.oceanClaimed !== (original !== undefined)) return;
  const live = await currentDiscovery(ctx, {
    job: { listId, queueId, contactId },
    fields: q.fields.filter((field) => field !== "research"),
    identity: original,
  });
  if (!live?.contact.company || !isCompany(live.contact)) return;
  const { contact, county, identity } = live;
  const { organizationId } = contact;
  const member = await ctx.db
    .query("outreachMembers")
    .withIndex("by_list_contact", (idx) => idx.eq("listId", listId).eq("contactId", contactId))
    .unique();
  if (member?.organizationId !== organizationId || !(await listActive(ctx, { organizationId, companyListId: listId })))
    return;
  const known = await knownOf(ctx, organizationId);
  if (knownFor(contact, known)) return;
  const cached = await savedFreeCandidate(ctx, contact);
  const open = gaps(contact, { companyListId: listId });
  const fields = {
    phone: needs.phone && q.fields.includes("phone") && open.phone && !cached?.phone,
    // The parent tests the saved address first and closes this field on a
    // verified hit. An unresolved hold still needs other free candidates.
    email: needs.email && q.fields.includes("email") && open.email,
  };
  if (!fields.phone && !fields.email) return;
  return {
    contact,
    fields,
    pendingAddress: cached?.pending && validEmail(cached.pending.email),
    known,
    county,
    original: identity,
    findingOfficer: q.fields.includes("person"),
  };
}

const claimDef = mutationDef({
  args: {
    ...jobArgs,
    company: v.string(),
    name: v.string(),
    person: outreachPerson,
  },
  handler: async (ctx, args) => {
    const authorized = await active(ctx, args);
    if (!authorized) return null;
    const { contact, fields, county, findingOfficer } = authorized;
    if (args.company !== contact.company || args.name !== contact.name) return null;
    // A person found earlier in this same job may not have landed yet.
    // Never substitute a caller's name for a different existing officer.
    if (!contact.person && !findingOfficer) return null;
    const current = { ...contact, person: args.person };
    if (contact.person && snapshot(contact) !== snapshot(current)) return null;
    const { input, portfolio, identity } = await officerContext(
      ctx,
      contact.person ? contact : current,
      county,
      true,
      true,
    );
    if (!officerPlan(input, portfolio)) return null;
    const evidence = await evidenceFor(ctx, contact, args.listId);
    await ctx.db.patch(args.queueId, { oceanClaimed: true });
    return {
      input,
      portfolio: { ...portfolio, alias: undefined },
      identity,
      original: authorized.original,
      needs: fields,
      evidence: evidence?.box,
    };
  },
});

const reserveDef = mutationDef({
  args: { ...checkedArgs, records: v.number() },
  handler: async (ctx, args) => {
    const row = await active(ctx, args);
    return !!row && reserveOceanCredits(ctx, row.contact.organizationId, args.listId, args.records);
  },
});

const saveDef = mutationDef({
  args: { ...checkedArgs, box: v.string() },
  handler: async (ctx, args) => {
    const row = await active(ctx, args);
    return !!row && persistOceanEvidence(ctx, row.contact, args.listId, args.box);
  },
});

// No raw profiles, candidate values or provider response bodies in reports.
const filterDef = queryDef({
  args: {
    ...checkedArgs,
    phones: v.array(v.string()),
    emails: v.array(v.string()),
  },
  handler: async (ctx, args) => {
    const row = await active(ctx, args);
    if (!row) return null;
    const { contact, fields, known } = row;
    const phones: string[] = [],
      emails: string[] = [];
    if (fields.phone && args.phones.length) {
      const lists = await listsState(ctx);
      for (const n of args.phones) {
        if (
          !known.has("p:" + n) &&
          !contact.phones?.some((p) => validPhone(p.number) === n) &&
          !(await onDoNotCall(ctx, n, lists))
        )
          phones.push(n);
      }
    }
    if (fields.email)
      for (const address of args.emails) {
        if (
          address !== row.pendingAddress &&
          !known.has("e:" + address) &&
          !isSampleAddress(address) &&
          !contact.emails?.some((e) => e.email.trim().toLowerCase() === address) &&
          !(await suppressed(ctx, contact.organizationId, address))
        )
          emails.push(address);
      }
    return { phones, emails };
  },
});

// Derive the public types of these internal functions from their validators
// and handlers. This keeps full Convex codegen from expanding the entire API
// recursively while it computes the type of each registration.
export const claim: RegisteredMutation<
  "internal",
  ObjectType<typeof claimDef.args>,
  ReturnType<typeof claimDef.handler>
> = internalMutation(claimDef);
export const reserve: RegisteredMutation<
  "internal",
  ObjectType<typeof reserveDef.args>,
  ReturnType<typeof reserveDef.handler>
> = internalMutation(reserveDef);
export const save: RegisteredMutation<
  "internal",
  ObjectType<typeof saveDef.args>,
  ReturnType<typeof saveDef.handler>
> = internalMutation(saveDef);
export const filter: RegisteredQuery<
  "internal",
  ObjectType<typeof filterDef.args>,
  ReturnType<typeof filterDef.handler>
> = internalQuery(filterDef);

export async function waterfallOcean(
  ctx: ActionCtx,
  job: Job,
  input: TraceInput,
  needs: Needs,
): Promise<{ phones?: Phone[]; emails?: Email[]; note?: string }> {
  const key = oceanKey(job.listId);
  if (!key || !input.company || !input.person || (!needs.phone && !needs.email)) return {};
  try {
    const { contactId, queueId, listId } = job;
    const { company, name, person } = input;
    const row = await ctx.runMutation(internal.waterfallOcean.claim, {
      contactId,
      queueId,
      listId,
      company,
      name,
      person,
      // The staged waterfall also tracks the person field. Only these
      // two fields are eligible for a LeadOcean request.
      needs: { phone: needs.phone, email: needs.email },
    });
    if (!row) return {};
    const args = {
      contactId,
      queueId,
      listId,
      needs: row.needs,
      original: row.original,
    };
    const stats: Record<string, number> = {};
    const result = await oceanGroup(key, oceanSlot(ctx))(
      row.input,
      row.portfolio,
      stats,
      (records) => ctx.runMutation(internal.waterfallOcean.reserve, { ...args, records }),
      row.needs,
      {
        scope: { listId, contactId, identity: row.identity },
        previous: row.evidence,
        save: (box) => ctx.runMutation(internal.waterfallOcean.save, { ...args, box }),
      },
    );
    if ("issue" in result) return { note: result.issue };
    if (!result.phones.length && !result.emails.length) {
      if (stats.oceanCached) return { note: "Checked saved evidence. No confirmed match." };
      if (stats.oceanCapped) return { note: "Incomplete search. No contact used." };
      return {
        note: stats.oceanSaved ? "Saved possible matches for review." : "No confirmed contact.",
      };
    }
    const allowed = await ctx.runQuery(internal.waterfallOcean.filter, {
      ...args,
      phones: result.phones.map((p) => p.number),
      emails: result.emails.map((e) => e.email),
    });
    if (!allowed) return {};
    return {
      phones: result.phones.filter((p) => allowed.phones.includes(p.number)),
      emails: result.emails.filter((e) => allowed.emails.includes(e.email)),
    };
  } catch {
    return { note: oceanUnavailable };
  }
}
