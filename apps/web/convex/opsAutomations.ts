// Private Platform Ops review desk. These jobs cannot send messages, spend
// credits, or write back to the source estimate, client or Outreach record.
import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { fail, requireSuperAdmin } from "./lib/access";
import { recoveryCandidates, reactivationCandidates } from "./lib/automationCandidates";
import { defaults, schedule, workflow, workflows, type Candidate, type Dashboard, type Run, type Workflow } from "./lib/automationRules";
import { centralDay } from "./lib/emailOutreach";
import { remainingHvac, todayPlan } from "./lib/hvacPool";
import { prospectGuide } from "./lib/prospectGuide";
import { dailyAccount } from "./lib/webbLeads";
import { ensurePlan, publicSource, reviewToday } from "./webbSales";

type Account = Pick<Awaited<ReturnType<typeof dailyAccount>>, "organizationId" | "callerId" | "owner">;
type Org = Id<"organizations">;
type Saved = Doc<"opsAutomationRuns">;
const BATCH = 25;

// A browser, API client or scheduled task cannot supply a target company.
// The same ownership checks protect the scheduled jobs and the Ops screen.
async function target(ctx: QueryCtx): Promise<Account> {
  const account = await dailyAccount(ctx, "Webb Leads");
  if (!account.listsEnabled) fail("FORBIDDEN", "Webb Leads needs Outreach access.");
  return account;
}

async function owner(ctx: QueryCtx) {
  const user = await requireSuperAdmin(ctx);
  const account = await target(ctx);
  if (account.callerId !== user._id || (await ctx.auth.getUserIdentity())?.issuer === "fieldquote-assistant")
    fail("FORBIDDEN", "Only the platform owner can manage automations.");
  return account;
}

async function rules(ctx: QueryCtx, organizationId: Org, kind: Workflow) {
  const saved = await ctx.db.query("opsAutomationSettings")
    .withIndex("by_kind", q => q.eq("organizationId", organizationId).eq("kind", kind)).unique();
  return {
    id: saved?._id, enabled: saved?.enabled ?? defaults.enabled, hour: saved?.hour ?? defaults.hour,
    days: saved?.days ?? defaults.days, dormantDays: saved?.dormantDays ?? defaults.dormantDays,
  };
}
type Rules = Awaited<ReturnType<typeof rules>>;

function latest(ctx: QueryCtx, organizationId: Org, kind: Workflow) {
  return ctx.db.query("opsAutomationRuns")
    .withIndex("by_kind", q => q.eq("organizationId", organizationId).eq("kind", kind)).order("desc").first();
}

async function timing(ctx: QueryCtx, org: Org, kind: Workflow, now: number, hour: number) {
  const last = await ctx.db.query("opsAutomationRuns").withIndex("by_trigger", q =>
    q.eq("organizationId", org).eq("kind", kind).eq("trigger", "scheduled")).order("desc").first();
  return schedule(now, hour, last?.at);
}

function result({ kind, at, trigger, status, keys, summary }: Omit<Saved, "_id" | "_creationTime" | "organizationId">): Run {
  return { kind, at, trigger, status, count: keys.length, summary };
}

async function development(ctx: QueryCtx, account: Account, date: string): Promise<Candidate[]> {
  const plan = await todayPlan(ctx, account.organizationId, date);
  if (!plan) return [];
  const rows = await reviewToday(ctx, plan, account.callerId);
  const name = account.owner.name?.replace(/\s+/g, " ").trim();
  const intro = name && !name.includes("@") ? name + " with Webb Leads" : "Webb Leads";
  return rows.map(({ prospect: p, deal, blocked }) => {
    const guide = prospectGuide(p.notes);
    const ask = p.contactName || guide?.ask || "the person who handles commercial estimates";
    const followUp = deal?.nextAction || (p.status === "callback" ? "Scheduled callback" : undefined);
    const due = deal?.nextAt ? Date.parse(deal.nextAt) : p.status === "callback" ? p.place : undefined;
    const time = due && new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Chicago", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
    }).format(due) + " CT";
    const context = guide?.detail?.replace(/https:\/\/\S+/g, "").trim();
    const question = followUp
      ? "Is this still a good time to pick up where we left off?"
      : guide?.question.slice(1, -1) || `How does your team at ${p.company} follow up when a commercial quote is still open?`;
    return {
      key: `${date}/${p.id}`, title: p.company, href: "/outreach?view=today",
      contact: [p.contactName, p.contactTitle].filter(Boolean).join(" · ") || undefined,
      phone: p.phone, email: p.email, hold: blocked,
      reason: [p.city, followUp || (p.lastCalledAt ? "Retry" : "First call"), time, context].filter(Boolean).join(" · "),
      source: publicSource(guide?.detail?.match(/https:\/\/\S+/)?.[0]) ?? publicSource(p.website),
      draft: `Hi, this is ${intro}. Could you connect me with ${ask}?\n\n${question}`,
    };
  });
}

