// Asking the counties for their records, from the app (Ops → Sources). Staff read the email over and send it; the
// office answers to an address of its own (r-<token>@REPLY_DOMAIN), so its files come straight in to be checked
// (recordFiles.ts). Nothing is sent without a tap, except the same ask three months on where staff switched that on.
// When the app can't receive email yet, the answer goes to the person who asked, who picks the file in Ops.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { action, internalAction, internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { siteUrl } from "./delivery";
import { emailAuth, replySetup } from "./leadAgent/email";
import { fail, isStaff, nowIso, requireStaff } from "./lib/access";
import { sendEmail } from "./lib/email";
import { isAutoReply, replyAddress, replyText } from "./lib/emailOutreach";
import { randomToken } from "./lib/oauth";
import { OFFICES, REPEAT_MONTHS, fromOffice, isEmail, officeOf } from "./lib/recordOffices";

const DAY_MS = 24 * 60 * 60 * 1000;
/** The biggest attachment taken (lib/sheet.ts reads no more). */
const MAX_ATTACHMENT = 20 * 1024 * 1024;
const MAX_FILES = 10;
/** Texas gives an office 10 business days to answer: after this it's late. */
const LATE_DAYS = 15;
/** A send or a fetch that never said how it ended. */
const STUCK_MS = 15 * 60 * 1000;

const latest = (ctx: QueryCtx | MutationCtx, office: string) => ctx.db.query("recordRequests").withIndex("by_office", (q) => q.eq("office", office)).order("desc").first();

/** Every office, with the last time it was asked and what came back. */
export const offices = query({
  args: {},
  handler: async (ctx) => {
    const user = await requireStaff(ctx);
    const now = Date.now();
    let last: Doc<"recordRequests"> | null = null;
    const rows = [];
    for (const o of OFFICES) {
      const r = await latest(ctx, o.key);
      if (r && (!last || r.createdAt > last.createdAt)) last = r;
      const replies = r ? await ctx.db.query("recordReplies").withIndex("by_request", (q) => q.eq("requestId", r._id)).order("desc").take(5) : [];
      rows.push({
        key: o.key,
        ...(r
          ? {
              asked: {
                id: r._id, email: r.email, subject: r.subject, body: r.body, repeat: r.repeat, repliesHere: r.repliesHere ?? false,
                // Sent or not: it stopped half way, so nobody can say.
                status: r.status === "sending" && now - Date.parse(r.createdAt) > STUCK_MS ? ("unsure" as const) : r.status,
                error: r.error, sentAt: r.sentAt, answeredAt: r.answeredAt, wroteBackAt: r.wroteBackAt,
                late: Boolean(r.sentAt && !r.answeredAt && now - Date.parse(r.sentAt) > LATE_DAYS * DAY_MS),
                replies: replies.map((m) => ({
                  id: m._id, from: m.from, subject: m.subject, text: m.text, trusted: m.trusted, auto: m.auto, receivedAt: m.receivedAt, files: m.files, error: m.error,
                  stuck: m.status === "failed" || (m.status === "loading" && now - Date.parse(m.receivedAt) > STUCK_MS),
                })),
              },
            }
          : {}),
      });
    }
    return { offices: rows, signature: { name: last?.name ?? user.name ?? "", phone: last?.phone ?? "" } };
  },
});

/** Writes the ask down before anything is sent, so two taps are one email. */
export const begin = internalMutation({
  args: { office: v.string(), email: v.string(), name: v.string(), phone: v.string(), subject: v.string(), body: v.string(), repeat: v.boolean() },
  handler: async (ctx, a) => {
    const user = await requireStaff(ctx);
    if (!officeOf(a.office)) fail("NOT_FOUND", "That office isn't one the app asks");
    const said = { ...a, email: a.email.trim(), name: a.name.trim(), phone: a.phone.trim(), subject: a.subject.replace(/\s+/g, " ").trim(), body: a.body.trim() };
    if (!isEmail(said.email)) fail("INVALID", "Add the office's email address first");
    if (!said.name || !said.phone) fail("INVALID", "Add your name and phone, so the office knows who is asking");
    if (!said.subject || !said.body) fail("INVALID", "The email is empty");
    if (said.subject.length > 200 || said.body.length > 8000) fail("INVALID", "The email is too long");
    const had = await latest(ctx, a.office);
    if (had && had.status !== "failed" && Date.now() - Date.parse(had.createdAt) < DAY_MS) fail("INVALID", "You already asked this office today");
    return await ctx.db.insert("recordRequests", { ...said, status: "sending", replyToken: randomToken(16), askedBy: user._id, createdAt: nowIso() });
  },
});

