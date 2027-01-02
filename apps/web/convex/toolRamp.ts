// Raises what each Smartlead mailbox may send, a step a week, and lowers it when too many emails bounce
// (lib/toolRamp.ts has the numbers). Smartlead is told first and the step is kept only once it agrees, so what the page
// says is what the mailbox does.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { action, internalAction, internalMutation, internalQuery, mutation, query, type QueryCtx } from "./_generated/server";
import { fail, isStaff, nowIso, requireMember } from "./lib/access";
import { sendingTool } from "./lib/smartlead";
import { FIRST_SENDING, judgedFrom, nextMove, nextUp, RAMP, toolLimit, warmupAt, type Health } from "./lib/toolRamp";
import { requirePro } from "./outreach";

type Org = Id<"organizations">;
const mailboxesOf = (ctx: QueryCtx, organizationId: Org) => ctx.db.query("toolMailboxes").withIndex("by_organization", (q) => q.eq("organizationId", organizationId)).collect();

/** Where the company's mailboxes are. Null when it has none there, or for somebody who isn't staff. */
export const status = query({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }) => {
    const { user } = await requireMember(ctx, organizationId);
    if (!isStaff(user)) return null;
    const rows = await mailboxesOf(ctx, organizationId);
    if (!rows.length) return null;
    const ups = rows.map(nextUp);
    const first = ups.flatMap((u) => (u ? [u.at] : [])).sort()[0];
    return {
      mailboxes: rows.map((r) => ({ email: r.email, perDay: RAMP[r.step], note: r.note || undefined, pending: r.limit !== toolLimit(r.step) })),
      perDay: rows.reduce((n, r) => n + RAMP[r.step], 0),
      held: rows.some((r) => r.held),
      // What a good week brings, and when.
      next: first ? { at: first, perDay: rows.reduce((n, r, i) => n + RAMP[ups[i]?.at.slice(0, 10) === first.slice(0, 10) ? ups[i]!.step : r.step], 0) } : null,
      top: rows.length * RAMP[RAMP.length - 1],
    };
  },
});

/** Stay where it is, or go on going up. Too many bounces still bring it down. */
export const hold = mutation({
  args: { organizationId: v.id("organizations"), held: v.boolean() },
  handler: async (ctx, { organizationId, held }) => {
    const { user } = await requirePro(ctx, organizationId);
    await requireMember(ctx, organizationId, "admin");
    if (!isStaff(user)) fail("FORBIDDEN", "Only Webb Leads staff can change this");
    for (const r of await mailboxesOf(ctx, organizationId)) await ctx.db.patch(r._id, { held: held || undefined });
    return null;
  },
});

export const campaignIds = internalQuery({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }): Promise<number[]> => (await ctx.db.query("sendCampaigns").withIndex("by_organization", (q) => q.eq("organizationId", organizationId)).collect()).map((c) => c.campaignId),
});

/** Stops this company's running campaigns now. They're started again in Smartlead. */
export const pause = action({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }): Promise<{ paused: number }> => {
    await ctx.runQuery(internal.sendingTool.gate, { organizationId });
    const mine = new Set<number>(await ctx.runQuery(internal.toolRamp.campaignIds, { organizationId }));
    const tool = sendingTool();
    const running = (await tool.campaigns()).filter((c) => mine.has(c.id) && (c.status === "ACTIVE" || c.status === "START")).map((c) => c.id);
    for (let i = 0; i < running.length; i += 100) {
      const missed = await tool.pauseCampaigns(running.slice(i, i + 100));
      if (missed) fail("INVALID", `${missed} ${missed === 1 ? "campaign is" : "campaigns are"} still sending. Pause ${missed === 1 ? "it" : "them"} in Smartlead.`);
    }
    return { paused: running.length };
  },
});

