import { afterEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { setup, signUp } from "./test.setup";

const MAILBOX = btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, i) => i + 1)));
const DAY = 24 * 60 * 60 * 1000;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();

const form = { companyName: "Basin Paint Co.", contactName: "Ana Ruiz", email: "ana@basinpaint.example", phone: "432-555-0199", trades: ["painting"], county: "Midland" };

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

type Call = { url: string; init?: RequestInit; body?: Record<string, unknown> | string };

/** fetch, answered per host: Resend, Stripe and Twilio. Every call is kept. */
function fakeFetch(calls: Call[], stripe: (url: string, init?: RequestInit) => Record<string, unknown> = () => ({})) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const raw = init?.body as string | undefined;
      let body: Call["body"] = raw;
      try {
        body = raw ? JSON.parse(raw) : undefined;
      } catch {
        /* form-encoded */
      }
      calls.push({ url, init, body });
      const answer = url.includes("api.stripe.com") ? stripe(url, init) : url.includes("twilio.com") ? { sid: "SM1" } : { id: "em_1" };
      return { ok: true, status: 200, json: async () => answer, text: async () => JSON.stringify(answer) };
    }),
  );
}

async function world() {
  const t = setup();
  const owner = await signUp(t, "owner@webbleads.example", { role: "super_admin" });
  await t.run(async (ctx) => {
    const now = new Date().toISOString();
    await ctx.db.insert("industries", { slug: "painting", name: "Painting", display_order: 1, is_active: true, created_at: now, updated_at: now });
  });
  const { id } = (await t.mutation(api.applications.submit, form)) as { id: Id<"companyApplications"> };
  return { t, owner, id };
}

/** Ana signs in: her account joins the company (as claimInvites does). */
const signIn = (t: ReturnType<typeof setup>, organizationId: Id<"organizations">, at = new Date().toISOString()) =>
  t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", { email: form.email, name: "Ana" });
    await ctx.db.insert("memberships", { organizationId, userId, role: "owner", createdAt: at });
    return userId;
  });

const fund = (t: ReturnType<typeof setup>, organizationId: Id<"organizations">, createdBy: Id<"users">, at = new Date().toISOString()) =>
  t.run((ctx) => ctx.db.insert("walletTransactions", { organizationId, type: "top_up", amountCents: 500000, balanceAfterCents: 500000, createdBy, createdAt: at }));

describe("approval", () => {
  test("with Stripe on, the approval email carries the sign-in link and the company's own pay link, and says how leads arrive", async () => {
    const { t, owner, id } = await world();
    const calls: Call[] = [];
    fakeFetch(calls);
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("SITE_URL", "https://app.example");
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_abc");
    vi.useFakeTimers();
    const { organizationId } = await owner.as.mutation(api.applications.approve, { id });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const email = calls.map((c) => c.body as { subject?: string; text?: string; html?: string }).find((b) => b?.subject === "Basin Paint Co. is approved on Webb Leads")!;
    const token = await t.run(async (ctx) => (await ctx.db.query("fundingRequests").collect()).find((r) => r.organizationId === organizationId)!.token);
    expect(email.text).toMatch(/Sign in: https:\/\/app\.example\/enter\?t=[\w-]+&next=%2Fleads/);
    expect(email.text).not.toContain("Sign in: https://app.example/lead-buyers?next=%2Fleads");
    expect(email.text).toContain(`Load your balance: https://app.example/fund/${token}`);
    expect(email.text).toContain("$5,000, $7,500 (+$375 bonus), $10,000 (+$1,000 bonus)");
    expect(email.text).toContain("it is emailed to you right away");
    expect(email.html).toContain("Load your balance</a>");
    // The link works for that company and takes real money.
    expect(await t.query(api.funding.get, { token })).toMatchObject({ companyName: "Basin Paint Co.", paymentsOff: false, playMoney: false });
  });

  test("a decline tells the applicant politely unless unticked", async () => {
    const { t, owner, id } = await world();
    const calls: Call[] = [];
    fakeFetch(calls);
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.useFakeTimers();
    await owner.as.mutation(api.applications.decline, { id });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const no = calls.map((c) => c.body as { subject?: string; text?: string; to?: string[] }).find((b) => b?.subject === "Your Webb Leads application")!;
    expect(no.to).toEqual([form.email]);
    expect(no.text).toContain("We can't take Basin Paint Co. on in Midland County right now.");
  });

  test("each waiting application shows its county and trade's supply", async () => {
    const { owner } = await world();
    const [row] = await owner.as.query(api.applications.list, {});
    expect(row.supply).toEqual([{ trade: "painting", tradeName: "Painting", sold30: 0, forSale: 0, fundedBidders: 0, topBidCents: null }]);
  });
});

