// Read only the Gmail threads already attached to actual Outreach sends.
// Inspect metadata first. Never search the mailbox, follow a URL supplied in
// a message, download attachments or send/mark a message as read.
import { isAutoReply, replyText } from "./emailOutreach";

type Part = {
  mimeType?: string;
  filename?: string;
  headers?: { name: string; value: string }[];
  body?: { data?: string; attachmentId?: string };
  parts?: Part[];
};
type Message = { id: string; threadId: string; internalDate: string; labelIds?: string[]; payload?: Part };
export type Anchor = {
  gmailId: string;
  threadId: string;
  to: string;
  subject: string;
  sentAt: string;
};
export const gmailId = (id: string) => /^[a-zA-Z0-9_-]{1,100}$/.test(id);
export class ReconnectGmail extends Error {}

async function read<T>(access: string, path: string, params: URLSearchParams): Promise<T | null> {
  const response = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/" + path + "?" + params, {
    headers: { authorization: "Bearer " + access },
    redirect: "error",
    method: "GET",
  });
  if (response.status === 404) return null; // Deleted from Gmail.
  if (response.status === 401) throw new ReconnectGmail();
  if (!response.ok) {
    if (response.status === 403) {
      const body = await response.json().catch(() => null);
      if (body?.error?.errors?.some((e: { reason?: string }) => e.reason === "insufficientPermissions")) throw new ReconnectGmail();
    }
    throw new Error("Gmail temporarily unavailable");
  }
  return (await response.json()) as T;
}

export async function verifyProfile(access: string, expected: string) {
  const data = await read<{ emailAddress?: string }>(access, "profile", new URLSearchParams({ fields: "emailAddress" }));
  if (data?.emailAddress?.toLowerCase() !== expected) throw new ReconnectGmail();
}

const keys = ["From", "To", "Subject", "Message-ID", "In-Reply-To", "References", "Auto-Submitted", "X-Autoreply", "X-Autorespond", "Precedence"];
function headers(m: Message) {
  const h: Record<string, string> = Object.create(null);
  for (const item of m.payload?.headers ?? []) {
    const key = item.name.toLowerCase();
    if (Object.hasOwn(h, key)) return null;
    h[key] = item.value.trim();
  }
  return h;
}

// Accept one unambiguous RFC mailbox. Display names do not identify people.
function address(value: string | undefined) {
  return /^(?:[^<>@\r\n]*<([^<>@\s,]+@[^<>@\s,]+)>|([^<>@\s,]+@[^<>@\s,]+))$/.exec(value ?? "")?.slice(1).find(Boolean)?.toLowerCase();
}
function decode(data: string) {
  const raw = data.replace(/_/g, "/").replace(/-/g, "+");
  return new TextDecoder().decode(Uint8Array.from(atob(raw + "=".repeat((4 - raw.length % 4) % 4)), (c) => c.charCodeAt(0)));
}
function subject(value?: string) {
  return (value ?? "")
    .replace(/=\?utf-8\?B\?([A-Za-z0-9+/=]+)\?=/gi, (_, data: string) => decode(data))
    .replace(/^(?:\s*re\s*:\s*)+/i, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function visible(m: Message, threadId: string) {
  return gmailId(m.id) && m.threadId === threadId && Array.isArray(m.labelIds) &&
    !m.labelIds.some((label) => ["SPAM", "TRASH", "DRAFT"].includes(label));
}

// Confirm the provider's own sent copy and its actual Message-ID. Google may
// have replaced the requested Message-ID when accepting the original message.
export async function candidates(access: string, sent: Anchor, email: string, since: string) {
  if (!gmailId(sent.threadId)) return [];
  const params = new URLSearchParams({ format: "metadata" });
  for (const key of keys) params.append("metadataHeaders", key);
  const thread = await read<{ id: string; messages: Message[] }>(access, "threads/" + sent.threadId, params);
  if (!thread || thread.id !== sent.threadId) return [];
  const origin = thread.messages.find((m) => m.id === sent.gmailId && visible(m, sent.threadId) && m.labelIds?.includes("SENT"));
  if (!origin) return [];
  const original = headers(origin);
  const title = subject(sent.subject);
  if (!original || !title || subject(original.subject) !== title || address(original.from) !== email || address(original.to) !== sent.to) return [];
  const cutoff = Math.max(Date.parse(sent.sentAt), Date.parse(since), Number(origin.internalDate));
  const linked = original["message-id"];
  const eligible = [];
  for (const m of thread.messages) {
    if (!visible(m, sent.threadId) || m.labelIds?.includes("SENT")) continue;
    const time = Number(m.internalDate);
    if (!(time >= cutoff && time <= Date.now())) continue;
    const h = headers(m);
    if (!h || address(h.from) !== sent.to || address(h.to) !== email || isAutoReply(h.subject, h)) continue;
    if (subject(h.subject) !== title) continue;
    const refs = [h["in-reply-to"], h.references].filter(Boolean).join(" ");
    if (refs ? !linked || !refs.split(/\s+/).includes(linked) : !/^re\s*:/i.test(h.subject ?? "")) continue;
    eligible.push({ id: m.id, at: new Date(time).toISOString() });
  }
  return eligible.sort((a, b) => a.at.localeCompare(b.at));
}

function textPart(part: Part, mime: string, depth = 0): string | undefined {
  if (depth > 4 || part.filename || part.body?.attachmentId) return;
  if (part.mimeType === mime && part.body?.data) return decode(part.body.data.slice(0, 64000));
  if (!part.mimeType?.startsWith("multipart/")) return;
  for (const child of part.parts ?? []) {
    const found = textPart(child, mime, depth + 1);
    if (found?.trim()) return found;
  }
}

export async function readReply(access: string, threadId: string, reply: { id: string; at: string }) {
  if (!gmailId(reply.id)) return;
  const params = new URLSearchParams({ format: "full", fields: "id,threadId,internalDate,labelIds,payload(mimeType,filename,body,parts)" });
  const m = await read<Message>(access, "messages/" + reply.id, params);
  if (!m || m.id !== reply.id || !visible(m, threadId) || m.labelIds?.includes("SENT") ||
      Number(m.internalDate) !== Date.parse(reply.at) || !m.payload) return;
  const text = textPart(m.payload, "text/plain") ?? textPart(m.payload, "text/html")
    ?.split(/<blockquote\b|<div\b[^>]*\bgmail_quote\b/i)[0]
    .replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\b[^>]*>|<\/(?:div|p)>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&(?:apos|#39);/gi, "'")
    .replace(/&amp;/gi, "&");
  return replyText(text ?? "") || "(Reply without readable text. Review it in Gmail.)";
}
