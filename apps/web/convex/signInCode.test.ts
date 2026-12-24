import { generateKeyPair, exportJWK, exportPKCS8 } from "jose";
import { afterEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { setup, signUp } from "./test.setup";

const form = { companyName: "Basin Paint Co.", contactName: "Ana Ruiz", email: "ana@basinpaint.example", phone: "432-555-0199", trades: ["painting"], county: "Midland" };
type Mail = { to: string[]; subject: string; text: string };

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** The deployment's sign-in keys and an inbox that catches what Resend is asked to send. */
async function live() {
  const keys = await generateKeyPair("RS256", { extractable: true });
  vi.stubEnv("JWT_PRIVATE_KEY", (await exportPKCS8(keys.privateKey)).trimEnd().replace(/\n/g, " "));
  vi.stubEnv("JWKS", JSON.stringify({ keys: [{ use: "sig", ...(await exportJWK(keys.publicKey)) }] }));
  vi.stubEnv("CONVEX_SITE_URL", "https://api.example");
  vi.stubEnv("SITE_URL", "https://app.example");
  vi.stubEnv("RESEND_API_KEY", "re_test");
  const inbox: Mail[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: RequestInit) => {
      inbox.push(JSON.parse(init.body as string));
      return { ok: true, status: 200, json: async () => ({ id: "em_1" }) };
    }),
  );
  return inbox;
}
type T = ReturnType<typeof setup>;
const ask = (t: T, email: string) => t.action(api.auth.signIn, { provider: "email-code", params: { email } });
const answer = (t: T, email: string, code: string) => t.action(api.auth.signIn, { provider: "email-code", params: { email, code } });
const codeIn = (inbox: Mail[]) => inbox.filter((m) => / is your Webb Leads code$/.test(m.subject)).at(-1)!.subject.slice(0, 6);
const usersWith = (t: T, email: string) => t.run(async (ctx) => (await ctx.db.query("users").collect()).filter((u) => u.email === email));
const membershipsOf = (t: T, userId: Id<"users">) => t.run(async (ctx) => (await ctx.db.query("memberships").collect()).filter((m) => m.userId === userId));
/** A wrong code never opens a session, whether the library throws or answers with nothing. */
const refused = async (work: Promise<{ tokens?: unknown }>) => {
  try {
    return !(await work).tokens;
  } catch {
    return true;
  }
};

