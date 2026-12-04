// The Stripe and Twilio keys: the deployment's environment variables when set, else the ones pasted in
// Ops → Companies (funnel.ts), stored sealed in `platformKeys`. Queries and mutations can only ask whether a key is
// there; actions open it.
import { internal } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import type { ActionCtx, MutationCtx, QueryCtx } from "../_generated/server";
import { open } from "./secretBox";
import { sendSms } from "./sms";

export const keysRow = async (ctx: QueryCtx | MutationCtx): Promise<Doc<"platformKeys"> | null> => await ctx.db.query("platformKeys").first();

const envStripe = () => Boolean(process.env.STRIPE_SECRET_KEY);
const envTwilio = () => Boolean(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_FROM);

/** Whether companies can pay online. */
export async function stripeOn(ctx: QueryCtx | MutationCtx): Promise<boolean> {
  return envStripe() || Boolean((await keysRow(ctx))?.stripeKeyEnc);
}

/** Whether texts can go out. */
export async function textsOn(ctx: QueryCtx | MutationCtx): Promise<boolean> {
  if (envTwilio()) return true;
  const row = await keysRow(ctx);
  return Boolean(row?.twilioSid && row.twilioTokenEnc && row.twilioFrom);
}

type Runner = Pick<ActionCtx, "runQuery">;

/** Stripe's secret key and webhook signing secret, for an action or HTTP action. */
export async function stripeSecrets(ctx: Runner): Promise<{ key?: string; webhook?: string }> {
  const row: Doc<"platformKeys"> | null = await ctx.runQuery(internal.funnel.sealedKeys, {});
  return {
    key: process.env.STRIPE_SECRET_KEY ?? (row?.stripeKeyEnc ? await open(row.stripeKeyEnc) : undefined),
    webhook: process.env.STRIPE_WEBHOOK_SECRET ?? (row?.stripeWebhookEnc ? await open(row.stripeWebhookEnc) : undefined),
  };
}

/** The Twilio account and number texts go from, or undefined when texting isn't set up. */
export async function twilioOf(ctx: Runner): Promise<{ account: { sid: string; token: string }; from: string } | undefined> {
  if (envTwilio()) return { account: { sid: process.env.TWILIO_ACCOUNT_SID!, token: process.env.TWILIO_AUTH_TOKEN! }, from: process.env.TWILIO_FROM! };
  const row: Doc<"platformKeys"> | null = await ctx.runQuery(internal.funnel.sealedKeys, {});
  if (!row?.twilioSid || !row.twilioTokenEnc || !row.twilioFrom) return undefined;
  return { account: { sid: row.twilioSid, token: await open(row.twilioTokenEnc) }, from: row.twilioFrom };
}

/** Sends one text through the environment's or the stored Twilio account; "skipped" when texting isn't set up. */
export async function textVia(ctx: Runner, to: string, text: string) {
  const twilio = await twilioOf(ctx);
  if (!twilio) return { status: "skipped" as const, error: "Texting isn't set up (Ops → Companies → Payments & texts)" };
  return await sendSms(to, text, twilio.from, twilio.account);
}
