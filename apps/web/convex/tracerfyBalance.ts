"use node";

import type { RegisteredAction } from "convex/server";
import { internal } from "./_generated/api";
import { action, internalAction } from "./_generated/server";
import { tracerfyKey } from "./lib/skipTrace";

type Balance =
  | { status: "ok"; credits: number; checkedAt: string }
  | { status: "missing" | "unauthorized" | "unavailable"; checkedAt: string };

const now = () => new Date().toISOString();

/**
 * GET Usage Analytics v2 is free. Supplying a date bypasses the all-time
 * report's 90-second cache. The period applies to usage, not the balance.
 * Never return the billing profile, key, provider errors or raw response.
 */
async function readBalance(forTrace = false): Promise<Balance> {
  const key = tracerfyKey(process.env)?.trim();
  if (!key) return { status: "missing", checkedAt: now() };
  const sandbox = process.env.TRACERFY_API_BASE?.startsWith("https://mock.tracerfy.com/");
  // Sandbox traces can check their mock account, but never show it as real money.
  if (sandbox && !forTrace) return { status: "unavailable", checkedAt: now() };
  const host = sandbox ? "mock.tracerfy.com" : "tracerfy.com";
  const since = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  try {
    const response = await fetch(`https://${host}/v2/api/analytics/usage/?start_date=${since}`, {
      method: "GET",
      headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (response.status === 401 || response.status === 403) return { status: "unauthorized", checkedAt: now() };
    if (response.ok) {
      const body = await response.json() as { balance?: { credits?: unknown } };
      const credits = body?.balance?.credits;
      if (typeof credits === "number" && Number.isSafeInteger(credits) && credits >= 0) {
        return { status: "ok", credits, checkedAt: now() };
      }
    }
  } catch {
    // A timeout or a response we cannot parse is never a zero balance.
  }
  return { status: "unavailable", checkedAt: now() };
}

/** A held instant lookup needs five credits. This does not approve or start one. */
export async function canTraceAfterHold(): Promise<boolean> {
  const balance = await readBalance(true);
  return balance.status === "ok" && balance.credits >= 5;
}

/** Same staff boundary as Outreach → Data sources. No contacts or state changes. */
export const check: RegisteredAction<"public", Record<string, never>, Promise<Balance>> = action({
  args: {},
  handler: async (ctx): Promise<Balance> => {
    await ctx.runQuery(internal.permits.assertStaff, {});
    return readBalance();
  },
});

/** Operator diagnostics use exactly the same read, with the key kept inside Convex. */
export const inspect: RegisteredAction<"internal", Record<string, never>, Promise<Balance>> = internalAction({
  args: {},
  handler: async (): Promise<Balance> => readBalance(),
});
