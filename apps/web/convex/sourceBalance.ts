"use node";

import { v } from "convex/values";
import type { RegisteredAction } from "convex/server";
import { internal } from "./_generated/api";
import { action } from "./_generated/server";
import { skipmatchKey } from "./lib/skipmatch";

type Source = "leadmagic" | "skipmatch";
export type SourceBalance =
  | { status: "ok"; amount: number; unit: "credits" | "cents"; checkedAt: string }
  | { status: "missing" | "unauthorized" | "unavailable"; checkedAt: string };

// Each is the source's own free account read (leadmagic.io/docs/api-reference/check-credits, skipmatch.com/docs/api):
// it buys nothing and searches nobody.
const READ = {
  leadmagic: { url: "https://api.leadmagic.io/v1/credits", field: "credits", unit: "credits" },
  skipmatch: { url: "https://skipmatch.com/api/v1/credit", field: "available_cents", unit: "cents" },
} as const;

/** Staff ask what a source's account has left. Only the number comes back: never the reply, the account or the key. */
export const check: RegisteredAction<"public", { source: Source }, Promise<SourceBalance>> = action({
  args: { source: v.union(v.literal("leadmagic"), v.literal("skipmatch")) },
  handler: async (ctx, { source }): Promise<SourceBalance> => {
    await ctx.runQuery(internal.permits.assertStaff, {});
    const at = () => ({ checkedAt: new Date().toISOString() });
    const key = source === "leadmagic" ? process.env.LEADMAGIC_API_KEY?.trim() : skipmatchKey(process.env);
    if (!key) return { status: "missing", ...at() };
    const { url, field, unit } = READ[source];
    try {
      const response = await fetch(url, {
        method: "GET", redirect: "manual", signal: AbortSignal.timeout(10_000),
        headers: { Accept: "application/json", ...(source === "leadmagic" ? { "X-API-Key": key } : { Authorization: `Bearer ${key}` }) },
      });
      if (response.status === 401 || response.status === 403) return { status: "unauthorized", ...at() };
      if (!response.ok) return { status: "unavailable", ...at() };
      const amount = ((await response.json()) as Record<string, unknown> | null)?.[field];
      return typeof amount === "number" && Number.isFinite(amount) ? { status: "ok", amount, unit, ...at() } : { status: "unavailable", ...at() };
    } catch {
      return { status: "unavailable", ...at() };
    }
  },
});