describe("the funnel", () => {
  test("counts each step for the companies that applied, and lists who is stuck, how long, with their phone", async () => {
    const { t, owner, id } = await world();
    await t.mutation(api.applications.submit, { ...form, companyName: "Waiting Co", email: "w@example.com", phone: "4325550111" });
    const { organizationId } = await owner.as.mutation(api.applications.approve, { id });
    await t.run((ctx) => ctx.db.patch(id, { decidedAt: ago(3) }));
    let [d30] = await owner.as.query(api.funnel.counts, {});
    expect(d30).toMatchObject({ applied: 2, waiting: 1, approved: 1, signedIn: 0, funded: 0, firstLead: 0 });
    expect(await owner.as.query(api.funnel.nudges, {})).toMatchObject([{ companyName: "Basin Paint Co.", stage: "sign_in", days: 3, phone: "4325550199", reminders: 0 }]);

    const ana = await signIn(t, organizationId, ago(1));
    expect(await owner.as.query(api.funnel.nudges, {})).toEqual([]); // signed in a day ago: not yet a nudge
    await fund(t, organizationId, ana, ago(2));
    [d30] = await owner.as.query(api.funnel.counts, {});
    expect(d30).toMatchObject({ signedIn: 1, funded: 1, firstLead: 0 });
    expect(await owner.as.query(api.funnel.nudges, {})).toMatchObject([{ stage: "bid", days: 2 }]);
    await t.run((ctx) => ctx.db.insert("walletTransactions", { organizationId, type: "lead_charge", amountCents: -9000, balanceAfterCents: 491000, createdBy: ana, createdAt: new Date().toISOString() }));
    [d30] = await owner.as.query(api.funnel.counts, {});
    expect(d30.firstLead).toBe(1);
    expect(await owner.as.query(api.funnel.nudges, {})).toEqual([]);
    const company = await signUp(t, "painter@elsewhere.example");
    await expect(company.as.query(api.funnel.counts, {})).rejects.toThrow();
  });

  test("a stuck company is reminded at day 2 and day 5 of a step, by email and text, never a third time", async () => {
    const { t, owner, id } = await world();
    const { organizationId } = await owner.as.mutation(api.applications.approve, { id });
    const calls: Call[] = [];
    fakeFetch(calls);
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("SITE_URL", "https://app.example");
    vi.stubEnv("TWILIO_ACCOUNT_SID", "AC1");
    vi.stubEnv("TWILIO_AUTH_TOKEN", "tok");
    vi.stubEnv("TWILIO_FROM", "+14325550000");
    await t.run((ctx) => ctx.db.patch(id, { decidedAt: ago(1) }));
    expect(await t.action(internal.funnel.remind, {})).toEqual({ due: 0, sent: 0 });
    await t.run((ctx) => ctx.db.patch(id, { decidedAt: ago(2) }));
    expect(await t.action(internal.funnel.remind, {})).toEqual({ due: 1, sent: 1 });
    const mail = calls.find((c) => (c.body as { subject?: string })?.subject === "Basin Paint Co.'s Webb Leads account is ready")!;
    // The email carries a one-tap sign-in link; the text keeps the plain sign-in page.
    expect((mail.body as { text: string }).text).toMatch(/https:\/\/app\.example\/enter\?t=[\w-]+&next=%2Fleads/);
    expect((mail.body as { text: string }).text).toContain("No password needed.");
    const text = calls.find((c) => c.url.includes("twilio.com"))!;
    expect(String(text.body)).toContain("To=%2B14325550199");
    expect(decodeURIComponent(String(text.body).replace(/\+/g, " "))).toContain("or sign in here: https://app.example/lead-buyers?next=%2Fleads");
    expect(String(text.body)).not.toContain("enter%3Ft");
    expect(await t.action(internal.funnel.remind, {})).toEqual({ due: 0, sent: 0 }); // same day: once
    await t.run((ctx) => ctx.db.patch(id, { decidedAt: ago(5) }));
    expect(await t.action(internal.funnel.remind, {})).toEqual({ due: 1, sent: 1 });
    await t.run((ctx) => ctx.db.patch(id, { decidedAt: ago(30) }));
    expect(await t.action(internal.funnel.remind, {})).toEqual({ due: 0, sent: 0 });
    const app = await t.run((ctx) => ctx.db.get(id));
    expect(app!.reminders).toEqual([expect.objectContaining({ stage: "sign_in", channels: ["email", "text"] }), expect.objectContaining({ stage: "sign_in" })]);
    // Signed in 3 days ago but no Stripe: no pay reminder (the owner calls); with Stripe, one with the pay link.
    await signIn(t, organizationId, ago(3));
    expect(await t.action(internal.funnel.remind, {})).toEqual({ due: 0, sent: 0 });
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_abc");
    expect(await t.action(internal.funnel.remind, {})).toEqual({ due: 1, sent: 1 });
    const pay = calls.find((c) => (c.body as { subject?: string })?.subject === "Load Basin Paint Co.'s lead balance")!;
    expect((pay.body as { text: string }).text).toMatch(/https:\/\/app\.example\/fund\/[0-9a-f]{32}/);
  });
});