export const toSend = internalQuery({
  args: { id: v.id("recordRequests") },
  handler: async (ctx, { id }) => {
    const r = await ctx.db.get(id);
    if (!r) return null;
    const asker = await ctx.db.get(r.askedBy);
    return { ...r, askerEmail: asker && isStaff(asker) ? asker.email : undefined };
  },
});

export const sent = internalMutation({
  args: { id: v.id("recordRequests"), error: v.optional(v.string()), repliesHere: v.optional(v.boolean()) },
  handler: async (ctx, { id, error, repliesHere }) => {
    await ctx.db.patch(id, error ? { status: "failed", error: error.slice(0, 300) } : { status: "sent", sentAt: nowIso(), repliesHere });
  },
});

/** Sends an ask that was written down. Only one still marked "sending" goes, and it's never tried twice. */
export const deliver = internalAction({
  args: { id: v.id("recordRequests") },
  handler: async (ctx, { id }): Promise<{ ok: boolean; error?: string }> => {
    const r = await ctx.runQuery(internal.recordRequests.toSend, { id });
    if (!r || r.status !== "sending") return { ok: false, error: "That request was already handled" };
    const { domain, secret } = await replySetup(ctx);
    const here = domain && secret ? replyAddress(r.replyToken, domain) : undefined;
    const replyTo = here ?? r.askerEmail;
    let error = replyTo ? undefined : "There is no address for the office to answer to";
    if (!error) error = failure(await sendEmail([r.email], { subject: r.subject, ...asMail(r.body), replyTo }));
    await ctx.runMutation(internal.recordRequests.sent, { id, error, repliesHere: Boolean(here) });
    return { ok: !error, ...(error ? { error } : {}) };
  },
});

const failure = (r: { status: string; error?: string }) =>
  r.status === "sent" ? undefined : r.status === "skipped" ? "Email isn't set up on the app yet" : (r.error ?? "The email service didn't take it");
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const asMail = (text: string) => ({ text, html: `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;white-space:pre-wrap">${esc(text)}</div>` });

/** "Send": the ask as staff read it over, to the office. */
export const send = action({
  args: { office: v.string(), email: v.string(), name: v.string(), phone: v.string(), subject: v.string(), body: v.string(), repeat: v.boolean() },
  handler: async (ctx, a): Promise<{ ok: boolean; error?: string }> => {
    const id = await ctx.runMutation(internal.recordRequests.begin, a);
    return await ctx.runAction(internal.recordRequests.deliver, { id });
  },
});

export const setRepeat = mutation({
  args: { id: v.id("recordRequests"), repeat: v.boolean() },
  handler: async (ctx, { id, repeat }) => {
    await requireStaff(ctx);
    const r = await ctx.db.get(id);
    if (!r) fail("NOT_FOUND", "That request isn't here");
    await ctx.db.patch(id, { repeat });
  },
});

/**
 * Daily (crons.ts): the offices whose last ask is three months old are asked again, where staff switched that on. An
 * office that never answered isn't asked again, and one failed send stops it, until staff send one themselves.
 */
export const repeatDue = internalMutation({
  args: {},
  handler: async (ctx) => {
    let asked = 0;
    for (const o of OFFICES) {
      const r = await latest(ctx, o.key);
      if (!r?.repeat || r.status !== "sent" || !r.sentAt || !r.answeredAt) continue;
      const next = new Date(r.sentAt);
      next.setUTCMonth(next.getUTCMonth() + REPEAT_MONTHS);
      if (next.getTime() > Date.now()) continue;
      const asker = await ctx.db.get(r.askedBy);
      if (!asker || !isStaff(asker)) continue;
      const { office, email, name, phone, subject, body, askedBy } = r;
      const id = await ctx.db.insert("recordRequests", { office, email, name, phone, subject, body, askedBy, repeat: true, status: "sending", replyToken: randomToken(16), createdAt: nowIso() });
      await ctx.scheduler.runAfter(0, internal.recordRequests.deliver, { id });
      asked++;
    }
    return { asked };
  },
});