async function candidates(ctx: QueryCtx, account: Account, kind: Workflow, settings: Rules, now: number) {
  switch (kind) {
    case "recovery": return recoveryCandidates(ctx, account.organizationId, now, settings.days);
    case "reactivation": return reactivationCandidates(ctx, account.organizationId, now, settings.dormantDays);
    case "development": return development(ctx, account, centralDay(now));
  }
}

function reviewed(ctx: QueryCtx, organizationId: Org, kind: Workflow, key: string) {
  return ctx.db.query("opsAutomationReviews").withIndex("by_key", q =>
    q.eq("organizationId", organizationId).eq("kind", kind).eq("key", key)).unique();
}

// A run saves just the current batch of keys. A read can withdraw a draft
// (e.g. after signing, opting out, recording a call or changing the rules)
// but cannot substitute a new opportunity until the next run.
async function pending(ctx: QueryCtx, account: Account, kind: Workflow, settings: Rules, now: number, saved?: Saved) {
  if (saved && (saved.status !== "success" || !saved.keys.length ||
    (kind === "development" && centralDay(saved.at) !== centralDay(now)))) return [];
  const pool = await candidates(ctx, account, kind, settings, now);
  const batch: Candidate[] = [];
  const seen = new Set<string>();
  for (const row of pool) {
    if ((saved && !saved.keys.includes(row.key)) || seen.has(row.key)) continue;
    seen.add(row.key);
    if (await reviewed(ctx, account.organizationId, kind, row.key)) continue;
    batch.push(row);
    if (batch.length === BATCH) break;
  }
  return batch;
}

function message(err: unknown) {
  // Only surface known, non-personal errors. Never log names, pitches or CRM fields.
  if (err instanceof ConvexError && err.data?.reason === "automation_history_limit")
    return "More than 500 records in a source. Review paused to avoid relying on partial history.";
  return "Couldn’t check the latest records. Run again before reviewing.";
}

async function execute(ctx: MutationCtx, account: Account, kind: Workflow, settings: Rules,
  now: number, trigger: Run["trigger"]): Promise<Run> {
  const { organizationId, callerId } = account;
  const record: Omit<Saved, "_id" | "_creationTime"> = {
    organizationId, kind, at: now, trigger, status: "success", keys: [], summary: "",
  };
  try {
    if (kind === "development") {
      // The only source write allowed is the existing, idempotent Today
      // assignment. The morning research task still owns the <50 refill.
      const plan = await ensurePlan(ctx, organizationId, callerId, centralDay(now));
      const remaining = await remainingHvac(ctx, organizationId);
      const stock = remaining === 50 ? "50+ uncontacted HVAC companies."
        : `${remaining} uncontacted. Below the morning refill threshold of 50.`;
      record.summary = `${plan.prospectIds.length} assigned in Today. ${stock}`;
    }
    record.keys = (await pending(ctx, account, kind, settings, now)).map(row => row.key);
    if (kind !== "development") {
      const scope = kind === "recovery" ? `Estimate days ${settings.days.join(", ")}.` : `${settings.dormantDays}+ days inactive.`;
      const empty = kind === "recovery" ? "No eligible open estimates linked to a client."
        : "No eligible past clients with a completed job, accepted estimate or won lead.";
      record.summary = `${scope} ${record.keys.length === BATCH ? "Review this batch, then run again." :
        record.keys.length ? "Drafts ready for review." : empty}`;
    }
  } catch (err) {
    record.status = "error";
    record.summary = message(err);
  }
  await ctx.db.insert("opsAutomationRuns", record);
  return result(record);
}

// Read-only release check. Exercise the scheduler's ownership and timing
// checks without claiming Today, writing a run or returning any client data.
export const readiness = internalQuery({
  args: {},
  handler: async ctx => {
    const { organizationId } = await target(ctx);
    const now = Date.now();
    const checks = [];
    for (const kind of workflows) {
      const { enabled, hour } = await rules(ctx, organizationId, kind);
      const { nextAt } = await timing(ctx, organizationId, kind, now, hour);
      if (!enabled || !Number.isFinite(nextAt) || nextAt <= now)
        fail("INVALID", "Expected an active schedule for " + kind);
      checks.push({ kind, enabled, nextAt: new Date(nextAt).toISOString() });
    }
    return checks;
  },
});

