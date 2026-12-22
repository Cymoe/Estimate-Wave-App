"use node";

import type { RegisteredAction } from "convex/server";
import { internal } from "./_generated/api";
import { action, internalAction } from "./_generated/server";
import { tracerfyKey } from "./lib/skipTrace";

type Balance =
  | { status: "ok"; credits: number; checkedAt: string }
  | { status: "missing" | "unauthorized" | "unavailable"; checkedAt: string };

const now = () => new Date().toISOString();

// Both endpoints are free. Use a date for live v2 data (all-time reports
// can lag 90 seconds). v1 returns the same account balance as a scalar.
async function readBalance(forTrace = false, diagnostics?: string[]): Promise<Balance> {
  const key = tracerfyKey(process.env)?.trim();
  if (!key) return { status: "missing", checkedAt: now() };
  const sandbox = process.env.TRACERFY_API_BASE?.startsWith("https://mock.tracerfy.com/");
  if (sandbox && !forTrace) {
    diagnostics?.push("sandbox");
    return { status: "unavailable", checkedAt: now() };
  }
  const since = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const options = {
    method: "GET", redirect: "manual" as const, signal: AbortSignal.timeout(10_000),
    headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
  };
  let host = sandbox ? "mock.tracerfy.com" : "tracerfy.com";
  for (const version of ["v2", "v1"]) {
    const path = version === "v2" ? `/v2/api/analytics/usage/?start_date=${since}` : "/v1/api/analytics/";
    try {
      let response = await fetch(`https://${host}${path}`, options);
      // Only accept Tracerfy's own canonical hostname for the exact same GET.
      // Never follow arbitrary links with the account token.
      if (host === "tracerfy.com" && [301, 302, 307, 308].includes(response.status)
          && response.headers.get("location") === `https://www.tracerfy.com${path}`) {
        host = "www.tracerfy.com";
        response = await fetch(`https://${host}${path}`, options);
      }
      if (!response.ok) {
        diagnostics?.push(`${version}-http-${response.status}`);
        if (response.status === 401 || response.status === 403) return { status: "unauthorized", checkedAt: now() };
        if ([400, 404, 405, 410].includes(response.status) || response.status >= 500) continue;
        break;
      }
      const body = await response.json() as { balance?: unknown };
      const raw = version === "v1" ? body?.balance : (body?.balance as { credits?: unknown } | undefined)?.credits;
      const credits = typeof raw === "string" && /^-?\d+(?:\.0+)?$/.test(raw) ? Number(raw) : raw;
      if (typeof credits === "number" && Number.isSafeInteger(credits)) {
        return { status: "ok", credits, checkedAt: now() };
      }
      diagnostics?.push(`${version}-invalid-${typeof raw}`);
    } catch (error) {
      // Only fixed diagnostic labels leave this function, never account
      // metadata, signed headers, URLs, error messages or vendor bodies.
      diagnostics?.push(`${version}-${error instanceof SyntaxError ? "json" : "request"}`);
      if (options.signal.aborted) break;
    }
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
type Report = Balance & { issues?: string[] };
export const inspect: RegisteredAction<"internal", Record<string, never>, Promise<Report>> = internalAction({
  args: {},
  handler: async (): Promise<Report> => {
    const issues: string[] = [];
    const result = await readBalance(false, issues);
    return result.status === "unavailable" ? { ...result, issues } : result;
  },
});
