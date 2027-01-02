// Owner-only Smartlead mailbox snapshots. No campaign creation, changes to
// provider limits, recipient uploads, scheduling, enrollment or delivery.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { action, internalMutation, internalQuery, mutation, query, type QueryCtx } from "./_generated/server";
import { fail, nowIso } from "./lib/access";
import { connectionOwner, requireInbox } from "./lib/inboxAccess";
import { allowlist, dedicatedKey, readMailboxes, type Mailbox } from "./lib/inboxSmartlead";
import { hasKey, open, seal } from "./lib/secretBox";

const company = { organizationId: v.id("organizations") };
const version = { ...company, revision: v.number() };
const box = v.object({ id: v.number(), email: v.string(), cap: v.number(), active: v.boolean() });
type Result = { ok: boolean; message: string };
type Connection = Doc<"inboxSmartleadConnections">;
type Snapshot = { revision: number; connected: boolean; checkedAt?: string; mailboxes: Mailbox[] };
const unavailable = { ok: false, message: "Check the company, owner mailbox and latest connection before trying again." };
const invalid = { ok: false, message: "Check the dedicated Smartlead key and the exact sender addresses." };
const failed = { ok: false, message: "Could not verify Smartlead. Check your access and try again." };

async function scope(ctx: QueryCtx, organizationId: Id<"organizations">) {
  const user = await requireInbox(ctx, organizationId);
  const owner = await connectionOwner(ctx, organizationId);
  const row = await ctx.db.query("inboxSmartleadConnections")
    .withIndex("by_org", q => q.eq("organizationId", organizationId)).unique();
  if (owner?._id !== user._id || (row && row.userId !== user._id))
    fail("FORBIDDEN", "Check the company and connected mailbox.");
  const mailbox = await ctx.db.query("mailboxes").withIndex("by_organization", q => q.eq("organizationId", organizationId))
    .filter(q => q.eq(q.field("revokedAt"), undefined)).unique();
  if (!mailbox || mailbox.userId !== user._id) fail("FORBIDDEN", "Check the connected mailbox.");
  const valid = !!row?.keyEnc && row.mailboxId === mailbox._id && hasKey();
  return { userId: user._id, mailboxId: mailbox._id, revision: row?.revision ?? 0, row, valid };
}

export const status = query({
  args: company,
  handler: async (ctx, { organizationId }): Promise<Snapshot> => {
    const { revision, valid, row } = await scope(ctx, organizationId);
    if (!valid || !row) return { revision, connected: false, mailboxes: [] };
    return { revision, connected: true, checkedAt: row.checkedAt, mailboxes: row.mailboxes };
  },
});

// Recheck ownership, revision and exact mailbox identities inside each draft
// transaction. Saving a draft never triggers a provider request.
export async function validateSelection(
  ctx: QueryCtx, organizationId: Id<"organizations">, userId: Id<"users">, revision: number, mailboxIds: number[],
) {
  const current = await scope(ctx, organizationId);
  if (!current.valid || !current.row || current.userId !== userId || current.revision !== revision ||
      !mailboxIds.length || mailboxIds.length > 10 || new Set(mailboxIds).size !== mailboxIds.length)
    fail("INVALID", "Review your Smartlead mailbox selection again.");
  const available = current.row.mailboxes;
  return mailboxIds.map(id => {
    const selected = available.find(m => m.id === id);
    if (!selected?.active || selected.cap <= 0) fail("INVALID", "Select only connected Smartlead mailboxes.");
    return selected;
  });
}

export const prepare = internalQuery({
  args: version,
  handler: async (ctx, { organizationId, revision }) => {
    const current = await scope(ctx, organizationId);
    if (!hasKey() || current.revision !== revision) return null;
    const { row, userId, mailboxId } = current;
    return { userId, mailboxId, keyEnc: current.valid ? row?.keyEnc : undefined, mailboxes: current.valid ? row?.mailboxes : undefined };
  },
});

function unchanged(previous: Mailbox[], next: Mailbox[]) {
  return previous.length === next.length && previous.every((box, i) => box.id === next[i].id &&
    box.email === next[i].email && box.active === next[i].active && box.cap === next[i].cap);
}

