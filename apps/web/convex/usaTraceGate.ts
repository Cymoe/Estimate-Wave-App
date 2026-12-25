// One synchronous USASkips trace at a time across all Outreach workers.
// Waiting for the shared slot must precede the paid transport's reservation.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation, type ActionCtx, type MutationCtx } from "./_generated/server";
import { TURN_MISSED, USA_TRACE_TIMEOUT_MS } from "./lib/personalSources";
import { timedFetch } from "./lib/skipTrace";

const source = "usaskips-trace";
const minimumGapMs = 2_000; // 30 starts per minute
const leaseMs = USA_TRACE_TIMEOUT_MS + 15_000;
// Leave time for screening handoff and saving the result before the
// ten-minute queue watchdog and Convex action limit.
const lastStartMs = 10 * 60_000 - 60_000 - USA_TRACE_TIMEOUT_MS;
type Slot = { token: number } | { waitMs: number };

export async function takeSlot(ctx: MutationCtx): Promise<Slot> {
  const now = Date.now();
  const row = await ctx.db.query("sourcePace").withIndex("by_source", q => q.eq("source", source)).unique();
  if (row && row.nextAt > now) return { waitMs: row.nextAt - now };
  const token = now + leaseMs;
  if (row) await ctx.db.patch(row._id, { nextAt: token });
  else await ctx.db.insert("sourcePace", { source, nextAt: token });
  return { token };
}
export const acquire = internalMutation({ args: {}, handler: async (ctx): Promise<Slot> => await takeSlot(ctx) });

export const release = internalMutation({
  args: { token: v.number() },
  handler: async (ctx, { token }) => {
    const row = await ctx.db.query("sourcePace").withIndex("by_source", q => q.eq("source", source)).unique();
    // A delayed response cannot release a different worker's lease.
    if (row?.nextAt === token) await ctx.db.patch(row._id, { nextAt: Date.now() + minimumGapMs });
  },
});

export function gateUsaTrace(
  ctx: Pick<ActionCtx, "runMutation">, send: typeof fetch, startedAt: number, current: () => Promise<boolean>,
  /** A slot already taken for this request. */
  held?: { token: number },
): typeof fetch {
  const once = timedFetch(send, USA_TRACE_TIMEOUT_MS);
  const deadline = startedAt + lastStartMs;
  return async (url, init) => {
    while (Date.now() < deadline) {
      const slot: Slot = held ?? await ctx.runMutation(internal.usaTraceGate.acquire, {});
      held = undefined;
      if ("waitMs" in slot) {
        // A fast request releases its slot well before lease expiry.
        const delay = Math.min(slot.waitMs, 5_000, deadline - Date.now());
        if (delay > 0) await new Promise<void>(resolve => setTimeout(resolve, delay));
        continue;
      }
      try {
        if (!await current()) throw Error("Lookup is no longer active.");
        if (Date.now() >= deadline || Date.now() + USA_TRACE_TIMEOUT_MS >= slot.token) break;
        return await once(url, init);
      } finally {
        // Keep the original answer or error even if cleanup fails. The
        // lease will expire on its own if the worker or database goes away.
        await ctx.runMutation(internal.usaTraceGate.release, slot).catch(() => {});
      }
    }
    throw Error(TURN_MISSED);
  };
}