describe("signing in with an email and a 6-digit code", () => {
  test("typing an email makes no account: the approved company is theirs only after the code, and approval still sends the one-tap link", async () => {
    const t = setup();
    const owner = await signUp(t, "owner@fieldquote.example");
    await t.run((ctx) => ctx.db.patch(owner.userId, { role: "super_admin" }));
    const inbox = await live();
    const { id } = (await t.mutation(api.applications.submit, form)) as { id: Id<"companyApplications"> };

    // Someone types Ana's address and gets no further: a code goes to Ana, and nothing else exists.
    const sent = await ask(t, " Ana@BasinPaint.example ");
    expect(sent.tokens ?? null).toBeNull();
    expect(inbox.at(-1)).toMatchObject({ to: ["ana@basinpaint.example"] });
    expect(codeIn(inbox)).toMatch(/^\d{6}$/);
    expect(await usersWith(t, "ana@basinpaint.example")).toHaveLength(0);
    // Only the hash is kept.
    expect(JSON.stringify(await t.run((ctx) => ctx.db.query("signInCodes").collect()))).not.toContain(codeIn(inbox));

    // Approval still sends the one-tap link.
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const { organizationId } = await owner.as.mutation(api.applications.approve, { id });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    vi.useRealTimers();
    const mail = inbox.find((m) => m.subject === "Basin Paint Co. is approved on Webb Leads")!;
    expect(mail.text).toMatch(/https:\/\/app\.example\/enter\?t=[\w-]+&next=%2Fleads/);

    // A wrong code is refused and makes nothing.
    const right = codeIn(inbox);
    const wrong = right === "000000" ? "000001" : "000000";
    expect(await refused(answer(t, "ana@basinpaint.example", wrong))).toBe(true);
    expect(await usersWith(t, "ana@basinpaint.example")).toHaveLength(0);

    // The right code signs Ana in as owner of the approved company, and no company of her own is made beside it.
    const result = await answer(t, "ana@basinpaint.example", right);
    expect(result.tokens?.token).toBeTruthy();
    const anas = await usersWith(t, "ana@basinpaint.example");
    expect(anas).toHaveLength(1);
    expect(anas[0].emailVerificationTime).toBeTruthy();
    expect(await membershipsOf(t, anas[0]._id)).toMatchObject([{ organizationId, role: "owner" }]);
    // The code works once.
    expect(await refused(answer(t, "ana@basinpaint.example", right))).toBe(true);
    // Signing in again later with a new code lands in the same user.
    await ask(t, "ana@basinpaint.example");
    expect((await answer(t, "ana@basinpaint.example", codeIn(inbox))).tokens?.token).toBeTruthy();
    expect(await usersWith(t, "ana@basinpaint.example")).toHaveLength(1);
  });

  test("a brand-new address gets a company of its own once the code is right", async () => {
    const t = setup();
    const inbox = await live();
    await ask(t, "new@painter.example");
    expect((await answer(t, "new@painter.example", codeIn(inbox))).tokens?.token).toBeTruthy();
    const [user] = await usersWith(t, "new@painter.example");
    expect(await membershipsOf(t, user._id)).toMatchObject([{ role: "owner" }]);
  });

  test("an address that already has an account lands in that same user, proven or not", async () => {
    const t = setup();
    const inbox = await live();
    const proven = await signUp(t, "pat@peak.example");
    await t.run((ctx) => ctx.db.patch(proven.userId, { emailVerificationTime: Date.now() }));
    // A sign-up that never proved its address.
    const half = await signUp(t, "sam@peak.example");
    for (const who of [
      { email: "pat@peak.example", userId: proven.userId },
      { email: "sam@peak.example", userId: half.userId },
    ]) {
      const before = await membershipsOf(t, who.userId);
      await ask(t, who.email);
      expect((await answer(t, who.email, codeIn(inbox))).tokens?.token).toBeTruthy();
      expect((await usersWith(t, who.email)).map((u) => u._id)).toEqual([who.userId]);
      expect(await membershipsOf(t, who.userId)).toEqual(before);
    }
  });

  test("a code dies after 15 minutes, after 5 wrong tries, and when a newer one is sent", async () => {
    const t = setup();
    const inbox = await live();
    const email = "ana@basinpaint.example";
    // Old.
    await ask(t, email);
    const first = codeIn(inbox);
    vi.useFakeTimers({ now: Date.now() + 15 * 60 * 1000 + 1000, toFake: ["Date"] });
    expect(await refused(answer(t, email, first))).toBe(true);
    // Replaced by a newer one.
    await ask(t, email);
    const second = codeIn(inbox);
    await ask(t, email);
    const third = codeIn(inbox);
    if (second !== third) expect(await refused(answer(t, email, second))).toBe(true);
    // Guessed at too many times: even the right code no longer works.
    const wrong = third === "000000" ? "000001" : "000000";
    for (let i = 0; i < 5; i++) expect(await refused(answer(t, email, wrong))).toBe(true);
    expect(await refused(answer(t, email, third))).toBe(true);
    expect(await usersWith(t, email)).toHaveLength(0);
  });

  test("sends at most 5 codes an hour to one address, and says so when a code cannot be emailed", async () => {
    const t = setup();
    const inbox = await live();
    for (let i = 0; i < 5; i++) await ask(t, "ana@basinpaint.example");
    await expect(ask(t, "ana@basinpaint.example")).rejects.toThrow(/Too many codes/);
    expect(inbox).toHaveLength(5);
    await expect(ask(t, "not-an-email")).rejects.toThrow(/valid email/);
    vi.stubEnv("RESEND_API_KEY", "");
    await expect(ask(t, "other@basinpaint.example")).rejects.toThrow(/can't email a code/);
  });
});
