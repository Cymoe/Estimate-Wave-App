// The one way a message reaches a homeowner, from the assistant or from a
// person: who asked us to stop is checked first, every time, then the hours,
// then it goes by text or by email and is kept on the conversation.
// No Convex functions here: the actions in agent.ts and staff.ts call deliver.

import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import { sendEmail } from "../lib/email";
import { replyAddress } from "../lib/emailOutreach";
import { canSendAt } from "../lib/leadAgent";
import { sendSms } from "../lib/sms";
import { consumerBrand } from "../lib/support";
import { emailAuth, replySetup } from "./email";
import { simulating, type Settings } from "./settings";

export type Channel = "sms" | "email";
export type Delivered = { sent: true; channel: Channel } | { sent: false; why: string };

type Now = {
  thread: Doc<"leadThreads">;
  messages: Array<Pick<Doc<"leadMessages">, "direction" | "channel" | "error">>;
  settings: Settings;
  phoneOptedOut: boolean;
  emailOptedOut: boolean;
};

/**
 * The ways a message could go right now, best first. Texting needs the
 * texting switch on, a number, and no STOP from it; email the same with its
 * own switch. An answer goes back the way their last message came; otherwise
 * text first and email as the backup.
 */
export function channelsFor(now: Now, prefer?: Channel): Channel[] {
  const can: Record<Channel, boolean> = {
    sms: now.settings.smsEnabled && Boolean(now.thread.phone) && !now.phoneOptedOut,
    email: now.settings.emailEnabled && Boolean(now.thread.email) && !now.emailOptedOut,
  };
  const lastIn = [...now.messages].reverse().find((m) => m.direction === "in")?.channel;
  const first = prefer ?? lastIn ?? "sms";
  const order: Channel[] = first === "sms" ? ["sms", "email"] : ["email", "sms"];
  return order.filter((c) => can[c]);
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * The email a message goes out as: the words, who it's from, and how to stop. Replies come back to the
 * conversation's own address when that is set up (`replyDomain`: the deployment's when none is given).
 */
export function emailOf(body: string, replyToken: string, replyDomain?: string) {
  const brand = consumerBrand();
  const footer = `${brand}\nReply to this email to answer. To stop these emails, reply "unsubscribe".`;
  return {
    subject: `Your request to ${brand}`,
    text: `${body}\n\n--\n${footer}`,
    html: `<div style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;font-size:15px;line-height:1.5;color:#111">${body
      .split(/\n+/)
      .map((l) => `<p style="margin:0 0 10px">${esc(l)}</p>`)
      .join("")}<p style="margin:18px 0 0;font-size:12px;color:#666">${esc(footer).replace(/\n/g, "<br>")}</p></div>`,
    replyTo: replyAddress(replyToken, replyDomain),
  };
}

/**
 * Sends one message and logs it. Nothing goes to a phone or an email that
 * asked us to stop, nothing goes outside 8am to 8pm, and nothing the
 * assistant wrote goes while the assistant is switched off. When the first
 * way fails (texting not set up, a bad number) the other is tried; when
 * every way fails it throws with the reason.
 */
export async function deliver(
  ctx: ActionCtx,
  threadId: Id<"leadThreads">,
  body: string,
  opts: { by: "agent" | "person"; byName?: string; byUserId?: Id<"users">; channel?: Channel; only?: Channel },
): Promise<Delivered> {
  const now = await ctx.runQuery(internal.leadAgent.threads.context, { threadId });
  if (!now) return { sent: false, why: "The conversation is gone." };
  if (opts.by === "agent" && !now.settings.enabled) return { sent: false, why: "The assistant is switched off." };
  const text = body.trim();
  if (!text) return { sent: false, why: "The message was empty." };
  if (!canSendAt(new Date(), now.settings.timezone)) return { sent: false, why: "Messages only go out from 8am to 8pm." };
  const ways = channelsFor(now, opts.only ?? opts.channel).filter((c) => !opts.only || c === opts.only);
  if (ways.length === 0) {
    const way = opts.only === "sms" ? "by text" : opts.only === "email" ? "by email" : "";
    if (opts.only === "sms" ? now.phoneOptedOut : opts.only === "email" ? now.emailOptedOut : now.phoneOptedOut || now.emailOptedOut || now.thread.status === "opted_out")
      return { sent: false, why: `They asked us to stop${way ? ` writing ${way}` : ""}: nothing can be sent to them.` };
    return { sent: false, why: `There is no way to write to them${way ? ` ${way}` : ""} right now (it is switched off, or they gave no ${opts.only === "sms" ? "number" : opts.only === "email" ? "email" : "number or email"}).` };
  }
  const errors: string[] = [];
  for (const channel of ways) {
    const log = { threadId, channel, by: opts.by, byName: opts.byName, byUserId: opts.byUserId };
    if (channel === "sms") {
      // The first text on a conversation says how to stop, whatever the assistant wrote.
      const firstText = !now.messages.some((m) => m.direction === "out" && m.channel === "sms" && !m.error);
      const sms = firstText && !/\bSTOP\b/.test(text) ? `${text} Reply STOP to opt out.` : text;
      if (simulating()) {
        await ctx.runMutation(internal.leadAgent.threads.logOutbound, { ...log, body: sms, simulated: true });
        return { sent: true, channel };
      }
      const r = await sendSms(now.thread.phone!, sms);
      if (r.status === "sent") {
        await ctx.runMutation(internal.leadAgent.threads.logOutbound, { ...log, body: sms, providerId: r.providerId });
        return { sent: true, channel };
      }
      errors.push(`text: ${r.error ?? r.status}`);
      await ctx.runMutation(internal.leadAgent.threads.logOutbound, { ...log, body: sms, error: r.error ?? r.status });
    } else {
      // The key, sender and reply domain: the deployment's, or the ones the owner saved in the panel.
      const r = await sendEmail([now.thread.email!], emailOf(text, now.thread.replyToken, (await replySetup(ctx)).domain), (await emailAuth(ctx)) ?? undefined);
      if (r.status === "sent") {
        await ctx.runMutation(internal.leadAgent.threads.logOutbound, { ...log, body: text, providerId: r.providerId });
        return { sent: true, channel };
      }
      errors.push(`email: ${r.error ?? r.status}`);
      await ctx.runMutation(internal.leadAgent.threads.logOutbound, { ...log, body: text, error: r.error ?? r.status });
    }
  }
  throw new Error(`Message not sent (${errors.join("; ")})`);
}
