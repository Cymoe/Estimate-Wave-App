// Interactive owner setup only. The auth token is never a query argument,
// part of an action result or written to storage in the clear.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { action, internalMutation, internalQuery, type QueryCtx } from "./_generated/server";
import { connectionOwner, requireInbox } from "./lib/inboxAccess";
import { availableNumbers, dedicatedLine, separateLine, setupOrigin, validCredentials, type PhoneSetup } from "./lib/inboxPhone";
import { hasKey, seal } from "./lib/secretBox";

const target = {
  organizationId: v.id("organizations"), number: v.string(), forwardTo: v.string(), accountSid: v.string(),
};
type Target = PhoneSetup & { organizationId: Id<"organizations"> };

// Check both on entry and inside each transaction. A second pin, disconnect,
// mailbox change or different destination cannot take over the reservation.
async function scope(ctx: QueryCtx, input: Target) {
  const { organizationId, accountSid, number, forwardTo } = input;
  const user = await requireInbox(ctx, organizationId);
  const owner = await connectionOwner(ctx, organizationId);
  const origin = setupOrigin();
  if (!owner || owner._id !== user._id || !origin || !hasKey() || !separateLine(input)) return null;
  const connections = await ctx.db.query("inboxPhoneConnections").take(2);
  const [row] = connections;
  if (connections.length > 1 || (row && (row.organizationId !== organizationId || row.userId !== user._id ||
      row.number !== number || row.forwardTo !== forwardTo || row.accountSid !== accountSid || row.origin !== origin))) return null;
  return { row, userId: user._id, origin };
}

export const prepare = internalQuery({
  args: target,
  handler: async (ctx, input) => {
    const checked = await scope(ctx, input);
    return checked ? { userId: checked.userId, origin: checked.origin } : null;
  },
});

const verified = { ...target, userId: v.id("users"), phoneSid: v.string(), origin: v.string() };
export const reserve = internalMutation({
  args: { ...verified, tokenEnc: v.string(), configured: v.boolean() },
  handler: async (ctx, { configured, ...saved }) => {
    const checked = await scope(ctx, saved);
    if (!checked || checked.userId !== saved.userId || checked.origin !== saved.origin) return null;
    const { row } = checked;
    if (row && row.phoneSid !== saved.phoneSid) return null;
    if (row?.status === "connected") return configured ? { done: true as const } : null;
    // Don't issue two provider updates on concurrent clicks. An already
    // configured number can be verified immediately after an uncertain write.
    if (row && !configured && Date.parse(row.connectedAt) + 120000 > Date.now()) return null;
    const connectedAt = new Date().toISOString();
    const next = { ...saved, connectedAt, status: "pending" as const };
    if (row) await ctx.db.replace(row._id, next);
    else await ctx.db.insert("inboxPhoneConnections", next);
    return { done: false as const, connectedAt };
  },
});

export const activate = internalMutation({
  args: { ...verified, connectedAt: v.string() },
  handler: async (ctx, input) => {
    const checked = await scope(ctx, input);
    const row = checked?.row;
    if (!row || row.status !== "pending" || row.connectedAt !== input.connectedAt ||
        row.userId !== input.userId || row.origin !== input.origin || row.phoneSid !== input.phoneSid) return false;
    await ctx.db.patch(row._id, { status: "connected", connectedAt: new Date().toISOString() });
    return true;
  },
});

type Result = { ok: boolean; message: string };
const unavailable = { ok: false, message: "Check the selected account, connected mailbox and dedicated line settings." };
const pending = { ok: false, message: "Setup is unconfirmed. Check Twilio and retry the same number and destination in two minutes." };
const connected = { ok: true, message: "Incoming call and text routes verified. No test call or message was sent." };

// No credential material is included in the access query result. A line
// already being activated also closes the search, including during a retry.
const inventoryScope = { organizationId: v.id("organizations"), accountSid: v.string() };
export const canSearch = internalQuery({
  args: inventoryScope,
  handler: async (ctx, { organizationId, accountSid }) => {
    const user = await requireInbox(ctx, organizationId);
    const owner = await connectionOwner(ctx, organizationId);
    if (!owner || owner._id !== user._id || !setupOrigin() || !hasKey()) return false;
    if (await ctx.db.query("inboxPhoneConnections").first()) return false;
    const platform = await ctx.db.query("platformKeys").first();
    return platform?.twilioSid?.toLowerCase() !== accountSid.toLowerCase();
  },
});

type Inventory = Result & { numbers: string[] };
export const findNumbers = action({
  args: { ...inventoryScope, token: v.string() },
  handler: async (ctx, { token, ...input }): Promise<Inventory> => {
    const denied = { ...unavailable, numbers: [] };
    try {
      if (!(await ctx.runQuery(internal.inboxPhone.canSearch, input))) return denied;
      const numbers = await availableNumbers({ accountSid: input.accountSid, token });
      if (!numbers) return { ok: false, numbers: [], message: "Use an active paid Twilio subaccount with no numbers or Messaging Services." };
      if (!(await ctx.runQuery(internal.inboxPhone.canSearch, input))) return denied;
      return { ok: true, numbers, message: numbers.length
        ? "Available at last check. Nothing purchased or reserved."
        : "Twilio returned no local 432 numbers with both voice and SMS. Check again later." };
    } catch {
      return { ok: false, numbers: [], message: "Could not check availability. Check the subaccount credentials and try again." };
    }
  },
});

export const connect = action({
  args: { ...target, token: v.string() },
  handler: async (ctx, { token, ...input }): Promise<Result> => {
    let reserved = false;
    try {
      const checked = await ctx.runQuery(internal.inboxPhone.prepare, input);
      if (!checked || !validCredentials({ ...input, token })) return unavailable;
      const provider = dedicatedLine({ ...input, token }, checked.origin);
      const line = await provider.inspect();
      if (!line) return { ok: false, message: "Use a separate, active Twilio account with one unused 432 voice and SMS number and no other routes or messaging services." };
      const binding = { ...input, ...checked, phoneSid: line.phoneSid };
      const reservation = await ctx.runMutation(internal.inboxPhone.reserve, {
        ...binding, configured: line.configured, tokenEnc: await seal(token),
      });
      if (!reservation) return unavailable;
      if (reservation.done) return connected;
      reserved = true;
      if (!line.configured) {
        // Re-read just before writing to detect routing changes during setup.
        const fresh = await provider.inspect();
        if (!fresh || fresh.phoneSid !== line.phoneSid) return pending;
        if (!fresh.configured) {
          // Never repeat an uncertain provider write. Read back both hooks
          // even if the request timed out after the changes took effect.
          try { await provider.attach(line.phoneSid); } catch { /* verified below */ }
        }
      }
      const actual = await provider.inspect();
      if (!actual?.configured || actual.phoneSid !== line.phoneSid) return pending;
      const ok = await ctx.runMutation(internal.inboxPhone.activate, { ...binding, connectedAt: reservation.connectedAt });
      return ok ? connected : pending;
    } catch {
      // Never relay a provider response, credentials or the owner's details.
      return reserved ? pending : { ok: false, message: "Could not verify setup. Check your owner login and dedicated Twilio credentials." };
    }
  },
});