describe("payments and texts keys", () => {
  test("the Stripe key pasted in Ops is checked, makes the webhook, is kept sealed and is what checkout uses", async () => {
    const { t, owner, id } = await world();
    const calls: Call[] = [];
    fakeFetch(calls, (url) =>
      url.endsWith("/account") ? { id: "acct_1" } : url.endsWith("/webhook_endpoints") ? { id: "we_1", secret: "whsec_test" } : url.includes("checkout/sessions") ? { id: "cs_1", url: "https://checkout.stripe.example/cs_1" } : {},
    );
    vi.stubEnv("MAILBOX_KEY", MAILBOX);
    vi.stubEnv("CONVEX_SITE_URL", "https://deploy.example.site");
    await expect(owner.as.action(api.funnel.saveStripeKey, { key: "pk_test_nope" })).rejects.toThrow(/sk_test_/);
    expect(await owner.as.action(api.funnel.saveStripeKey, { key: "sk_test_1234567890abcdef" })).toEqual({ live: false });
    const hook = calls.find((c) => c.url.endsWith("/webhook_endpoints"))!;
    expect(String(hook.body)).toContain(encodeURIComponent("https://deploy.example.site/stripe/webhook"));
    expect(String(hook.body)).toContain("checkout.session.completed");
    const row = await t.run((ctx) => ctx.db.query("platformKeys").first());
    expect(row).toMatchObject({ stripeKeyHint: "cdef", stripeWebhookId: "we_1", stripeLive: false });
    expect(JSON.stringify(row)).not.toContain("sk_test_1234567890abcdef");
    expect(JSON.stringify(row)).not.toContain("whsec_test");
    expect(await owner.as.query(api.funnel.keys, {})).toMatchObject({ stripe: { on: true, hint: "cdef", webhook: true }, twilio: { on: false } });
    expect(await t.query(api.funnel.channels, {})).toEqual({ texts: false, payments: true, google: false });

    // A real company's pay link now opens Stripe Checkout with the stored key.
    const { organizationId } = await owner.as.mutation(api.applications.approve, { id });
    const token = await t.mutation(internal.funding.linkFor, { organizationId });
    expect(await t.action(api.funding.checkout, { token, amountCents: 500000 })).toEqual({ url: "https://checkout.stripe.example/cs_1" });
    const session = calls.find((c) => c.url.includes("checkout/sessions"))!;
    expect((session.init!.headers as Record<string, string>).Authorization ?? (session.init!.headers as Record<string, string>).authorization).toBe("Bearer sk_test_1234567890abcdef");

    // Saving again replaces the old webhook; removing forgets the key.
    await owner.as.action(api.funnel.saveStripeKey, { key: "sk_test_1234567890abcdef" });
    expect(calls.some((c) => c.url.endsWith("/webhook_endpoints/we_1") && c.init?.method === "DELETE")).toBe(true);
    await owner.as.mutation(api.funnel.removeStripeKey, {});
    expect(await t.query(api.funnel.channels, {})).toEqual({ texts: false, payments: false, google: false });
    const company = await signUp(t, "painter@elsewhere.example");
    await expect(company.as.action(api.funnel.saveStripeKey, { key: "sk_test_1234567890abcdef" })).rejects.toThrow();
  });

  test("the Twilio account pasted in Ops is checked and sends the lead alerts' texts", async () => {
    const { t, owner } = await world();
    const calls: Call[] = [];
    fakeFetch(calls);
    vi.stubEnv("MAILBOX_KEY", MAILBOX);
    const sid = `AC${"a".repeat(32)}`;
    await expect(owner.as.action(api.funnel.saveTwilio, { sid: "nope", token: "b".repeat(32), from: "432 555 0000" })).rejects.toThrow(/Account SID/);
    await owner.as.action(api.funnel.saveTwilio, { sid, token: "b".repeat(32), from: "(432) 555-0000" });
    expect(calls[0].url).toBe(`https://api.twilio.com/2010-04-01/Accounts/${sid}.json`);
    expect(await t.query(api.funnel.channels, {})).toEqual({ texts: true, payments: false, google: false });
    // Google sign-in only counts as on with both of its keys saved.
    vi.stubEnv("AUTH_GOOGLE_ID", "client");
    expect((await t.query(api.funnel.channels, {})).google).toBe(false);
    vi.stubEnv("AUTH_GOOGLE_SECRET", "secret");
    expect((await t.query(api.funnel.channels, {})).google).toBe(true);
    const { textVia } = await import("./lib/keys");
    const result = await t.action(async (ctx) => await textVia(ctx, "+14325550199", "hello"));
    expect(result.status).toBe("sent");
    const sent = calls.find((c) => c.url.includes("/Messages.json"))!;
    expect(sent.url).toContain(sid);
    expect(String(sent.body)).toContain("From=%2B14325550000");
    await owner.as.mutation(api.funnel.removeTwilio, {});
    expect((await t.query(api.funnel.channels, {})).texts).toBe(false);
  });
});

