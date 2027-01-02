import { afterEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { setup, signUp } from "./test.setup";
import { eventOf, greetingName, leadFor, starterSequence } from "./lib/smartlead";

const KEY = btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, i) => i + 1)));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function company(t: ReturnType<typeof setup>, email = "jo@webbroofing.example", role: "staff" | null = "staff") {
  const co = await signUp(t, email, role ? { role } : {});
  await t.run(async (ctx) => {
    await ctx.db.patch(co.organizationId, { toolsUnlockedAt: "2026-10-01T00:00:00.000Z", name: "Webb Roofing", phone: "432-555-0100", address: "1 Main St", city: "Midland", state: "TX", zip: "79701" });
    await ctx.db.patch(co.userId, { name: "Jo Webb" });
  });
  return co;
}

async function owner(t: ReturnType<typeof setup>, organizationId: Id<"organizations">, key: string, over: Record<string, unknown> = {}) {
  return await t.run(async (ctx) =>
    ctx.db.insert("outreachContacts", {
      organizationId,
      key,
      name: "Oak Plaza LLC",
      company: "Oak Plaza LLC",
      mailing: { address: "1 MAIN ST", city: "DALLAS", state: "TX", zip: "75201" },
      property: { parcelId: (await ctx.db.insert("parcels", { county: "Midland", cadId: `R-${key}`, useCode: "F1", siteAddress: "12 MIDKIFF RD", addressKey: "12 MIDKIFF RD", owner: "OAK PLAZA LLC", mailing: {}, ownerOccupied: false, companyOwned: true, importedAt: "2026-11-01T00:00:00.000Z" })) as Id<"parcels">, address: "12 MIDKIFF RD", useCode: "F1", valueCents: 300_000_000 },
      properties: 1,
      totalValueCents: 300_000_000,
      why: "Commercial building worth $3M",
      kinds: ["commercial"],
      listIds: [],
      status: "new",
      person: { name: "Robert Vance", source: "comptroller" },
      emails: [{ email: `${key}@oakplaza.com`, source: "tracerfy", verified: true }],
      createdAt: "2026-11-05T00:00:00.000Z",
      ...over,
    }),
  );
}

type Call = { method: string; path: string; body?: Record<string, unknown> };
/** Smartlead, answering the calls the app makes and keeping them to look at. */
function fakeSmartlead(opts: { campaigns?: unknown[]; mailboxes?: unknown[]; add?: Record<string, unknown> } = {}) {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
      const u = new URL(url);
      if (u.host !== "server.smartlead.ai") return new Response("{}", { status: 404 });
      expect(u.searchParams.get("api_key")).toBe("sl-key");
      const path = u.pathname.replace("/api/v1", "");
      calls.push({ method: init?.method ?? "GET", path, body: init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : undefined });
      const json = (x: unknown) => new Response(JSON.stringify(x), { status: 200 });
      if (path === "/campaigns/") return json(opts.campaigns ?? []);
      if (path === "/campaigns/create") return json({ ok: true, id: 77, name: "x" });
      if (path === "/email-accounts/") return json(opts.mailboxes ?? []);
      if (/\/campaigns\/\d+\/webhooks$/.test(path)) return json({ ok: true, id: 900 });
      if (/\/webhook\/\d+\/signing-secret$/.test(path)) return json({ ok: true });
      if (/\/campaigns\/\d+\/leads$/.test(path)) return json(opts.add ?? { ok: true, upload_count: (JSON.parse(init!.body!) as { lead_list: unknown[] }).lead_list.length });
      return json({ ok: true });
    }),
  );
  return calls;
}

