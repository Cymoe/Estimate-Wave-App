// One opt-in owner agent per company. The schedule controls research only.
// A worker must check the current plan again in the same mutation as the save.
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query, type QueryCtx, type MutationCtx } from "./_generated/server";
import { fail, requireMember } from "./lib/access";
import { centralDay } from "./lib/emailOutreach";
import { toolsUnlocked } from "./lib/tools";

type Plan = Doc<"scoutWeeklyPlans">;
type Scope = { organizationId: Id<"organizations">; userId: Id<"users">; mailboxId: Id<"mailboxes"> };
export const weeklyKey = v.object({ date: v.string(), revision: v.number() });

export function weeklyPlan(ctx: QueryCtx, organizationId: Id<"organizations">) {
  return ctx.db.query("scoutWeeklyPlans").withIndex("by_organization", q => q.eq("organizationId", organizationId)).unique();
}

// Do calendar math on the local date, never by adding 168 hours to an instant.
function monday(day: string, completed?: string) {
  const d = new Date(day + "T00:00:00Z");
  const ahead = (8 - d.getUTCDay()) % 7;
  d.setUTCDate(d.getUTCDate() + (ahead || (completed === day ? 7 : 0)));
  return d.toISOString().slice(0, 10);
}

// The private task checks around 8 AM Central. New plans set up after the
// morning check window start next Monday. In-flight work keeps the whole day.
function startsOn(completed?: string) {
  const day = centralDay(Date.now());
  const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hour: "numeric", hourCycle: "h23" }).format(Date.now()));
  return monday(day, hour >= 9 ? day : completed);
}

function checkTarget(target: number) {
  if (!Number.isInteger(target) || target < 1 || target > 25)
    fail("INVALID", "Choose between 1 and 25 prospects.");
}

function eligible(list: Doc<"outreachLists"> | null, org: Id<"organizations">) {
  return list && list.organizationId === org && !list.removing && !list.archivedAt && list.research?.scout ? list : null;
}

// Reconnecting Gmail saves a new mailbox row, so the plan follows the address,
// not the row. A different Gmail or a different person still stops the plan.
async function sameSender(ctx: QueryCtx, plan: Plan, mailboxId: Id<"mailboxes"> | undefined) {
  const live = mailboxId && await ctx.db.get(mailboxId);
  if (!live || live.revokedAt || live.organizationId !== plan.organizationId || live.userId !== plan.userId) return false;
  return live._id === plan.mailboxId || live.email === (await ctx.db.get(plan.mailboxId))?.email;
}

async function ownerState(ctx: QueryCtx, organizationId: Id<"organizations">) {
  const { user, organization } = await requireMember(ctx, organizationId, "admin");
  const plan = await weeklyPlan(ctx, organizationId);
  if (!plan || plan.userId !== user._id) return null;
  const live = await ctx.db.query("mailboxes").withIndex("by_organization", q => q.eq("organizationId", organizationId))
    .filter(q => q.eq(q.field("revokedAt"), undefined)).first();
  // What stops the plan, in words its owner can act on. Only the plan's own owner gets here.
  const blocked = !live ? "Connect Gmail in Settings first." :
    live.userId !== user._id ? "Gmail was connected from a different login. Connect it again from this one." :
    !organization.isActive || !toolsUnlocked(organization) ? "Outreach is not on for this company." : undefined;
  const changed = blocked || !live ? undefined :
    organization.name !== plan.company ? `This was set up when the company was called ${plan.company}.` :
    !await sameSender(ctx, plan, live._id) ? `This was set up with ${(await ctx.db.get(plan.mailboxId))?.email ?? "another Gmail"}, and ${live.email} is connected now.` : undefined;
  return { plan, live, company: organization.name, blocked, changed };
}