// Each timer is a separate transaction. The indexed last-run read prevents
// racing ticks from creating two runs, even across DST or a settings edit.
export const scheduled = internalMutation({
  args: { kind: workflow },
  handler: async (ctx, { kind }) => {
    let account: Account;
    try { account = await target(ctx); } catch (err) {
      if (err instanceof ConvexError) return null;
      throw err;
    }
    const now = Date.now();
    const settings = await rules(ctx, account.organizationId, kind);
    if (!settings.enabled || !(await timing(ctx, account.organizationId, kind, now, settings.hour)).due) return null;
    return execute(ctx, account, kind, settings, now, "scheduled");
  },
});

export const runNow = mutation({
  args: { kind: workflow },
  handler: async (ctx, { kind }) => {
    const account = await owner(ctx);
    const settings = await rules(ctx, account.organizationId, kind);
    if (!settings.enabled) fail("INVALID", "Resume the automation before running it.");
    return execute(ctx, account, kind, settings, Date.now(), "manual");
  },
});

function integer(n: number, min: number, max: number) {
  return Number.isInteger(n) && n >= min && n <= max;
}

export const configure = mutation({
  args: {
    kind: workflow, enabled: v.optional(v.boolean()), hour: v.optional(v.number()),
    days: v.optional(v.array(v.number())), dormantDays: v.optional(v.number()),
  },
  handler: async (ctx, { kind, enabled, hour, days, dormantDays }) => {
    const { organizationId } = await owner(ctx);
    const old = await rules(ctx, organizationId, kind);
    if (hour !== undefined && !integer(hour, 6, 18))
      fail("INVALID", "Select an hour from 6 AM to 6 PM Central.");
    if (days !== undefined && (kind !== "recovery" || !days.length || days.length > 6 ||
      days.some((d, i) => !integer(d, 1, 90) || d <= (days[i - 1] ?? 0))))
      fail("INVALID", "Choose up to six increasing estimate days between 1 and 90.");
    if (dormantDays !== undefined && (kind !== "reactivation" || !integer(dormantDays, 30, 730)))
      fail("INVALID", "Choose 30 to 730 days for account reactivation.");
    const values = {
      organizationId, kind, enabled: enabled ?? old.enabled, hour: hour ?? old.hour, updatedAt: Date.now(),
      days: kind === "recovery" ? days ?? old.days : undefined,
      dormantDays: kind === "reactivation" ? dormantDays ?? old.dormantDays : undefined,
    };
    if (old.id) await ctx.db.replace(old.id, values);
    else await ctx.db.insert("opsAutomationSettings", values);
    return null;
  },
});

export const review = mutation({
  args: { kind: workflow, key: v.string() },
  handler: async (ctx, { kind, key }) => {
    const account = await owner(ctx);
    const { organizationId } = account;
    const last = await latest(ctx, organizationId, kind);
    if (!last || !last.keys.includes(key)) fail("INVALID", "This item is no longer in the review queue.");
    if (await reviewed(ctx, organizationId, kind, key)) return null;
    const settings = await rules(ctx, organizationId, kind);
    const at = Date.now();
    if (!(await pending(ctx, account, kind, settings, at, last)).some(row => row.key === key))
      fail("INVALID", "This follow-up is no longer eligible. Refresh the queue.");
    await ctx.db.insert("opsAutomationReviews", { organizationId, kind, key, at });
    return null;
  },
});

export const dashboard = query({
  // A tab left open across a time boundary can renew its subscription.
  // No browser-supplied value controls the server's business date.
  args: { tick: v.optional(v.number()) },
  handler: async (ctx): Promise<Dashboard> => {
    const account = await owner(ctx);
    const { organizationId } = account;
    const now = Date.now();
    const history = await ctx.db.query("opsAutomationRuns")
      .withIndex("by_client", q => q.eq("organizationId", organizationId)).order("desc").take(20);
    const data: Dashboard = {
      client: "Webb Leads", organizationId, date: centralDay(now),
      workflows: [], days: defaults.days, dormantDays: defaults.dormantDays, queue: [], history: history.map(result),
    };
    for (const kind of workflows) {
      const settings = await rules(ctx, organizationId, kind);
      if (kind === "recovery") data.days = settings.days;
      if (kind === "reactivation") data.dormantDays = settings.dormantDays;
      const { enabled, hour } = settings;
      const saved = history.find(r => r.kind === kind) ?? await latest(ctx, organizationId, kind);
      const nextAt = enabled ? (await timing(ctx, organizationId, kind, now, hour)).nextAt : null;
      const last = saved && result(saved);
      if (saved && last) {
        try {
          const batch = await pending(ctx, account, kind, settings, now, saved);
          for (const row of batch) data.queue.push({ ...row, kind });
        } catch (err) {
          // Don't serve old drafts or hide the other jobs on a failed refresh.
          last.status = "error";
          last.summary = message(err);
        }
      }
      data.workflows.push({ kind, enabled, hour, nextAt, last });
    }
    return data;
  },
});
