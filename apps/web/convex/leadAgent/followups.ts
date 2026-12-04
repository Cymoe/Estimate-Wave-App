// What happens on a clock: follow-ups after silence, then the conversation is
// closed as "no reply". Run hourly from crons.ts, like recruiting/followups.ts.

import { internal } from "../_generated/api";
import { internalMutation } from "../_generated/server";
import { CLOSE_AFTER_LAST_NUDGE, MAX_NUDGES, NUDGE_LADDER, nextAllowed } from "../lib/leadAgent";
import { readSettings } from "./settings";
import { logAttempt } from "./threads";

/**
 * Hourly: a homeowner who went quiet on us gets a follow-up about 4 hours
 * after our last message, another a day after that one, a third three days
 * after that, and then the conversation is closed with a line in the lead's
 * history. Nothing is planned while the assistant is off, paused or handed off.
 */
export const sweep = internalMutation({
  args: {},
  handler: async (ctx) => {
    const settings = await readSettings(ctx);
    if (!settings.enabled) return null;
    const now = Date.now();
    for (const t of await ctx.db.query("leadThreads").withIndex("by_status", (q) => q.eq("status", "active")).collect()) {
      if (t.paused || t.replying || t.nudgePending || !t.lastOutboundAt) continue;
      // Our turn to talk: their message is the latest.
      if (t.lastInboundAt && t.lastInboundAt >= t.lastOutboundAt) continue;
      const quiet = now - Date.parse(t.lastOutboundAt);
      if (t.nudges >= MAX_NUDGES) {
        if (quiet < CLOSE_AFTER_LAST_NUDGE) continue;
        await ctx.db.patch(t._id, { status: "closed", closedReason: "no reply" });
        await logAttempt(ctx, t.intakeLeadId, "no_answer", "Lead assistant: no reply after three follow-ups. The conversation is closed.");
        continue;
      }
      if (quiet < NUDGE_LADDER[t.nudges]) continue;
      await ctx.db.patch(t._id, { nudges: t.nudges + 1, nudgePending: true });
      await ctx.scheduler.runAt(nextAllowed(new Date(now), settings.timezone).getTime(), internal.leadAgent.agent.nudge, { threadId: t._id, n: t.nudges + 1 });
    }
    return null;
  },
});