export const status = query({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }) => {
    const state = await ownerState(ctx, organizationId);
    if (!state) return null;
    const { plan, blocked, changed } = state;
    const { active, target, revision, sourceId, runs } = plan;
    const source = eligible(await ctx.db.get(sourceId), organizationId);
    const today = centralDay(Date.now());
    const nextDate = plan.startsOn > today ? plan.startsOn : monday(today, runs[0]?.date);
    const previous = new Date(Date.parse(nextDate) - 7 * 86400000).toISOString().slice(0, 10);
    const missed = previous < today && previous >= plan.startsOn && (!runs.length || runs[0].date < previous);
    const issue = blocked ? blocked :
      active && changed ? changed + " Pause it, then turn it back on to use the current one." :
      active && !source ? "The saved search is unavailable. Pause and select another search." :
      active && missed ? "No result was recorded last Monday. Check your agent task." : undefined;
    return {
      active, target, revision, sourceId, issue,
      nextDate: active && !blocked && !changed && source ? nextDate : undefined,
      runs: await Promise.all(runs.slice(0, 6).map(async ({ date, count, title, listId }) => {
        const list = listId && await ctx.db.get(listId);
        return { date, count, title, listId: list && eligible(list, organizationId) ? list._id : undefined };
      })),
    };
  },
});

export const configure = mutation({
  args: { organizationId: v.id("organizations"), sourceId: v.optional(v.id("outreachLists")),
    active: v.boolean(), target: v.number(), revision: v.number() },
  handler: async (ctx, args) => {
    const state = await ownerState(ctx, args.organizationId);
    if (!state) fail("FORBIDDEN", "Connect the owner’s research task first.");
    const { plan, live, company, blocked } = state;
    if (plan.revision !== args.revision || plan.active === args.active)
      fail("INVALID", "The schedule changed. Refresh before trying again.");
    const revision = plan.revision + 1;
    // Pausing must work even if the source or mailbox was removed.
    if (!args.active) {
      await ctx.db.patch(plan._id, { active: false, revision });
      return null;
    }
    checkTarget(args.target);
    if (blocked || !live) fail("FORBIDDEN", blocked ?? "Connect Gmail in Settings first.");
    if (!args.sourceId || !eligible(await ctx.db.get(args.sourceId), args.organizationId))
      fail("INVALID", "Choose an active agent research search.");
    // Turning it on is the owner's say-so to use the Gmail and company name of today.
    await ctx.db.patch(plan._id, { active: true, revision, mailboxId: live._id, company, sourceId: args.sourceId, target: args.target,
      startsOn: startsOn(plan.runs[0]?.date) });
    return null;
  },
});

export async function registerPlan(ctx: MutationCtx, scope: Scope, company: string, sourceTitle: string,
  target: number, active: boolean) {
  checkTarget(target);
  const lists = await ctx.db.query("outreachLists").withIndex("by_organization", q =>
    q.eq("organizationId", scope.organizationId)).filter(q => q.eq(q.field("title"), sourceTitle)).take(2);
  const source = lists.length === 1 && eligible(lists[0], scope.organizationId);
  if (!source) fail("INVALID", "Choose one active, saved agent search.");
  const current = await weeklyPlan(ctx, scope.organizationId);
  if (current) {
    // A repeated setup request can never undo a pause or overwrite edits.
    if (!await sameSender(ctx, current, scope.mailboxId) || current.userId !== scope.userId ||
        current.sourceId !== source._id || current.active !== active || current.target !== target || current.company !== company)
      fail("INVALID", "The existing weekly plan must be managed in Scout.");
  } else {
    await ctx.db.insert("scoutWeeklyPlans", {
      organizationId: scope.organizationId, userId: scope.userId, mailboxId: scope.mailboxId, company,
      target, active, revision: 1, sourceId: source._id, startsOn: startsOn(), runs: [],
    });
  }
  return { registered: true };
}

export async function currentRun(ctx: QueryCtx, scope: Scope, company: string) {
  const plan = await weeklyPlan(ctx, scope.organizationId);
  if (!plan) return { due: false, reason: "unregistered" } as const;
  if (plan.userId !== scope.userId || !await sameSender(ctx, plan, scope.mailboxId) || plan.company !== company)
    fail("FORBIDDEN", "Check the weekly connection.");
  if (!plan.active) return { due: false, reason: "paused" } as const;
  const date = centralDay(Date.now());
  if (date !== monday(date) || date < plan.startsOn) return { due: false, reason: "outside window" } as const;
  if (plan.runs[0]?.date === date) return { due: false, reason: "completed" } as const;
  const source = eligible(await ctx.db.get(plan.sourceId), scope.organizationId);
  if (!source?.research?.scout) return { due: false, reason: "source unavailable" } as const;
  const title = source.title.replace(/ — \d{4}-\d{2}-\d{2}$/, "").slice(0, 86).trim() + " — " + date;
  return { due: true, plan, title, county: source.definition.county, scout: source.research.scout,
    target: plan.target, weekly: { date, revision: plan.revision } } as const;
}

