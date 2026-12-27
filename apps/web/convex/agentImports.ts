import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, mutation, query, type QueryCtx } from "./_generated/server";
import { fail, isStaff, logActivity, requireStaff } from "./lib/access";
import { apiOrigin, centralDay, sha256 } from "./lib/oauth";
import { roleIn } from "./oauth";
import { smartTools } from "./prospects";
import { reviewBusinesses, saveBusinesses } from "./lib/smartBusiness";
import { markDuplicates, prepareSmartRow } from "./lib/smartImport";
import { parseAgentPayload } from "./lib/agentPayload";

const LIFETIME = 90 * 86_400_000;
const DAILY = 100;
const orgArg = { organizationId: v.id("organizations") };
type Org = Id<"organizations">;

// Delegating unattended imports needs both the existing seller permission
// and ownership. Re-check both on every submission, even for a retry.
async function owner(ctx: QueryCtx, org: Org) {
  const user = await requireStaff(ctx);
  if (await roleIn(ctx, user, org) !== "owner" || (await ctx.auth.getUserIdentity())?.issuer === "fieldquote-assistant") {
    fail("FORBIDDEN", "Only an owner with Outreach staff access can manage research agents.");
  }
  return user;
}

function active(ctx: QueryCtx, org: Org) {
  return ctx.db.query("researchAgents").withIndex("by_active", q =>
    q.eq("organizationId", org).eq("revokedAt", undefined).gt("expiresAt", Date.now())).take(10);
}

function byDigest(ctx: QueryCtx, digest: string) {
  return ctx.db.query("researchAgents").withIndex("by_digest", q => q.eq("digest", digest)).unique();
}

async function identify(ctx: QueryCtx, digest: string) {
  const agent = await byDigest(ctx, digest);
  if (!agent || agent.revokedAt !== undefined || agent.expiresAt <= Date.now()) return null;
  const user = await ctx.db.get(agent.owner);
  if (!user || !isStaff(user) || await roleIn(ctx, user, agent.organizationId) !== "owner") return null;
  return agent;
}

export const connections = query({
  args: orgArg,
  handler: async (ctx, { organizationId }) => {
    await owner(ctx, organizationId);
    const day = centralDay();
    const agents = (await active(ctx, organizationId)).map(a => ({
      id: a._id, label: a.label, trade: a.trade, expiresAt: a.expiresAt,
      usedToday: a.day === day ? a.submitted : 0, last: a.last,
    }));
    const lists = await ctx.db.query("outreachLists")
      .withIndex("by_organization", q => q.eq("organizationId", organizationId)).collect();
    const trades = lists.flatMap(list => list.prospectTrade && !list.archivedAt && !list.removing &&
      list.definition.who === "custom" ? [list.prospectTrade] : []);
    return { url: apiOrigin() + "/agent-import", agents, trades: [...new Set(trades)].sort() };
  },
});