describe("test companies", () => {
  test("a TEST company's money and application are cleared and it is switched off; any other company is refused", async () => {
    const { t, owner, id } = await world();
    await t.run((ctx) => ctx.db.patch(id, { companyName: "TEST Funnel Painting" }));
    const { organizationId } = await owner.as.mutation(api.applications.approve, { id });
    const ana = await signIn(t, organizationId);
    await fund(t, organizationId, ana);
    await t.run((ctx) => ctx.db.patch(organizationId, { walletBalanceCents: 500000 }));
    expect(await t.query(internal.funnel.testCompany, { organizationId })).toMatchObject({ name: "TEST Funnel Painting", balanceCents: 500000, stage: "bid" });
    await t.mutation(internal.funnel.clearTestCompany, { organizationId });
    const org = await t.run((ctx) => ctx.db.get(organizationId));
    expect(org).toMatchObject({ isActive: false, walletBalanceCents: 0 });
    expect(await t.run((ctx) => ctx.db.query("companyApplications").collect())).toEqual([]);
    const [d30] = await owner.as.query(api.funnel.counts, {});
    expect(d30.applied).toBe(0);
    await expect(t.mutation(internal.funnel.clearTestCompany, { organizationId: owner.organizationId })).rejects.toThrow(/TEST/);
  });
});