export async function completeRun(ctx: MutationCtx, plan: Plan, date: string, title: string, count: number,
  listId?: Id<"outreachLists">) {
  const receipt = { date, revision: plan.revision, count, title, listId };
  await ctx.db.patch(plan._id, { runs: [receipt, ...plan.runs].slice(0, 12) });
}

// Be conservative when choosing new businesses. The agent also checks corporate
// relationships that a name or inbox alone cannot establish.
function nameKey(name: string) {
  return name.normalize("NFKD").toLowerCase().replace(/&/g, "and")
    .replace(/[^a-z0-9]/g, "").replace(/(?:llc|incorporated|inc|ltd)$/, "");
}

const shared = new Set(["gmail.com", "yahoo.com", "hotmail.com", "outlook.com", "icloud.com",
  "msn.com", "me.com", "aol.com", "live.com", "proton.me", "protonmail.com", "suddenlinkmail.com"]);
function inbox(address: string) {
  const [local, host] = address.trim().toLowerCase().split("@");
  const domain = host === "googlemail.com" ? "gmail.com" : host;
  const user = local.split("+")[0];
  return { key: (domain === "gmail.com" ? user.replaceAll(".", "") : user) + "@" + domain,
    business: shared.has(domain) ? undefined : domain };
}

// Only the existing research businesses go back to the owner agent. Never
// expose CRM notes, raw mailboxes, opt-outs, reply text or other company data.
// Bound the encrypted return trip. The save still checks the full company.
export async function priorBusinesses(ctx: QueryCtx, organizationId: Id<"organizations">, budget: number) {
  const names = new Set<string>();
  const domains = new Set<string>();
  const encoder = new TextEncoder();
  const lists = await ctx.db.query("outreachLists").withIndex("by_organization", q =>
    q.eq("organizationId", organizationId)).order("desc").collect();
  for (const list of lists) {
    if (!list.research) continue;
    for await (const member of ctx.db.query("outreachMembers").withIndex("by_list", q => q.eq("listId", list._id))) {
      if (member.organizationId !== organizationId) continue;
      const contact = await ctx.db.get(member.contactId);
      if (!contact || contact.organizationId !== organizationId || !contact.key.startsWith("csv:")) continue;
      const business = inbox(contact.key.slice(4)).business;
      budget -= encoder.encode(JSON.stringify([contact.name, business])).length + 2;
      if (budget < 0) return { exclude: [...names], domains: [...domains], truncated: true };
      if (contact.name.trim()) names.add(contact.name);
      if (business) domains.add(business);
    }
  }
  return { exclude: [...names], domains: [...domains], truncated: false };
}

export async function weeklyDuplicates(ctx: QueryCtx, organizationId: Id<"organizations">,
  rows: { name: string; to: string }[]) {
  const names = new Set<string>(), addresses = new Set<string>(), domains = new Set<string>();
  function matches(address: string) {
    const { key, business } = inbox(address);
    return addresses.has(key) || (business && domains.has(business));
  }
  for (const { name, to } of rows) {
    const normalized = nameKey(name);
    if (!normalized || names.has(normalized) || matches(to)) fail("INVALID", "Choose distinct businesses and recipients.");
    names.add(normalized);
    const { key, business } = inbox(to);
    addresses.add(key);
    if (business) domains.add(business);
  }
  for await (const entry of ctx.db.query("emailOptOuts").withIndex("by_organization_and_email", q =>
    q.eq("organizationId", organizationId))) {
    if (addresses.has(inbox(entry.email).key)) fail("INVALID", "Review recipient exclusions.");
  }
  return (contact: Doc<"outreachContacts">) => [contact.name, contact.company, contact.brand].some(n => n && names.has(nameKey(n))) ||
    (contact.key.startsWith("csv:") && matches(contact.key.slice(4))) || contact.emails?.some(e => matches(e.email));
}
