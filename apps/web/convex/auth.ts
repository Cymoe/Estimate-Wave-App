import Google from "@auth/core/providers/google";
import { Password } from "@convex-dev/auth/providers/Password";
import { ConvexCredentials } from "@convex-dev/auth/providers/ConvexCredentials";
import { convexAuth, createAccount } from "@convex-dev/auth/server";
import { internal } from "./_generated/api";
import type { MutationCtx } from "./_generated/server";
import { claimInvites } from "./lib/organizations";
import { ResendOTP, sendCodeEmail, sixDigits } from "./lib/resendOtp";
import { fail } from "./lib/access";
import { cleanEmail, codeHash } from "./signInCodes";

export const { auth, signIn, signOut, store, isAuthenticated } = convexAuth({
  providers: [
    // Needs AUTH_GOOGLE_ID and AUTH_GOOGLE_SECRET set on the Convex deployment.
    Google,
    // Email + password, with the address proven by a code (needs RESEND_API_KEY).
    Password({
      profile(params) {
        return {
          email: params.email as string,
          ...(params.name ? { name: params.name as string } : {}),
        };
      },
      verify: ResendOTP,
    }),
    // Email and a 6-digit code, no password: the sign-in page's default (signInCodes.ts). Without a code it emails
    // one; with the right code it signs the address in. No account is made until the code is right.
    ConvexCredentials({
      id: "email-code",
      authorize: async (params, ctx) => {
        const email = typeof params.email === "string" ? cleanEmail(params.email) : "";
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) fail("INVALID", "Enter a valid email address.");
        const typed = typeof params.code === "string" ? params.code.replace(/\D/g, "") : "";
        if (!typed) {
          const code = sixDigits();
          await ctx.runMutation(internal.signInCodes.issue, { email, hash: await codeHash(email, code) });
          const sent = await sendCodeEmail(email, code);
          if (sent.status !== "sent") fail("INVALID", "We can't email a code right now. Try again in a minute, or sign in another way.");
          return null;
        }
        const right: boolean = await ctx.runMutation(internal.signInCodes.redeem, { email, hash: await codeHash(email, typed) });
        if (!right) return null;
        // An address that already signs in another way (Google, a password, the buyer link) lands in that same user.
        const { user } = await createAccount(ctx, {
          provider: "email-code",
          account: { id: email },
          profile: { email, emailVerified: true } as never,
          shouldLinkViaEmail: true,
        });
        await ctx.runMutation(internal.signInLinks.finish, { userId: user._id });
        return { userId: user._id };
      },
    }),
    // The one-tap link in a lead buyer's approval email (signInLinks.ts). The link was sent to the address, so
    // opening it proves the address: no password, no code. It works once.
    ConvexCredentials({
      id: "buyer-link",
      authorize: async (params, ctx) => {
        const token = typeof params.token === "string" ? params.token : "";
        if (!token) return null;
        const email: string | null = await ctx.runMutation(internal.signInLinks.redeem, { token });
        if (email === null) return null;
        // An address that already signs in another way (Google, a password) lands in that same user.
        const { user } = await createAccount(ctx, {
          provider: "buyer-link",
          account: { id: email },
          profile: { email, emailVerified: true } as never,
          shouldLinkViaEmail: true,
        });
        await ctx.runMutation(internal.signInLinks.finish, { userId: user._id });
        return { userId: user._id };
      },
    }),
  ],
  callbacks: {
    /**
     * Runs when an account is created or signs in again. Nothing is handed
     * over on an unproven address: a password sign-up waits for its code
     * (type "verification" fires once the code is right), Google addresses
     * arrive verified. Then the email's staff invite or company invites are
     * claimed, or a first company is made.
     */
    async afterUserCreatedOrUpdated(genericCtx, { userId, type }) {
      if (type !== "oauth" && type !== "verification") return;
      const ctx = genericCtx as unknown as MutationCtx;
      await claimInvites(ctx, userId);
    },
  },
});