describe("a lead buyer's first run", () => {
  test("approval keeps the county and marks the company a lead buyer; bids wait for money; the payment email says what's next", async () => {
    const { t, owner, id } = await world();
    const calls: Call[] = [];
    fakeFetch(calls);
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("SITE_URL", "https://app.example");
    const { organizationId } = await owner.as.mutation(api.applications.approve, { id });
    expect(await t.run((ctx) => ctx.db.get(organizationId))).toMatchObject({ leadCounty: "Midland", buyerOnly: true });
    const ana = await signIn(t, organizationId);
    const asAna = t.withIdentity({ subject: `${ana}|s` });
    expect(await asAna.query(api.marketplace.wallet, { organizationId })).toMatchObject({ leadCounty: "Midland", buyerOnly: true, everFunded: false, standingBids: 0 });
    // Bids before money: saved, waiting.
    await asAna.mutation(api.bids.setStanding, { organizationId, county: "Midland", jobType: "painting", amount: 300 });
    expect((await asAna.query(api.bids.listStanding, { organizationId }))[0]).toMatchObject({ county: "Midland", funded: false });
    // The card payment lands: the email says the Midland bid is live.
    const token = await owner.as.mutation(api.funding.createLink, { organizationId });
    const request = await t.run(async (ctx) => (await ctx.db.query("fundingRequests").collect()).find((r) => r.token === token)!);
    await t.run((ctx) => ctx.db.patch(request._id, { status: "submitted", stripeSessionId: "cs_first", amountCents: 500000 }));
    calls.length = 0;
    vi.useFakeTimers();
    expect(await t.mutation(internal.funding.fulfill, { sessionId: "cs_first", amountTotal: 500000 })).toMatchObject({ credited: true });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const email = calls.map((c) => c.body as { subject?: string; text?: string }).find((b) => b?.subject === "Webb Leads: Your lead balance is loaded")!;
    expect(email.text).toContain("$5,000.00 is now on your lead balance.");
    expect(email.text).toContain("Your bids in Midland County are live");
    expect(email.text).toContain("Open your leads: https://app.example/leads");
    expect((await asAna.query(api.bids.listStanding, { organizationId }))[0]).toMatchObject({ funded: true, leading: true });
  });

  test("the move to tools-with-leads: the backfill marks buyers and unlocks funded, comped and paying companies, dry first, once", async () => {
    const { t, owner, id } = await world();
    const { organizationId } = await owner.as.mutation(api.applications.approve, { id });
    await t.run((ctx) => ctx.db.patch(organizationId, { leadCounty: undefined, buyerOnly: undefined }));
    const plan = (monthlyCents: number, status: "active" | "trial") => ({ monthlyCents, claimsIncluded: 10, extraClaimCents: 1500, status, periodStart: ago(5), nextChargeAt: ago(-25), claimsThisPeriod: 0 });
    const make = async (email: string, name: string, patch: Record<string, unknown>) => {
      const who = await signUp(t, email);
      await t.run((ctx) => ctx.db.patch(who.organizationId, { name, ...patch }));
      return who;
    };
    const comped = await make("goodfit@example.com", "GoodFit Painting", { plan: plan(0, "active") });
    const paying = await make("pays@example.com", "Pays Monthly", { plan: plan(9900, "active") });
    const trial = await make("trial@example.com", "On Trial", { plan: plan(9900, "trial") });
    const funded = await make("funded@example.com", "Funded Roofing", {});
    await t.run((ctx) => ctx.db.insert("walletTransactions", { organizationId: funded.organizationId, type: "top_up", amountCents: 500000, balanceAfterCents: 500000, method: "Check", createdBy: funded.userId, createdAt: ago(40) }));

    // Dry: says what it would do, writes nothing.
    const expected = { buyers: 1, unlocked: { funded: ["Funded Roofing"], comped: ["GoodFit Painting"], paying: ["Pays Monthly"] } };
    expect(await t.mutation(internal.funnel.backfillTools, { dry: true })).toEqual({ dry: true, ...expected });
    expect(await t.run((ctx) => ctx.db.get(comped.organizationId))).not.toHaveProperty("toolsUnlockedAt");
    expect(await t.mutation(internal.funnel.backfillTools, {})).toEqual({ dry: false, ...expected });
    expect(await t.run((ctx) => ctx.db.get(organizationId))).toMatchObject({ leadCounty: "Midland", buyerOnly: true });
    const by = async (who: typeof comped) => (await t.run((ctx) => ctx.db.get(who.organizationId)))?.toolsUnlockedBy;
    expect([await by(funded), await by(comped), await by(paying), await by(trial)]).toEqual(["funded", "owner", "owner", undefined]);
    // The approved company itself has loaded nothing: a buyer, tools still locked.
    expect((await t.run((ctx) => ctx.db.get(organizationId)))?.toolsUnlockedAt).toBeUndefined();
    expect(await t.mutation(internal.funnel.backfillTools, {})).toEqual({ dry: false, buyers: 0, unlocked: { funded: [], comped: [], paying: [] } });
  });
});
