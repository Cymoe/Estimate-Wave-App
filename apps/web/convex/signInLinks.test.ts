import { generateKeyPair, exportJWK, exportPKCS8 } from "jose";
import { afterEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { setup, signUp } from "./test.setup";

const DAY = 24 * 60 * 60 * 1000;
const form = { companyName: "Basin Paint Co.", contactName: "Ana Ruiz", email: "ana@basinpaint.example", phone: "432-555-0199", trades: ["painting"], county: "Midland" };
const tokenOf = (link: string) => new URL(link).searchParams.get("t")!;

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** The keys Convex Auth signs a session with, as the deployment has them. */
async function authKeys() {
  const keys = await generateKeyPair("RS256", { extractable: true });
  vi.stubEnv("JWT_PRIVATE_KEY", (await exportPKCS8(keys.privateKey)).trimEnd().replace(/\n/g, " "));
  vi.stubEnv("JWKS", JSON.stringify({ keys: [{ use: "sig", ...(await exportJWK(keys.publicKey)) }] }));
  vi.stubEnv("CONVEX_SITE_URL", "https://api.example");
  vi.stubEnv("SITE_URL", "https://app.example");
}

async function approved() {
  const t = setup();
  const owner = await signUp(t, "owner@fieldquote.example");
  await t.run((ctx) => ctx.db.patch(owner.userId, { role: "super_admin" }));
  const { id } = (await t.mutation(api.applications.submit, form)) as { id: Id<"companyApplications"> };
  const { organizationId } = await owner.as.mutation(api.applications.approve, { id });
  return { t, owner, organizationId };
}
const enter = (t: ReturnType<typeof setup>, token: string) => t.action(api.auth.signIn, { provider: "buyer-link", params: { token } });

describe("the one-tap sign-in link", () => {
  test("signs a new buyer in with no password, makes them owner of their approved company, and works once", async () => {
    const { t, organizationId } = await approved();
    await authKeys();
    const link: string = await t.mutation(internal.signInLinks.create, { email: " Ana@BasinPaint.example " });
    expect(link).toMatch(/^https:\/\/app\.example\/enter\?t=[\w-]+&next=%2Fleads$/);
    // Only the hash is kept.
    const rows = await t.run((ctx) => ctx.db.query("signInLinks").collect());
    expect(rows.every((r) => r.email === "ana@basinpaint.example")).toBe(true);
    expect(JSON.stringify(rows)).not.toContain(tokenOf(link));

    const result = await enter(t, tokenOf(link));
    expect(result.tokens?.token).toBeTruthy();
    const user = await t.run(async (ctx) => (await ctx.db.query("users").collect()).find((u) => u.email === "ana@basinpaint.example"));
    expect(user).toBeTruthy();
    expect(user!.emailVerificationTime).toBeTruthy();
    const membership = await t.run(async (ctx) => (await ctx.db.query("memberships").collect()).find((m) => m.userId === user!._id));
    expect(membership).toMatchObject({ organizationId, role: "owner" });
    // No company of their own was made beside the approved one.
    expect(await t.run(async (ctx) => (await ctx.db.query("memberships").collect()).filter((m) => m.userId === user!._id))).toHaveLength(1);

    // The same link again, a made-up one and an empty one are all refused.
    for (const bad of [tokenOf(link), "made-up-token", ""]) expect((await enter(t, bad)).tokens).toBeNull();
  });

  test("an address that already has an account lands in that same user, not a second one", async () => {
    const { t } = await approved();
    await authKeys();
    const existing = await signUp(t, "pat@peak.example");
    await t.run((ctx) => ctx.db.patch(existing.userId, { emailVerificationTime: Date.now() }));
    const link: string = await t.mutation(internal.signInLinks.create, { email: "pat@peak.example" });
    await enter(t, tokenOf(link));
    const pats = await t.run(async (ctx) => (await ctx.db.query("users").collect()).filter((u) => u.email === "pat@peak.example"));
    expect(pats.map((u) => u._id)).toEqual([existing.userId]);
  });

  test("stops working after 7 days", async () => {
    const { t } = await approved();
    await authKeys();
    const link: string = await t.mutation(internal.signInLinks.create, { email: "ana@basinpaint.example" });
    vi.useFakeTimers({ now: Date.now() + 7 * DAY + 1000, toFake: ["Date"] });
    expect((await enter(t, tokenOf(link))).tokens).toBeNull();
    expect(await t.run(async (ctx) => (await ctx.db.query("users").collect()).some((u) => u.email === "ana@basinpaint.example"))).toBe(false);
  });

  test("Email me a new link: a real old link gets a fresh one, a few times a day, and the answer never says which", async () => {
    const { t } = await approved();
    await authKeys();
    vi.stubEnv("RESEND_API_KEY", "re_test");
    const emails: Array<{ to: string[]; subject: string; text: string }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        emails.push(JSON.parse(init.body as string));
        return { ok: true, status: 200, json: async () => ({ id: "em_1" }) };
      }),
    );
    const old = tokenOf(await t.mutation(internal.signInLinks.create, { email: "ana@basinpaint.example" }));
    await enter(t, old); // used up
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const ask = async (token: string) => {
      const answer = await t.mutation(api.signInLinks.resend, { token });
      await t.finishAllScheduledFunctions(vi.runAllTimers);
      return answer;
    };
    expect(await ask("made-up-token")).toEqual({ sent: true });
    expect(emails).toHaveLength(0);
    expect(await ask(old)).toEqual({ sent: true });
    expect(emails).toHaveLength(1);
    expect(emails[0]).toMatchObject({ to: ["ana@basinpaint.example"], subject: "Your Webb Leads sign-in link" });
    const fresh = emails[0].text.match(/https:\/\/app\.example\/enter\?t=[\w-]+&next=%2Fleads/)![0];
    // Three a day, then nothing more goes out; the answer stays the same.
    for (let i = 0; i < 4; i++) expect(await ask(old)).toEqual({ sent: true });
    expect(emails).toHaveLength(3);
    vi.useRealTimers();
    // The fresh link signs the same person in.
    await enter(t, tokenOf(fresh));
    expect(await t.run(async (ctx) => (await ctx.db.query("users").collect()).filter((u) => u.email === "ana@basinpaint.example"))).toHaveLength(1);
  });

  test("a buyer who already has an account is told to sign in as usual, with the plain link", async () => {
    const t = setup();
    const owner = await signUp(t, "owner@fieldquote.example");
    await t.run((ctx) => ctx.db.patch(owner.userId, { role: "super_admin" }));
    await signUp(t, "ana@basinpaint.example");
    const { id } = (await t.mutation(api.applications.submit, form)) as { id: Id<"companyApplications"> };
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("SITE_URL", "https://app.example");
    const emails: Array<{ subject: string; text: string }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        emails.push(JSON.parse(init.body as string));
        return { ok: true, status: 200, json: async () => ({ id: "em_1" }) };
      }),
    );
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    await owner.as.mutation(api.applications.approve, { id });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const mail = emails.find((e) => e.subject === "Basin Paint Co. is approved on Webb Leads")!;
    expect(mail.text).toContain("sign in as usual and pick Basin Paint Co. in the company list");
    expect(mail.text).toContain("Sign in: https://app.example/lead-buyers?next=%2Fleads");
    expect(mail.text).not.toContain("/enter?t=");
    expect(await t.run((ctx) => ctx.db.query("signInLinks").collect())).toHaveLength(0);
  });
});