export const startReply = internalMutation({
  args: { id: v.id("recordRequests") },
  handler: async (ctx, { id }) => {
    await requireStaff(ctx);
    const r = await ctx.db.get(id);
    if (!r || r.status !== "sent") fail("NOT_FOUND", "That request isn't here");
    if (r.wroteBackAt && Date.now() - Date.parse(r.wroteBackAt) < 60_000) fail("INVALID", "You just wrote to them");
    await ctx.db.patch(id, { wroteBackAt: nowIso() });
    return { had: r.wroteBackAt };
  },
});
export const replyFailed = internalMutation({
  args: { id: v.id("recordRequests"), had: v.optional(v.string()) },
  handler: async (ctx, { id, had }) => ctx.db.patch(id, { wroteBackAt: had }),
});

/** Writes back to the office that was asked, on the same request, so its next answer comes here too. */
export const writeBack = action({
  args: { id: v.id("recordRequests"), text: v.string() },
  handler: async (ctx, { id, text }): Promise<{ ok: boolean; error?: string }> => {
    if (!text.trim() || text.length > 8000) fail("INVALID", "Write what to say to them");
    const { had } = await ctx.runMutation(internal.recordRequests.startReply, { id });
    const r = (await ctx.runQuery(internal.recordRequests.toSend, { id }))!;
    const { domain, secret } = await replySetup(ctx);
    const replyTo = (domain && secret ? replyAddress(r.replyToken, domain) : undefined) ?? r.askerEmail;
    const error = failure(await sendEmail([r.email], { subject: `Re: ${r.subject}`, ...asMail(text.trim()), replyTo }));
    if (error) await ctx.runMutation(internal.recordRequests.replyFailed, { id, had });
    return { ok: !error, ...(error ? { error } : {}) };
  },
});

// ---- What comes back ----

/** An email to a request's own address (lib/emailRoutes.ts). The same email told twice is one. */
export const arrived = internalMutation({
  args: { token: v.string(), emailId: v.string(), from: v.string(), subject: v.string(), text: v.string(), headers: v.optional(v.record(v.string(), v.string())), checks: v.optional(v.any()) },
  handler: async (ctx, a) => {
    const request = await ctx.db.query("recordRequests").withIndex("by_token", (q) => q.eq("replyToken", a.token)).unique();
    if (!request) return { known: false };
    if (await ctx.db.query("recordReplies").withIndex("by_email_id", (q) => q.eq("emailId", a.emailId)).first()) return { known: true };
    const replyId = await ctx.db.insert("recordReplies", {
      requestId: request._id, emailId: a.emailId, from: a.from.slice(0, 200), subject: a.subject.slice(0, 200), text: replyText(a.text),
      trusted: fromOffice(a.from, request.email, officeOf(request.office), a.checks), auto: isAutoReply(a.subject, a.headers), receivedAt: nowIso(), status: "loading", files: 0,
    });
    await ctx.scheduler.runAfter(0, internal.recordRequests.takeFiles, { replyId });
    return { known: true };
  },
});

export const replyOf = internalQuery({
  args: { replyId: v.id("recordReplies") },
  handler: async (ctx, { replyId }) => {
    const reply = await ctx.db.get(replyId);
    const request = reply && (await ctx.db.get(reply.requestId));
    if (!reply || !request) return null;
    const asker = await ctx.db.get(request.askedBy);
    return { emailId: reply.emailId, trusted: reply.trusted, auto: reply.auto, status: reply.status, office: request.office, tell: asker && isStaff(asker) ? asker.email : undefined };
  },
});