/** How the company's sends have gone since a moment: who was reached for, and how many bounced. */
async function healthSince(ctx: QueryCtx, organizationId: Org, since: string): Promise<Health> {
  const health = { reached: 0, bounced: 0 };
  for (const c of await ctx.db.query("sendCampaigns").withIndex("by_organization", (q) => q.eq("organizationId", organizationId)).collect())
    for (const l of await ctx.db.query("sendLeads").withIndex("by_campaign_and_email", (q) => q.eq("campaignId", c.campaignId)).collect()) {
      if (l.at < since || l.state === "queued") continue;
      health.reached++;
      if (l.state === "bounced") health.bounced++;
    }
  return health;
}

type Plan = { id: Id<"toolMailboxes">; mailboxId: number; step: number; note: string; moved: boolean; tell: boolean; join: number[] };
/** What each mailbox should be at today. `move` false only repeats what it is at, for a limit the tool hasn't agreed to. */
export const plan = internalQuery({
  args: { organizationId: v.id("organizations"), move: v.boolean(), now: v.number() },
  handler: async (ctx, { organizationId, move, now }): Promise<Plan[]> => {
    const out: Plan[] = [];
    const campaigns = await ctx.db.query("sendCampaigns").withIndex("by_organization", (q) => q.eq("organizationId", organizationId)).collect();
    for (const r of await mailboxesOf(ctx, organizationId)) {
      const next = move ? nextMove(r, await healthSince(ctx, organizationId, judgedFrom(r.stepAt, now)), now) : null;
      const step = next?.step ?? r.step;
      const note = next ? next.note : (r.note ?? "");
      const tell = toolLimit(step) !== r.limit;
      if (tell || note !== (r.note ?? "") || step !== r.step) out.push({ id: r._id, mailboxId: r.mailboxId, step, note, moved: step !== r.step, tell,
        // Warmed up: it joins the campaigns it was picked for.
        join: r.step < FIRST_SENDING && step >= FIRST_SENDING ? campaigns.filter((c) => c.mailboxIds?.includes(r.mailboxId)).map((c) => c.campaignId) : [] });
    }
    return out;
  },
});

export const agreed = internalMutation({
  args: { id: v.id("toolMailboxes"), step: v.number(), note: v.string(), moved: v.boolean() },
  handler: async (ctx, { id, step, note, moved }) => {
    if (await ctx.db.get(id)) await ctx.db.patch(id, { step, note, limit: toolLimit(step), ...(moved ? { stepAt: nowIso() } : {}) });
  },
});

/** Sets a company's mailboxes to what today allows. Returns how many Smartlead didn't agree to; those stay as they were. */
export const apply = internalAction({
  args: { organizationId: v.id("organizations"), move: v.optional(v.boolean()) },
  handler: async (ctx, { organizationId, move = false }): Promise<number> => {
    const todo: Plan[] = await ctx.runQuery(internal.toolRamp.plan, { organizationId, move, now: Date.now() });
    const tool = sendingTool();
    let failed = 0;
    for (const m of todo) {
      try {
        if (m.tell) {
          await tool.setDailyLimit(m.mailboxId, toolLimit(m.step));
          await tool.setWarmup(m.mailboxId, warmupAt(m.step));
        }
        for (const id of m.join) await tool.addEmailAccounts(id, [m.mailboxId]);
        await ctx.runMutation(internal.toolRamp.agreed, { id: m.id, step: m.step, note: m.note, moved: m.moved });
      } catch (e) {
        failed++;
        console.warn(`toolRamp.apply: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return failed;
  },
});

export const companies = internalQuery({ args: {}, handler: async (ctx): Promise<Org[]> => [...new Set((await ctx.db.query("toolMailboxes").collect()).map((r) => r.organizationId))] });
/** Every morning. */
export const daily = internalAction({
  args: {},
  handler: async (ctx): Promise<null> => {
    if (!process.env.SMARTLEAD_API_KEY) return null;
    for (const organizationId of (await ctx.runQuery(internal.toolRamp.companies, {})) as Org[]) await ctx.runAction(internal.toolRamp.apply, { organizationId, move: true });
    return null;
  },
});
