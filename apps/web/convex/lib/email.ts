// Email over plain HTTPS through Resend. No Convex imports, so auth.ts
// (which runs before any of our functions) and tests can use it too.
//
// Environment (set on the Convex deployment, never committed):
//   RESEND_API_KEY   the key
//   RESEND_FROM      the sender, e.g. "Webb Leads <leads@webbleads.com>"

export type SendResult = { status: "sent" | "failed" | "skipped"; error?: string; providerId?: string };

/**
 * Sends one email to the addresses given; "skipped" without a key, "failed" with Resend's reason.
 * `auth`: a key (and sender) to use in place of the deployment's, for the one kept sealed in the app (leadAgent/email.ts).
 */
export async function sendEmail(to: string[], body: { subject: string; text: string; html: string; replyTo?: string }, auth?: { key: string; from?: string }): Promise<SendResult> {
  const key = auth?.key ?? process.env.RESEND_API_KEY;
  const from = auth?.from ?? process.env.RESEND_FROM ?? "Webb Leads <leads@webbleads.com>";
  if (!key) return { status: "skipped", error: "RESEND_API_KEY not set" };
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ from, to, subject: body.subject, text: body.text, html: body.html, ...(body.replyTo ? { reply_to: body.replyTo } : {}) }),
    });
    const data = (await res.json().catch(() => ({}))) as { id?: string; message?: string };
    if (!res.ok) return { status: "failed", error: data.message ?? `Resend ${res.status}` };
    return { status: "sent", providerId: data.id };
  } catch (err) {
    return { status: "failed", error: err instanceof Error ? err.message : String(err) };
  }
}