export const create = mutation({
  args: { ...orgArg, label: v.string(), trade: v.string(), digest: v.string() },
  handler: async (ctx, args) => {
    const { organizationId, digest } = args;
    const user = await owner(ctx, organizationId);
    const label = args.label.trim().replace(/ +/g, " ");
    const trade = args.trade.replace(/_/g, " ").trim().replace(/ +/g, " ").toLowerCase().replace(/ companies$/, "");
    const valid = /^[\p{L}\p{N}][\p{L}\p{N} &_'./()+-]{0,39}$/u;
    if (!valid.test(label) || !valid.test(trade)) fail("INVALID", "Check the agent name and trade.");
    if (!/^[\w-]{43}$/.test(digest) || await byDigest(ctx, digest)) fail("INVALID", "Create a fresh key.");
    if ((await active(ctx, organizationId)).length >= 10) fail("INVALID", "Disconnect an agent before adding another.");
    const id = await ctx.db.insert("researchAgents", {
      organizationId, owner: user._id, label, trade, digest,
      expiresAt: Date.now() + LIFETIME, day: centralDay(), submitted: 0,
    });
    await logActivity(ctx, { organizationId, userId: user._id, action: "research_agent_connected",
      resourceType: "researchAgent", resourceId: id, details: { label, trade } });
    return id;
  },
});

export const revoke = mutation({
  args: { ...orgArg, id: v.id("researchAgents") },
  handler: async (ctx, { organizationId, id }) => {
    const user = await owner(ctx, organizationId);
    const key = await ctx.db.get(id);
    if (!key || key.organizationId !== organizationId) fail("NOT_FOUND", "Connection not found.");
    if (key.revokedAt !== undefined) return;
    await ctx.db.patch(id, { revokedAt: Date.now() });
    await logActivity(ctx, { organizationId, userId: user._id, action: "research_agent_disconnected",
      resourceType: "researchAgent", resourceId: id, details: { label: key.label, trade: key.trade } });
  },
});

export const authorized = internalQuery({
  args: { digest: v.string() },
  handler: async (ctx, { digest }) => !!await identify(ctx, digest),
});

type Counts = Pick<Doc<"researchImportReceipts">, "added" | "filled" | "skippedRows">;
function receipt({ added, filled, skippedRows }: Counts, replayed: boolean) {
  return { ok: true as const, added, filled, skippedRows, skipped: skippedRows.length, verified: added + filled, replayed };
}

// One transaction covers authorization, deduplication, the existing Smart
// Import review and readback, quota and receipt. No outbound action is scheduled.
export const ingest = internalMutation({
  args: { digest: v.string(), batchId: v.string(), rows: v.array(v.any()) },
  handler: async (ctx, { digest, batchId, rows }) => {
    const agent = await identify(ctx, digest);
    if (!agent) return { ok: false, error: "unauthorized" } as const;
    const input = parseAgentPayload({ batchId, rows });
    if (!input) return { ok: false, error: "invalid" } as const;
    const { organizationId: org, trade } = agent;

    // Canonicalize field order but keep row order and exact submitted values.
    const batchHash = await sha256(JSON.stringify([agent._id, batchId]));
    const bodyHash = await sha256(JSON.stringify(input.rows.map(row =>
      Object.keys(row).sort().map(k => [k, row[k as keyof typeof row]]))));
    const previous = await ctx.db.query("researchImportReceipts").withIndex("by_batch", q =>
      q.eq("agentId", agent._id).eq("batchHash", batchHash)).unique();
    if (previous) return previous.bodyHash === bodyHash ? receipt(previous, true)
      : { ok: false, error: "batch_conflict" } as const;
    const day = centralDay();
    const submitted = (agent.day === day ? agent.submitted : 0) + rows.length;
    if (submitted > DAILY) return { ok: false, error: "limit" } as const;

    const unique = markDuplicates(input.rows.map((raw, i) => ({
      ...prepareSmartRow({ ...raw, trade, origin: "Research agent · " + agent.label }), line: i + 1,
    }))).filter(entry => !entry.issues.length);
    const { plans } = unique.length ? await reviewBusinesses(ctx, org, unique.map(m => m.row)) : { plans: [] };
    // Manual imports may treat "other" as unspecified. Agent scopes never
    // allow that fallback, including when a contact belongs to multiple lists.
    const keep = new Set<number>();
    const selected = plans.filter((p, i) => {
      if (p.check.action !== "add" && p.check.action !== "fill") return false;
      if ((p.list && p.list.prospectTrade !== trade) || (p.c && p.c.listIds.length !== 1)) return false;
      keep.add(unique[i].line);
      return true;
    });
    const skippedRows = input.rows.map((_, i) => i + 1).filter(line => !keep.has(line));
    const { added, filled } = selected.length
      ? await saveBusinesses(ctx, org, smartTools(ctx, org, agent.owner), "smart-" + batchHash,
        selected.map(p => p.row), selected.map(p => p.check))
      : { added: 0, filled: 0 };
    const counts = { added, filled, skippedRows };
    await ctx.db.insert("researchImportReceipts", { agentId: agent._id, batchHash, bodyHash, ...counts });
    const last = { at: Date.now(), added, filled, skipped: skippedRows.length };
    await ctx.db.patch(agent._id, { day, submitted, last });
    await logActivity(ctx, { organizationId: org, userId: agent.owner, action: "research_agent_imported",
      resourceType: "researchAgent", resourceId: agent._id, details: { label: agent.label, trade, ...last } });
    return receipt(counts, false);
  },
});
