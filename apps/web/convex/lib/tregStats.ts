// Provider results and saved fields have different denominators. This ledger
// counts physical Treg requests once, even if several fields share the result.
import { v } from "convex/values";
import type { Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { knownTregCall, type TregObservation } from "./tregTracking";

export const tregCalls = v.array(v.object({
  route: v.string(), provider: v.string(),
  outcome: v.union(v.literal("hit"), v.literal("miss"), v.literal("unknown"), v.literal("error")),
}));

type Counts = { route: string; provider: string; hit: number; miss: number; unknown: number; error: number };
function add(a: Counts, b: Counts): Counts {
  return { route: a.route, provider: a.provider, hit: a.hit + b.hit, miss: a.miss + b.miss,
    unknown: a.unknown + b.unknown, error: a.error + b.error };
}

export function mergeTreg(previous: Counts[] = [], updates: Counts[]) {
  const rows = new Map<string, Counts>();
  for (const row of [...previous, ...updates]) {
    const key = row.route + "/" + row.provider;
    const prior = rows.get(key);
    rows.set(key, prior ? add(prior, row) : row);
  }
  return [...rows.values()];
}

// Show each request in one place. A domain or company search can support
// all three fields. Keep it with the person, or the first available field.
type Field = "person" | "email" | "phone";
export function byTregField(rows: Counts[], fields: readonly (Field | "research")[]) {
  const result: Partial<Record<Field, Counts[]>> = {};
  const shared = (["person", "email", "phone"] as const).find(f => fields.includes(f));
  if (shared) for (const row of rows) {
    const field = row.route.includes(".email.") && fields.includes("email") ? "email"
      : row.route.includes(".phone.") && fields.includes("phone") ? "phone" : shared;
    (result[field] ??= []).push(row);
  }
  return result;
}

export async function countTreg(ctx: MutationCtx, organizationId: Id<"organizations">, calls: TregObservation[] = []) {
  const rows = mergeTreg([], calls.filter(knownTregCall).map(({ route, provider, outcome }) => {
    const counts = { route, provider, hit: 0, miss: 0, unknown: 0, error: 0 };
    counts[outcome]++;
    return counts;
  }));
  for (const row of rows) {
    const prior = await ctx.db.query("outreachTregStats").withIndex("by_organization_route",
      q => q.eq("organizationId", organizationId).eq("route", row.route).eq("provider", row.provider)).unique();
    if (prior) await ctx.db.patch(prior._id, add(row, prior));
    else await ctx.db.insert("outreachTregStats", { organizationId, ...row });
  }
  return rows;
}
