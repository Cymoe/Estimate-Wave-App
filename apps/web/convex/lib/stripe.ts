// Stripe over plain HTTPS: Checkout sessions and webhook signatures. No SDK
// (Convex's default runtime isn't Node) and no Convex imports, so tests can
// use the same helpers to sign what they send.

export interface CheckoutInput {
  amountCents: number;
  bonusCents: number;
  companyName: string;
  token: string;
  organizationId: string;
  requestId: string;
  successUrl: string;
  cancelUrl: string;
}

const dollars = (cents: number) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 0 })}`;

/** Opens a Stripe Checkout session for one lead-balance top-up and returns where to send the payer. */
export async function createCheckoutSession(
  secretKey: string,
  input: CheckoutInput,
  fetchImpl: typeof fetch = fetch,
  bank = true,
): Promise<{ id: string; url: string }> {
  const params = new URLSearchParams();
  // Card, or a US bank account (ACH): 0.8% capped at $5, against 2.9% + 30c by card. A bank payment clears in a few
  // business days (checkout.session.async_payment_succeeded), then lands like any other.
  params.append("payment_method_types[]", "card");
  if (bank) params.append("payment_method_types[]", "us_bank_account");
  params.set("mode", "payment");
  params.set("line_items[0][quantity]", "1");
  params.set("line_items[0][price_data][currency]", "usd");
  params.set("line_items[0][price_data][unit_amount]", String(input.amountCents));
  params.set("line_items[0][price_data][product_data][name]", `Webb Leads balance for ${input.companyName}`);
  if (input.bonusCents > 0) {
    params.set(
      "line_items[0][price_data][product_data][description]",
      `${dollars(input.amountCents)} loaded plus a ${dollars(input.bonusCents)} bonus`,
    );
  }
  params.set("success_url", input.successUrl);
  params.set("cancel_url", input.cancelUrl);
  params.set("client_reference_id", input.token);
  params.set("metadata[fundingRequestId]", input.requestId);
  params.set("metadata[organizationId]", input.organizationId);
  params.set("metadata[bonusCents]", String(input.bonusCents));
  const res = await fetchImpl("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    headers: { authorization: `Bearer ${secretKey}`, "content-type": "application/x-www-form-urlencoded" },
    body: params.toString(),
  });
  const body = (await res.json().catch(() => ({}))) as { id?: string; url?: string; error?: { message?: string } };
  // ACH not switched on for this Stripe account: card only, rather than no checkout at all.
  if (!res.ok && bank && /us_bank_account/i.test(body.error?.message ?? "")) return createCheckoutSession(secretKey, input, fetchImpl, false);
  if (!res.ok || !body.id || !body.url) throw new Error(body.error?.message ?? `Stripe answered ${res.status}`);
  return { id: body.id, url: body.url };
}

const encoder = new TextEncoder();

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return [...new Uint8Array(signature)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function sameString(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** What Stripe puts in the `stripe-signature` header for this body at this second (tests sign with it). */
export async function signStripePayload(secret: string, timestampSec: number, rawBody: string): Promise<string> {
  return `t=${timestampSec},v1=${await hmacHex(secret, `${timestampSec}.${rawBody}`)}`;
}

/** True when the header was signed with our webhook secret for exactly this body, within the last five minutes. */
export async function verifyStripeSignature(
  secret: string,
  header: string | null,
  rawBody: string,
  nowMs = Date.now(),
  toleranceSec = 300,
): Promise<boolean> {
  if (!header) return false;
  let timestamp: string | undefined;
  const signatures: string[] = [];
  for (const part of header.split(",")) {
    const [k, v] = part.trim().split("=");
    if (k === "t") timestamp = v;
    if (k === "v1" && v) signatures.push(v);
  }
  if (!timestamp || signatures.length === 0) return false;
  if (Math.abs(nowMs / 1000 - Number(timestamp)) > toleranceSec) return false;
  const expected = await hmacHex(secret, `${timestamp}.${rawBody}`);
  return signatures.some((s) => sameString(s, expected));
}

export interface SubscriptionCheckoutInput {
  monthlyCents: number;
  productName: string;
  customerEmail?: string;
  metadata: Record<string, string>;
  successUrl: string;
  cancelUrl: string;
}

/** Opens a Stripe Checkout session for a monthly subscription (a recruiting retainer) and returns where to send the payer. */
export async function createSubscriptionCheckout(
  secretKey: string,
  input: SubscriptionCheckoutInput,
  fetchImpl: typeof fetch = fetch,
): Promise<{ id: string; url: string }> {
  const params = new URLSearchParams();
  params.set("mode", "subscription");
  params.set("line_items[0][quantity]", "1");
  params.set("line_items[0][price_data][currency]", "usd");
  params.set("line_items[0][price_data][unit_amount]", String(input.monthlyCents));
  params.set("line_items[0][price_data][recurring][interval]", "month");
  params.set("line_items[0][price_data][product_data][name]", input.productName);
  if (input.customerEmail) params.set("customer_email", input.customerEmail);
  for (const [k, val] of Object.entries(input.metadata)) {
    params.set(`metadata[${k}]`, val);
    // On the subscription too, so its invoices can be traced back without the session.
    params.set(`subscription_data[metadata][${k}]`, val);
  }
  params.set("success_url", input.successUrl);
  params.set("cancel_url", input.cancelUrl);
  const res = await fetchImpl("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    headers: { authorization: `Bearer ${secretKey}`, "content-type": "application/x-www-form-urlencoded" },
    body: params.toString(),
  });
  const body = (await res.json().catch(() => ({}))) as { id?: string; url?: string; error?: { message?: string } };
  if (!res.ok || !body.id || !body.url) throw new Error(body.error?.message ?? `Stripe answered ${res.status}`);
  return { id: body.id, url: body.url };
}

/** A one-off charge on a customer, picked up by their next subscription invoice. */
export async function createInvoiceItem(
  secretKey: string,
  input: { customer: string; amountCents: number; description: string; metadata?: Record<string, string> },
  fetchImpl: typeof fetch = fetch,
): Promise<{ id: string }> {
  const params = new URLSearchParams({ customer: input.customer, amount: String(input.amountCents), currency: "usd", description: input.description });
  for (const [k, val] of Object.entries(input.metadata ?? {})) params.set(`metadata[${k}]`, val);
  const res = await fetchImpl("https://api.stripe.com/v1/invoiceitems", {
    method: "POST",
    headers: { authorization: `Bearer ${secretKey}`, "content-type": "application/x-www-form-urlencoded" },
    body: params.toString(),
  });
  const body = (await res.json().catch(() => ({}))) as { id?: string; error?: { message?: string } };
  if (!res.ok || !body.id) throw new Error(body.error?.message ?? `Stripe answered ${res.status}`);
  return { id: body.id };
}

/** Takes back a one-off charge that hasn't been invoiced yet. */
export async function deleteInvoiceItem(secretKey: string, id: string, fetchImpl: typeof fetch = fetch): Promise<void> {
  const res = await fetchImpl(`https://api.stripe.com/v1/invoiceitems/${encodeURIComponent(id)}`, { method: "DELETE", headers: { authorization: `Bearer ${secretKey}` } });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
    throw new Error(body.error?.message ?? `Stripe answered ${res.status}`);
  }
}