async function sign(secret: string, body: string, id: string, ts: number) {
  const key = await crypto.subtle.importKey("raw", Uint8Array.from(atob(secret.replace("whsec_", "")), (c) => c.charCodeAt(0)), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${ts}.${body}`)));
  return `v1,${btoa(String.fromCharCode(...mac))}`;
}

describe("the sending tool's rules", () => {
  test("every fill-in has a value, whoever the owner is", () => {
    expect(leadFor({ email: " A@Oak.com ", name: "Oak Plaza LLC", company: "Oak Plaza LLC", person: "Robert Vance", property: "12 Midkiff Rd", city: "Midland", why: "Owns 3" })).toEqual({
      email: "a@oak.com",
      first_name: "Robert",
      last_name: "Vance",
      company_name: "Oak Plaza LLC",
      custom_fields: { property_address: "12 Midkiff Rd", city: "Midland", why: "Owns 3", opening_line: "I'm reaching out about your property at 12 Midkiff Rd." },
    });
    // A company with nobody named, and no property on file.
    const bare = leadFor({ email: "b@x.com", name: "NUKA HIVA LLC", company: "NUKA HIVA LLC", city: "Midland" });
    expect(bare.first_name).toBe("there");
    expect(bare.custom_fields).toMatchObject({ property_address: "your property in Midland", opening_line: "I'm reaching out to property owners in Midland." });
    // A person on the roll is written surname first.
    expect(greetingName({ name: "VANCE ROBERT" })).toBe("Robert");
    // Never the person who died; whoever speaks for the estate, once named.
    expect(greetingName({ name: "GREEN SAM EST" })).toBe("there");
    expect(greetingName({ name: "GREEN SAM EST", person: "Ann Green" })).toBe("Ann");
    // A written opening replaces the plain one.
    expect(leadFor({ email: "c@x.com", name: "X", city: "Midland", openingLine: "I saw the\n permit." }).custom_fields.opening_line).toBe("I saw the permit.");
  });

  test("a land campaign includes the matching parcel in every step", () => {
    const steps = starterSequence({ name: "Jo Webb", company: "Webb", trades: [], city: "Midland", postal: "1 Main St" }, true);
    expect(steps[0].subject).toBe("Question about {{property_address}}");
    expect(steps.every((step) => step.body.includes("{{property_address}}") && step.body.includes("1 Main St"))).toBe(true);
    expect(steps[0].body).not.toMatch(/tenant|building|contractor|painting/i);
  });

  test("a wholesale list's campaign is one email asking to buy, and never says why they were picked", () => {
    const sender = { name: "Jo Webb", company: "Webb", trades: ["Roofing"], phone: "432-555-0100", city: "Midland", postal: "1 Main St" };
    const [house, ...rest] = starterSequence(sender, false, "house");
    expect(rest).toEqual([]);
    expect(house.subject).toBe("{{property_address}}");
    expect(house.body).toContain("I buy houses here in {{city}}. Would you consider selling {{property_address}}? You can sell it as is, with no repairs.");
    expect(house.body).toContain("reply here or call me at 432-555-0100");
    expect(house.body).toContain("1 Main St");
    const [land] = starterSequence({ ...sender, phone: undefined }, false, "land");
    expect(land.body).toContain("I buy land here");
    expect(land.body).toContain("just reply here. If not");
    expect(house.body + land.body).not.toMatch(/tax|roof|repairs, |undefined/i);
  });

  test("the starter emails: three steps, the fill-ins, the sender and the postal address", () => {
    const steps = starterSequence({ name: "Jo Webb", company: "Webb Roofing", trades: ["Roofing"], phone: "432-555-0100", city: "Midland", postal: "1 Main St, Midland, TX 79701" });
    expect(steps.map((s) => s.delayDays)).toEqual([0, 3, 7]);
    expect(steps[0].subject).toBe("About {{property_address}}");
    expect(steps[0].body).toContain("Hi {{first_name}},<br><br>{{opening_line}}");
    expect(steps[0].body).toContain("I'm Jo with Webb Roofing. We do roofing work around Midland");
    for (const s of steps) expect(s.body).toContain("Webb Roofing · 1 Main St, Midland, TX 79701");
    expect(steps.map((s) => s.body).join(" ")).not.toMatch(/\$|guarantee|discount/i);
  });

  test("webhook events are read into what we act on; opens and unknown shapes are passed over", () => {
    expect(eventOf({ event_type: "EMAIL_SENT", campaign_id: 77, to_email: "A@Oak.com" })).toEqual({ type: "sent", campaignId: 77, email: "a@oak.com" });
    expect(eventOf({ event_type: "EMAIL_REPLY", campaign_id: 77, to_email: "a@oak.com", from_email: "jo@send.com", subject: "Re: About 12 Midkiff Rd", reply_body: "<p>ignored</p>", reply_message: { text: "Call me Thursday." } })).toEqual({
      type: "reply",
      campaignId: 77,
      email: "a@oak.com",
      text: "Call me Thursday.",
      subject: "Re: About 12 Midkiff Rd",
    });
    expect(eventOf({ event_type: "EMAIL_REPLY", campaign_id: "77", to_email: "a@oak.com", reply_body: "<div>Sure&nbsp;thing</div>" })).toMatchObject({ campaignId: 77, text: "Sure thing\n" });
    expect(eventOf({ event_type: "LEAD_UNSUBSCRIBED", campaign_id: 77, lead_email: "a@oak.com" })).toEqual({ type: "unsubscribe", campaignId: 77, email: "a@oak.com" });
    expect(eventOf({ event_type: "EMAIL_OPEN", campaign_id: 77, to_email: "a@oak.com" })).toBeUndefined();
    expect(eventOf({ event_type: "EMAIL_SENT", campaign_id: 77 })).toBeUndefined();
    expect(eventOf("nope")).toBeUndefined();
  });
});

describe("sending owners to a campaign", () => {
  test("only staff with the tool connected; a new campaign starts as a draft with starter emails and a signed webhook", async () => {
    const t = setup();
    const co = await company(t);
    const org = co.organizationId;
    expect(await co.as.query(api.sendingTool.status, { organizationId: org })).toMatchObject({ connected: false });
    await expect(co.as.action(api.sendingTool.campaigns, { organizationId: org })).rejects.toThrow(/SMARTLEAD_API_KEY/);

    vi.stubEnv("SMARTLEAD_API_KEY", "sl-key");
    vi.stubEnv("MAILBOX_KEY", KEY);
    const other = await company(t, "sam@other.example", null);
    expect(await other.as.query(api.sendingTool.status, { organizationId: other.organizationId })).toMatchObject({ connected: false });
    await expect(other.as.action(api.sendingTool.campaigns, { organizationId: other.organizationId })).rejects.toThrow(/staff/);

    const calls = fakeSmartlead({ campaigns: [{ id: 5, name: "Old one", status: "ARCHIVED" }, { id: 6, name: "Shopping centers", status: "DRAFTED" }], mailboxes: [{ id: 1, from_email: "jo@send.example" }, { id: 2, from_email: "jo2@send.example" }] });
    expect(await co.as.query(api.sendingTool.status, { organizationId: org })).toMatchObject({ connected: true, tool: "Smartlead" });
    expect(await co.as.action(api.sendingTool.campaigns, { organizationId: org })).toEqual([{ id: 6, name: "Shopping centers", status: "DRAFTED" }]);

    const made = await co.as.action(api.sendingTool.newCampaign, { organizationId: org, name: " Midland offices ", mailboxIds: [1, 2], warm: true });
    expect(made).toEqual({ id: 77, name: "Midland offices", mailboxes: 2, todo: [] });
    const of = (re: RegExp) => calls.find((c) => re.test(c.path))!;
    expect(of(/create$/).body).toEqual({ name: "Midland offices" });
    const steps = (of(/sequences$/).body as { sequences: Array<{ seq_number: number; subject: string; email_body: string; seq_delay_details: { delay_in_days: number } }> }).sequences;
    expect(steps.map((s) => [s.seq_number, s.seq_delay_details.delay_in_days])).toEqual([[1, 0], [2, 3], [3, 7]]);
    expect(steps[0].email_body).toContain("I'm Jo with Webb Roofing");
    expect(steps[0].email_body).toContain("1 Main St, Midland, TX 79701");
    expect(of(/schedule$/).body).toMatchObject({ schedule: { timezone: "America/Chicago", days: [1, 2, 3, 4, 5] } });
    expect(of(/settings$/).body).toMatchObject({ stop_lead_settings: "REPLY_TO_AN_EMAIL", send_as_plain_text: true });
    expect(of(/email-accounts$/).body).toEqual({ email_account_ids: [1, 2] });
    expect(of(/webhooks$/).body).toMatchObject({ webhook_url: expect.stringMatching(/\/smartlead\/notify$/), event_types: ["EMAIL_SENT", "EMAIL_REPLY", "EMAIL_BOUNCE", "LEAD_UNSUBSCRIBED"] });
    const secret = (of(/signing-secret$/).body as { signing_secret: string }).signing_secret;
    expect(secret).toMatch(/^whsec_/);
    // Never started from here: the contractor reads the emails in Smartlead first.
    expect(calls.some((c) => /status$/.test(c.path))).toBe(false);
    // The secret is kept sealed.
    const row = await t.run(async (ctx) => (await ctx.db.query("sendCampaigns").collect())[0]);
    expect(row).toMatchObject({ organizationId: org, campaignId: 77, name: "Midland offices", webhookId: 900 });
    expect(row.secretEnc).not.toContain(secret.slice(6));
  });

  test("checked addresses go with their fill-ins; the rest are left out with the reason; events come back signed", async () => {
    vi.stubEnv("SMARTLEAD_API_KEY", "sl-key");
    vi.stubEnv("MAILBOX_KEY", KEY);
    const t = setup();
    const co = await company(t);
    const org = co.organizationId;
    const a = await owner(t, org, "a");
    const b = await owner(t, org, "b", { person: undefined });
    const unchecked = await owner(t, org, "unchecked", { emails: [{ email: "u@oakplaza.com", source: "tracerfy" }] });
    const unsure = await owner(t, org, "unsure", { emails: [{ email: "any@oakplaza.com", source: "tracerfy", checked: "catch-all" }] });
    const none = await owner(t, org, "none", { emails: [] });
    const out = await owner(t, org, "out", { email: { state: "opted_out", at: "2026-11-06T00:00:00.000Z" } });
    const ids = [a, b, unchecked, unsure, none, out];

    const checked = await co.as.query(api.sendingTool.check, { organizationId: org, contactIds: ids });
    expect(checked).toMatchObject({ count: 2, unsure: 1 });
    expect(checked.skipped).toEqual(["1 has no email yet: find phones & emails first", "1 asked not to be emailed", "1 hasn't had their address checked yet", "1 has an address the checker couldn't confirm"]);
    expect(checked.left.find((g) => /couldn't confirm/.test(g.why))!.owners).toMatchObject([{ id: unsure, note: "any@oakplaza.com" }]);
    expect((await co.as.query(api.sendingTool.check, { organizationId: org, contactIds: ids, includeUnsure: true })).count).toBe(3);

    const calls = fakeSmartlead({ add: { ok: true, upload_count: 1, duplicate_count: 1 } });
    const r = await co.as.action(api.sendingTool.push, { organizationId: org, contactIds: ids, campaignId: 6, campaignName: "Shopping centers" });
    expect(r).toMatchObject({ sent: 2, more: 0, added: { uploaded: 1, already: 1, limit: false } });
    const leads = (calls.find((c) => /\/campaigns\/6\/leads$/.test(c.path))!.body as { lead_list: Array<Record<string, unknown>> }).lead_list;
    expect(leads).toEqual([
      { email: "a@oakplaza.com", first_name: "Robert", last_name: "Vance", company_name: "Oak Plaza LLC", custom_fields: { property_address: "12 Midkiff Rd", city: "Midland", why: "Commercial building worth $3M", opening_line: "I'm reaching out about your property at 12 Midkiff Rd." } },
      { email: "b@oakplaza.com", first_name: "there", company_name: "Oak Plaza LLC", custom_fields: { property_address: "12 Midkiff Rd", city: "Midland", why: "Commercial building worth $3M", opening_line: "I'm reaching out about your property at 12 Midkiff Rd." } },
    ]);
    // An existing campaign is made ours on the first push, once.
    expect(calls.filter((c) => /webhooks$/.test(c.path))).toHaveLength(1);
    const secret = (calls.find((c) => /signing-secret$/.test(c.path))!.body as { signing_secret: string }).signing_secret;
    const state = async (id: Id<"outreachContacts">) => (await t.run((ctx) => ctx.db.get(id)))!.email?.state;
    expect([await state(a), await state(b), await state(unchecked)]).toEqual(["scheduled", "scheduled", undefined]);
    // Pushed owners aren't sent twice.
    expect(await co.as.action(api.sendingTool.push, { organizationId: org, contactIds: [a, b], campaignId: 6, campaignName: "Shopping centers" })).toMatchObject({ sent: 0, skipped: ["2 already in an email being written or sent"] });
    expect(calls.filter((c) => /webhooks$/.test(c.path))).toHaveLength(1);

    let n = 0;
    const deliver = async (payload: object, opts: { badSig?: boolean; secret?: string } = {}) => {
      const body = JSON.stringify(payload);
      const ts = Math.floor(Date.now() / 1000);
      const id = `msg_${++n}`;
      return t.fetch("/smartlead/notify", { method: "POST", headers: { "webhook-id": id, "webhook-timestamp": String(ts), "webhook-signature": opts.badSig ? "v1,bad" : await sign(opts.secret ?? secret, body, id, ts) }, body });
    };
    // Unsigned, wrongly signed, or about a campaign that isn't ours: refused, nothing changes.
    expect((await deliver({ event_type: "EMAIL_SENT", campaign_id: 6, to_email: "a@oakplaza.com" }, { badSig: true })).status).toBe(403);
    expect((await deliver({ event_type: "EMAIL_SENT", campaign_id: 999, to_email: "a@oakplaza.com" })).status).toBe(403);
    expect(await state(a)).toBe("scheduled");

    expect((await deliver({ event_type: "EMAIL_SENT", campaign_id: 6, to_email: "a@oakplaza.com" })).status).toBe(200);
    expect(await state(a)).toBe("emailed");
    expect(await (await deliver({ event_type: "EMAIL_OPEN", campaign_id: 6, to_email: "a@oakplaza.com" })).text()).toBe("ignored");

    // An out-of-office changes nothing; a real reply marks them Replied and sends them to Leads.
    await deliver({ event_type: "EMAIL_REPLY", campaign_id: 6, to_email: "a@oakplaza.com", subject: "Automatic reply: About 12 Midkiff Rd", reply_message: { text: "I'm out until Monday." } });
    expect(await state(a)).toBe("emailed");
    await deliver({ event_type: "EMAIL_REPLY", campaign_id: 6, to_email: "a@oakplaza.com", subject: "Re: About 12 Midkiff Rd", reply_message: { text: "Sure, call me Thursday at 2.\n\nOn Tue, Nov 10, 2026 Jo wrote:\n> Hi Robert" } });
    await t.finishAllScheduledFunctions(() => {});
    await t.run(async (ctx) => {
      const c = (await ctx.db.get(a))!;
      expect(c.email).toMatchObject({ state: "replied", replyText: "Sure, call me Thursday at 2." });
      expect(c.leadId).toBeTruthy();
      expect((await ctx.db.get(c.leadId!))!.notes).toContain("Sure, call me Thursday at 2.");
    });
    // A later send to someone who replied doesn't undo it.
    await deliver({ event_type: "EMAIL_SENT", campaign_id: 6, to_email: "a@oakplaza.com" });
    expect(await state(a)).toBe("replied");

    // A bounce flags the address and clears their email state; an unsubscribe is kept for good.
    await deliver({ event_type: "EMAIL_BOUNCE", campaign_id: 6, to_email: "b@oakplaza.com" });
    await t.run(async (ctx) => {
      const c = (await ctx.db.get(b))!;
      expect(c.emails).toMatchObject([{ email: "b@oakplaza.com", verified: false }]);
      expect(c.email).toBeUndefined();
    });
    expect((await co.as.query(api.sendingTool.check, { organizationId: org, contactIds: [b] })).skipped).toEqual(["1 has only an address that failed the check or belongs to someone else"]);

    const c2 = await owner(t, org, "c");
    await co.as.action(api.sendingTool.push, { organizationId: org, contactIds: [c2], campaignId: 6, campaignName: "Shopping centers" });
    await deliver({ event_type: "LEAD_UNSUBSCRIBED", campaign_id: 6, lead_email: "c@oakplaza.com" });
    await t.run(async (ctx) => {
      expect((await ctx.db.get(c2))!.email?.state).toBe("opted_out");
      expect(await ctx.db.query("emailOptOuts").collect()).toMatchObject([{ email: "c@oakplaza.com", how: "unsubscribe" }]);
      expect((await ctx.db.query("sendLeads").collect()).map((l) => [l.email, l.state, l.sent ?? 0])).toEqual([["a@oakplaza.com", "replied", 2], ["b@oakplaza.com", "bounced", 0], ["c@oakplaza.com", "unsubscribed", 0]]);
    });
  });

  test("an opening sentence is written for each owner when asked; a campaign taken by another company is refused", async () => {
    vi.stubEnv("SMARTLEAD_API_KEY", "sl-key");
    vi.stubEnv("MAILBOX_KEY", KEY);
    vi.stubEnv("ANTHROPIC_API_KEY", "k");
    const t = setup();
    const co = await company(t);
    const org = co.organizationId;
    const a = await owner(t, org, "a");
    const calls = fakeSmartlead();
    const smart = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
        if (String(url).startsWith("https://api.anthropic.com/")) return new Response(JSON.stringify({ content: [{ type: "text", text: "I noticed the commercial building at 12 Midkiff Rd and wanted to introduce our crew." }], stop_reason: "end_turn" }), { status: 200 });
        return smart(url, init as RequestInit);
      }),
    );
    await co.as.action(api.sendingTool.push, { organizationId: org, contactIds: [a], campaignId: 6, campaignName: "Shopping centers", openingLines: true });
    const lead = (calls.find((c) => /leads$/.test(c.path))!.body as { lead_list: Array<{ custom_fields: Record<string, string> }> }).lead_list[0];
    expect(lead.custom_fields.opening_line).toBe("I noticed the commercial building at 12 Midkiff Rd and wanted to introduce our crew.");

    const other = await company(t, "ops@other.example");
    const theirs = await owner(t, other.organizationId, "z");
    await expect(other.as.action(api.sendingTool.push, { organizationId: other.organizationId, contactIds: [theirs], campaignId: 6, campaignName: "x" })).rejects.toThrow(/another company/);
    expect(await other.as.action(api.sendingTool.campaigns, { organizationId: other.organizationId })).toEqual([]);
    // An event names an owner by campaign and address: another company's owner with the same address isn't touched.
    expect(await t.mutation(internal.sendingTool.event, { campaignId: 6, type: "sent", email: "z@oakplaza.com" })).toEqual({ ok: false, why: "unknown owner" });
  });
});

describe("a new campaign when a step fails", () => {
  test("the campaign and its emails are kept, and what's left to do by hand is said", async () => {
    vi.stubEnv("SMARTLEAD_API_KEY", "sl-key");
    vi.stubEnv("MAILBOX_KEY", KEY);
    const t = setup();
    const co = await company(t);
    const calls = fakeSmartlead();
    const smart = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: { method?: string; body?: string }) => (/\/schedule\?/.test(String(url)) ? new Response(JSON.stringify({ message: "Invalid schedule" }), { status: 400 }) : smart(url, init as RequestInit))),
    );
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const made = await co.as.action(api.sendingTool.newCampaign, { organizationId: co.organizationId, name: "Offices" });
    expect(made).toEqual({ id: 77, name: "Offices", mailboxes: 0, todo: ["Set its sending days and hours", "Add your mailboxes to it"] });
    expect(calls.some((c) => /sequences$/.test(c.path))).toBe(true);
    expect(await t.run(async (ctx) => (await ctx.db.query("sendCampaigns").collect()).length)).toBe(1);
    // The key never shows in what's logged.
    expect(JSON.stringify((console.warn as unknown as { mock: { calls: unknown[][] } }).mock.calls)).not.toContain("sl-key");
  });
});