// Disconnect keeps a revision tombstone so an in-flight request cannot
// reconnect or rebind a prior draft to a different Smartlead account.
function cleared(row: Connection) {
  return { organizationId: row.organizationId, userId: row.userId, revision: row.revision + 1, mailboxes: [] };
}

export const commit = internalMutation({
  args: { ...version, userId: v.id("users"), mailboxId: v.id("mailboxes"),
    keyEnc: v.optional(v.string()), mailboxes: v.array(box) },
  handler: async (ctx, { organizationId, revision, userId, mailboxId, keyEnc, mailboxes }) => {
    const current = await scope(ctx, organizationId);
    if (!hasKey() || current.revision !== revision || current.mailboxId !== mailboxId || current.userId !== userId) return false;
    const { row } = current;
    if (!keyEnc) {
      if (!row || !current.valid) return false;
      await ctx.db.replace(row._id, cleared(row));
      return true;
    }
    const same = row && current.valid && row.keyEnc === keyEnc && unchanged(row.mailboxes, mailboxes);
    const values = { organizationId, userId, mailboxId, keyEnc, mailboxes, revision: same ? revision : revision + 1, checkedAt: nowIso() };
    if (row) await ctx.db.replace(row._id, values);
    else await ctx.db.insert("inboxSmartleadConnections", values);
    return true;
  },
});

export const connect = action({
  args: { ...version, key: v.string(), emails: v.array(v.string()) },
  handler: async (ctx, { key, emails, ...args }): Promise<Result> => {
    try {
      const access = await ctx.runQuery(internal.inboxSmartlead.prepare, args);
      if (!access) return unavailable;
      const requested = allowlist(emails);
      key = key.trim();
      if (!requested || !dedicatedKey(key)) return invalid;
      const keyEnc = await seal(key);
      const matches = await readMailboxes(key, requested);
      if (!matches || matches.size !== requested.length) return invalid;
      const saved = await ctx.runMutation(internal.inboxSmartlead.commit, {
        ...args, userId: access.userId, mailboxId: access.mailboxId, keyEnc, mailboxes: requested.map(email => matches.get(email)!),
      });
      return saved ? { ok: true, message: "Smartlead linked for mailbox review. Sending remains off." } : unavailable;
    } catch {
      return failed;
    }
  },
});

export const refresh = action({
  args: version,
  handler: async (ctx, args): Promise<Result> => {
    try {
      const access = await ctx.runQuery(internal.inboxSmartlead.prepare, args);
      if (!access?.keyEnc || !access.mailboxes?.length) return unavailable;
      const key = await open(access.keyEnc);
      const matches = dedicatedKey(key) ? await readMailboxes(key, access.mailboxes.map(m => m.email)) : null;
      const commit = { ...args, userId: access.userId, mailboxId: access.mailboxId };
      if (!matches) {
        // An explicit refusal invalidates the grant. Network errors leave the
        // last dated snapshot in place instead of claiming a fresh check.
        const saved = await ctx.runMutation(internal.inboxSmartlead.commit, { ...commit, mailboxes: [] });
        return saved ? { ok: false, message: "Smartlead access expired. Reconnect with a dedicated key." } : unavailable;
      }
      const mailboxes = access.mailboxes.map(previous => {
        const next = matches.get(previous.email);
        // Never silently substitute a different account behind the same address.
        return next?.id === previous.id ? next : { ...previous, cap: 0, active: false };
      });
      const saved = await ctx.runMutation(internal.inboxSmartlead.commit, { ...commit, keyEnc: access.keyEnc, mailboxes });
      return saved ? { ok: true, message: "Mailbox status refreshed. No changes made in Smartlead." } : unavailable;
    } catch {
      return failed;
    }
  },
});

export const disconnect = mutation({
  args: version,
  handler: async (ctx, { organizationId, revision }): Promise<Result> => {
    const current = await scope(ctx, organizationId);
    if (current.revision !== revision) return unavailable;
    if (current.row?.keyEnc) await ctx.db.replace(current.row._id, cleared(current.row));
    return { ok: true, message: "Disconnected in Webb Leads. Smartlead has not been changed." };
  },
});
