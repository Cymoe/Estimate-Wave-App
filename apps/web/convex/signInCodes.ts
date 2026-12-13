// Sign in with an email and a 6-digit code, no password: the sign-in page's default. The code is emailed to the
// address and typed back, which proves the address. No account is made until the code is right, so typing someone
// else's email leaves nothing behind. Only the code's hash is kept; a code works once, for 15 minutes, and gives up
// after a few wrong tries.
import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { fail } from "./lib/access";
import { sha256 } from "./lib/oauth";

/** How long a code works. */
export const CODE_MINUTES = 15;
/** Wrong tries before a code stops working. */
export const TRIES = 5;
/** Codes one address can ask for in an hour. */
export const CODES_AN_HOUR = 5;

export const cleanEmail = (email: string) => email.trim().toLowerCase();
export const codeHash = (email: string, code: string) => sha256(`${cleanEmail(email)}:${code}`);

/** Stores a fresh code's hash for an address. Earlier codes for it stop working. */
export const issue = internalMutation({
  args: { email: v.string(), hash: v.string() },
  handler: async (ctx, args) => {
    const email = cleanEmail(args.email);
    const now = Date.now();
    const rows = await ctx.db
      .query("signInCodes")
      .withIndex("by_email", (q) => q.eq("email", email))
      .order("desc")
      .take(50);
    if (rows.filter((r) => r.createdAt > now - 60 * 60 * 1000).length >= CODES_AN_HOUR) fail("INVALID", "Too many codes sent to this email. Wait an hour, or use the newest code we sent.");
    // Tidy as we go: nothing older than a day is kept, and only the newest code is live.
    for (const r of rows) {
      if (r.createdAt < now - 24 * 60 * 60 * 1000) await ctx.db.delete(r._id);
      else if (r.usedAt === undefined) await ctx.db.patch(r._id, { usedAt: now });
    }
    await ctx.db.insert("signInCodes", { email, hash: args.hash, createdAt: now, expiresAt: now + CODE_MINUTES * 60 * 1000, tries: 0 });
    return null;
  },
});

/** Checks a typed code against the newest one for the address, and uses it up when it is right. */
export const redeem = internalMutation({
  args: { email: v.string(), hash: v.string() },
  handler: async (ctx, args): Promise<boolean> => {
    const email = cleanEmail(args.email);
    const row = await ctx.db
      .query("signInCodes")
      .withIndex("by_email", (q) => q.eq("email", email))
      .order("desc")
      .first();
    if (row === null || row.usedAt !== undefined || row.expiresAt <= Date.now() || row.tries >= TRIES) return false;
    if (row.hash !== args.hash) {
      await ctx.db.patch(row._id, { tries: row.tries + 1 });
      return false;
    }
    await ctx.db.patch(row._id, { usedAt: Date.now() });
    // The address is now proven. If it has an account that never proved it (a password sign-up left half done),
    // that account is theirs: mark it proven so sign-in lands in it and not in a second account beside it.
    const users = await ctx.db
      .query("users")
      .withIndex("email", (q) => q.eq("email", email))
      .take(20);
    if (users.length > 0 && !users.some((u) => u.emailVerificationTime !== undefined)) {
      let pick = users[0];
      for (const u of users) {
        const member = await ctx.db
          .query("memberships")
          .withIndex("by_user", (q) => q.eq("userId", u._id))
          .first();
        if (member !== null) {
          pick = u;
          break;
        }
      }
      await ctx.db.patch(pick._id, { emailVerificationTime: Date.now() });
    }
    return true;
  },
});
