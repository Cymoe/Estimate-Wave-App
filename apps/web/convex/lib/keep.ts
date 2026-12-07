// Keeping a lead for our own company, and what a company's lead turned into.
//
// A lead from Intake reaches a company's Leads in one of two ways: it is confirmed and sold through the Lead Market
// (lib/sales.ts), or, when it is one of ours, it is kept: put straight into our own company's Leads with no listing,
// no auction and no charge. From there the app's own flow carries it (visit booked on the lead, estimate written,
// client accepts), and Ops → Ads → Live counts those real records for the ad the lead came from.
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { fail, nowIso } from "./access";
import { intakeLabel } from "./intake";
import { sameWorld } from "./sales";

/** The company the owner chose as our own (Ops → Intake → Lead assistant), when it is still there. */
export async function ownCompany(ctx: QueryCtx | MutationCtx): Promise<Doc<"organizations"> | null> {
  const row = (await ctx.db.query("leadAgentSettings").take(1))[0];
  const org = row?.ownOrganizationId ? await ctx.db.get(row.ownOrganizationId) : null;
  return org && org.isActive ? org : null;
}

/** Whose name a lead put in a company's Leads by the app goes under: its owner, else anyone in it. */
async function someoneAt(ctx: QueryCtx | MutationCtx, organizationId: Id<"organizations">): Promise<Id<"users"> | undefined> {
  const members = await ctx.db
    .query("memberships")
    .withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
    .collect();
  return (members.find((m) => m.role === "owner") ?? members[0])?.userId;
}

/**
 * Puts an Intake lead into our own company's Leads and closes it in Intake as kept. Once: a lead already kept gives
 * back the same company lead. `by`: the staff member who kept it; left out when the lead assistant does it.
 */
export async function keepLead(ctx: MutationCtx, intakeLeadId: Id<"intakeLeads">, by?: Id<"users">): Promise<Id<"leads">> {
  const row = await ctx.db.get(intakeLeadId);
  if (row === null) fail("NOT_FOUND", "Lead not found");
  if (row.keptLeadId && (await ctx.db.get(row.keptLeadId))) return row.keptLeadId;
  if (row.confirmedLeadId) fail("INVALID", "This lead was already confirmed and listed for sale, so it can't be kept");
  const org = await ownCompany(ctx);
  if (!org) fail("INVALID", "Choose your own company in the Lead assistant panel first");
  if (!sameWorld(org, row)) fail("INVALID", row.isSample ? "This is a demo lead: it can't go into a real company" : "A real lead can't go into a demo company");
  const userId = by ?? (await someoneAt(ctx, org._id));
  if (!userId) fail("INVALID", `${org.name} has nobody in it yet. Add its owner under Ops → Companies first.`);
  const now = nowIso();
  const wants = [row.scope ? `Wants: ${row.scope}` : "", row.timeline ? `When: ${row.timeline}` : "", row.notes ?? ""].filter(Boolean).join("\n");
  const leadId = await ctx.db.insert("leads", {
    name: row.name ?? intakeLabel(row),
    phone: row.phone,
    email: row.email,
    address: row.address,
    city: row.city,
    county: row.county,
    jobType: row.jobType,
    language: row.language,
    notes: wants || undefined,
    source: row.source === "meta" ? "Meta ad" : "Intake",
    status: "new",
    intakeLeadId,
    organizationId: org._id,
    userId,
    createdAt: now,
    updatedAt: now,
  });
  await ctx.db.patch(intakeLeadId, { status: "closed", disposition: "kept", keptLeadId: leadId, updatedAt: now });
  return leadId;
}

/** The company lead an Intake lead became: the one kept for us, or the one it was sold as. */
export async function companyLeadOf(ctx: QueryCtx | MutationCtx, row: Doc<"intakeLeads">): Promise<Doc<"leads"> | null> {
  if (row.keptLeadId) return await ctx.db.get(row.keptLeadId);
  const listed = row.confirmedLeadId ? await ctx.db.get(row.confirmedLeadId) : null;
  return listed?.orgLeadId ? await ctx.db.get(listed.orgLeadId) : null;
}

/**
 * What a company's lead turned into, read from the real records: whether an estimate visit was booked (a time on
 * the lead, an estimate attached, or the lead moved on to scheduled, quoted or won), and whether the job was won and
 * for how much (an accepted estimate's total; for a lead marked won without one, what it was expected to be worth).
 */
export async function outcomeOf(ctx: QueryCtx | MutationCtx, lead: Doc<"leads"> | null): Promise<{ estimate: boolean; won: boolean; cents: number; estimateStatus?: string; estimateCents?: number }> {
  if (!lead) return { estimate: false, won: false, cents: 0 };
  const estimate = lead.estimateId ? await ctx.db.get(lead.estimateId) : null;
  const accepted = estimate?.status === "accepted";
  const won = lead.status === "won" || accepted;
  const cents = won ? Math.round(((accepted ? estimate!.totalAmount : undefined) ?? lead.estimatedValue ?? estimate?.totalAmount ?? 0) * 100) : 0;
  const booked = Boolean(lead.appointmentAt) || Boolean(lead.estimateId) || ["scheduled", "quoted", "won"].includes(lead.status);
  return { estimate: booked, won, cents, estimateStatus: estimate?.status, estimateCents: estimate ? Math.round((estimate.totalAmount ?? 0) * 100) : undefined };
}

/** What a company's bought leads turned into: won leads and accepted estimates, in cents. */
export async function returnOn(ctx: QueryCtx | MutationCtx, leads: Array<Doc<"leads"> | null>) {
  let wonCents = 0;
  let wonCount = 0;
  for (const lead of leads) {
    const o = await outcomeOf(ctx, lead);
    if (!o.won) continue;
    wonCount++;
    wonCents += o.cents;
  }
  return { wonCents, wonCount };
}
