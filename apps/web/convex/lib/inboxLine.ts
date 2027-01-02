// Dedicated inbound line. Configure the number with Voice = POST /outreach/inbox/voice,
// Messaging = POST /outreach/inbox/sms, both on OUTREACH_INBOX_BASE_URL (public HTTPS
// origin, no path). Dial supplies its own action URL. No sender or assistant fallback.
import type { HttpRouter } from "convex/server";
import { internal } from "../_generated/api";
import { open } from "./secretBox";
import { httpAction } from "../_generated/server";
import { twilioSignatureOk } from "./sms";
import { requestsStop } from "./inboxPlan";

const paths = {
  voice: "/outreach/inbox/voice",
  status: "/outreach/inbox/voice/status",
  sms: "/outreach/inbox/sms",
};
const US_LOCAL = /^\+1432[2-9]\d{6}$/;
const US_DESTINATION = /^\+1[2-9]\d{2}[2-9]\d{6}$/;
const E164 = /^\+[1-9]\d{7,14}$/;
const HIDDEN_CALLER = /^(anonymous|restricted|private|unknown|unavailable|blocked)$/i;
const FINAL = new Set(["completed", "busy", "no-answer", "failed", "canceled"]);

function configuration() {
  const organizationId = process.env.OUTREACH_INBOX_ORG_ID;
  const number = process.env.OUTREACH_INBOX_NUMBER;
  const forwardTo = process.env.OUTREACH_INBOX_FORWARD_TO;
  const accountSid = process.env.OUTREACH_INBOX_ACCOUNT_SID;
  const token = process.env.OUTREACH_INBOX_AUTH_TOKEN;
  const origin = process.env.OUTREACH_INBOX_BASE_URL?.replace(/\/$/, "");
  if (
    !organizationId ||
    !number ||
    !US_LOCAL.test(number) ||
    !forwardTo ||
    !US_DESTINATION.test(forwardTo) ||
    number === forwardTo ||
    !accountSid ||
    !/^AC[0-9a-f]{32}$/i.test(accountSid) ||
    !token?.trim() ||
    !origin
  )
    return null;
  // Don't claim or forward through either of the existing app numbers.
  if ([process.env.TWILIO_FROM, process.env.RECRUIT_TWILIO_FROM].some((n) => n === number || n === forwardTo)) return null;
  try {
    const url = new URL(origin);
    if (url.protocol !== "https:" || url.origin !== origin || !/^[a-z0-9.-]+$/.test(url.hostname)) return null;
  } catch {
    return null;
  }
  return { organizationId, number, forwardTo, accountSid, token, origin };
}

export const lineConfigured = (organizationId?: string): boolean => {
  const line = configuration();
  return !!line && (organizationId === undefined || line.organizationId === organizationId);
};

function inbound(kind: keyof typeof paths, p: Record<string, string>) {
  if (kind === "sms") {
    if (
      !E164.test(p.From) ||
      !/^(SM|MM)[a-f0-9]{32}$/i.test(p.MessageSid) ||
      (p.SmsStatus && p.SmsStatus !== "received") ||
      (p.MessageStatus && p.MessageStatus !== "received")
    )
      return;
    const body = p.Body?.trim() || (Number(p.NumMedia) > 0 ? "Media received. Attachment not imported." : "");
    if (!body || body.length > 5000) return;
    const stop = p.OptOutType?.toUpperCase() === "STOP" || requestsStop(body);
    return { phone: p.From, providerId: p.MessageSid, channel: "text" as const, body, status: stop ? "stopped" : "received", stop };
  }

  if (p.Direction !== "inbound" || !/^CA[a-f0-9]{32}$/i.test(p.CallSid) || (!E164.test(p.From) && !HIDDEN_CALLER.test(p.From))) return;
  // The Dial action carries the original inbound CallSid. Never count the forwarded leg as a second call.
  const status = kind === "voice" ? "ringing" : p.DialCallStatus;
  if (kind === "voice" && (p.CallStatus !== "ringing" || p.DialCallStatus)) return;
  if (kind === "status" && !FINAL.has(status)) return;
  return {
    phone: E164.test(p.From) ? p.From : "",
    providerId: p.CallSid,
    channel: "call" as const,
    body: status === "ringing" ? "Incoming call" : "Forwarded call · " + status.replace("-", " "),
    status,
    stop: false,
  };
}

const xml = (contents = "") =>
  new Response("<Response>" + contents + "</Response>", {
    headers: { "content-type": "text/xml; charset=utf-8", "cache-control": "no-store" },
  });

export function addInboxLineRoutes(http: HttpRouter) {
  for (const kind of ["voice", "status", "sms"] as const) {
    const path = paths[kind];
    http.route({
      path,
      method: "POST",
      handler: httpAction(async (ctx, request): Promise<Response> => {
        const fixed = configuration();
        const managed = !fixed && process.env.OUTREACH_INBOX_ORG_ID ? await ctx.runQuery(internal.inboxIntake.line, {}) : null;
        const line = fixed ?? managed;
        if (!line) return new Response(null, { status: 503 });
        if (new URL(request.url).search || !/^application\/x-www-form-urlencoded(?:;|$)/i.test(request.headers.get("content-type") ?? "")) {
          return new Response(null, { status: 400 });
        }
        const raw = await request.text();
        if (raw.length > 65536) return new Response(null, { status: 413 });
        const fields: Record<string, string> = Object.create(null);
        for (const [key, value] of new URLSearchParams(raw)) {
          if (key in fields) return new Response(null, { status: 400 });
          fields[key] = value;
        }
        if (fields.AccountSid !== line.accountSid || fields.To !== line.number ||
            fields.From === line.number || (kind === "voice" && fields.From === line.forwardTo)) {
          return new Response(null, { status: 403 });
        }
        const token = fixed ? fixed.token : managed && await open(managed.tokenEnc).catch(() => null);
        if (!token || !(await twilioSignatureOk(token, line.origin + path, fields, request.headers.get("x-twilio-signature")))) {
          return new Response(null, { status: 403 });
        }
        const event = inbound(kind, fields);
        if (!event) return new Response(null, { status: 400 });
        const ok = await ctx.runMutation(internal.inboxIntake.receive, {
          organizationId: line.organizationId, ...(managed && { connectionId: managed.connectionId }), ...event,
        });
        if (!ok) return new Response(null, { status: 403 });

        // Only signed initial voice calls can produce Dial. Destination and callback
        // are fixed by configuration, never by a caller. No recording or SMS replies.
        if (kind !== "voice") return xml();
        return xml(
          '<Dial action="' +
            line.origin +
            paths.status +
            '" method="POST" timeout="25" answerOnBridge="true">' +
            line.forwardTo +
            "</Dial>",
        );
      }),
    });
  }
}