export const replyDone = internalMutation({
  args: { replyId: v.id("recordReplies"), files: v.number(), error: v.optional(v.string()), failed: v.optional(v.boolean()) },
  handler: async (ctx, { replyId, files, error, failed }) => {
    const reply = await ctx.db.get(replyId);
    if (!reply) return;
    await ctx.db.patch(replyId, { status: failed ? "failed" : "done", files, error });
    if (files && reply.trusted) await ctx.db.patch(reply.requestId, { answeredAt: nowIso() });
  },
});

type Attachment = { id: string; filename?: string | null; size?: number; content_type?: string; content_disposition?: string; download_url: string };
/** A logo in a signature, a calendar or contact card: not a list. */
const isList = (a: Attachment) => !/^(image\/|text\/(calendar|x-?vcard|html)|application\/(pkcs7|pgp|x-pkcs7))/i.test(a.content_type ?? "") && !/\.(png|jpe?g|gif|vcf|ics|p7s|html?)$/i.test(a.filename ?? "");

/** An answer's files, kept as they came and set to be checked (recordFilesRun.ts); then whoever asked is told. */
export const takeFiles = internalAction({
  args: { replyId: v.id("recordReplies") },
  handler: async (ctx, { replyId }): Promise<void> => {
    const reply = await ctx.runQuery(internal.recordRequests.replyOf, { replyId });
    if (!reply || reply.status !== "loading") return;
    let files = 0;
    const missed: string[] = [];
    try {
      const auth = { authorization: `Bearer ${(await emailAuth(ctx))?.key ?? ""}` };
      const res = await fetch(`https://api.resend.com/emails/receiving/${reply.emailId}/attachments?limit=100`, { headers: auth });
      if (!res.ok) throw new Error(`the email service answered ${res.status}`);
      const all = ((await res.json()) as { data?: Attachment[] }).data ?? [];
      const lists = all.filter(isList);
      for (const a of lists.slice(0, MAX_FILES)) {
        const name = (a.filename || "file").slice(0, 120);
        if ((a.size ?? 0) > MAX_ATTACHMENT) {
          missed.push(`${name} is too big`);
          continue;
        }
        const got = await fetch(a.download_url);
        if (!got.ok) throw new Error(`${name} couldn't be fetched`);
        const blob = await got.blob();
        if (blob.size > MAX_ATTACHMENT) {
          missed.push(`${name} is too big`);
          continue;
        }
        const originalId = await ctx.storage.store(blob);
        await ctx.runMutation(internal.recordFiles.fromReply, { replyId, attachmentId: a.id, name, originalId });
        files++;
      }
      if (lists.length > MAX_FILES) missed.push(`${lists.length - MAX_FILES} more files weren't taken`);
    } catch (err) {
      await ctx.runMutation(internal.recordRequests.replyDone, { replyId, files, failed: true, error: `The files couldn't be brought in: ${err instanceof Error ? err.message : "server error"}` });
      return;
    }
    await ctx.runMutation(internal.recordRequests.replyDone, { replyId, files, ...(missed.length ? { error: missed.join(". ") } : {}) });
    // Only that something came: never what's in it.
    if (!reply.auto && reply.tell) {
      const o = officeOf(reply.office);
      const what = files ? `A list came in from ${o?.office}` : `${o?.office} wrote back`;
      const line = files ? "Open the app to check it. Nothing is saved to your lists until you say so." : "There is no file with it. Open the app to read what they said.";
      await sendEmail([reply.tell], { subject: what, ...asMail(`${what}: ${o?.county} · ${o?.label}.\n\n${line}\n\n${siteUrl()}/ops?tab=sources`) });
    }
  },
});

/** Brings a reply's files in again after it failed. */
export const retryReply = mutation({
  args: { replyId: v.id("recordReplies") },
  handler: async (ctx, { replyId }) => {
    await requireStaff(ctx);
    const r = await ctx.db.get(replyId);
    if (!r || r.status === "done") fail("NOT_FOUND", "There is nothing to try again");
    await ctx.db.patch(replyId, { status: "loading", error: undefined, receivedAt: nowIso() });
    await ctx.scheduler.runAfter(0, internal.recordRequests.takeFiles, { replyId });
  },
});
