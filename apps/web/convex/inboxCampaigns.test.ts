import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import { setup, signUp } from "./test.setup";

const at = "2026-02-01T00:00:00.000Z";
const campaign = api.inboxCampaigns;
const call = { day: 1, channel: "call" as const, subject: "", body: "Ask about the vendor list." };
const email = { day: 1, channel: "email" as const, subject: "Vendor forms", body: "What paperwork is needed?" };
const text = { day: 30, channel: "text" as const, subject: "", body: "Confirm the visit if requested." };

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw Error("No external requests in review.");
    }),
  );
});
afterEach(() => {
  const calls = vi.mocked(fetch).mock.calls.length;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  expect(calls).toBe(0);
});

async function fixture() {
  const t = setup();
  const { as, organizationId, userId } = await signUp(t, "owner@example.test", { role: "super_admin" });
  const other = await signUp(t, "staff@example.test", { role: "staff" });
  vi.stubEnv("OUTREACH_INBOX_ORG_ID", organizationId);
  const base = {
    organizationId,
    name: "Office",
    key: "office",
    mailing: {},
    properties: 0,
    totalValueCents: 0,
    why: "Fixture",
    status: "new" as const,
    kinds: ["custom" as const],
    createdAt: at,
  };
  const ids = await t.run(async ({ db }) => {
    const settings = { name: "Same company name", toolsUnlockedAt: at };
    await db.patch(organizationId, settings);
    await db.patch(other.organizationId, settings);
    const list = {
      organizationId,
      title: "Vendors",
      definition: { county: "Midland", who: "custom" as const },
      rowCount: 1,
      done: 0,
      createdBy: userId,
      truncated: false,
      createdAt: at,
    };
    const listId = await db.insert("outreachLists", list);
    const second = await db.insert("outreachLists", { ...list, title: "Second" });
    const foreignList = await db.insert("outreachLists", { ...list, organizationId: other.organizationId });
    const contactId = await db.insert("outreachContacts", {
      ...base,
      listIds: [listId],
      phones: [{ number: "4325550101", type: "mobile", source: "test" }],
      emails: [{ email: "office@example.test", source: "test" }],
    });
    const foreign = await db.insert("outreachContacts", {
      ...base,
      organizationId: other.organizationId,
      listIds: [foreignList],
    });
    const member = await db.insert("outreachMembers", { organizationId, listId, contactId });
    return { listId, second, foreignList, foreign, contactId, member };
  });
  const scope = { organizationId, listId: ids.listId };
  const draft = { ...scope, name: "Vendor introduction", contactIds: [ids.contactId], steps: [call, email, text], revision: 0 };
  const get = () => as.query(campaign.plans, scope);
  return { t, as, other, userId, base, scope, draft, get, ...ids };
}

test(
  "review plans survive reopening and edits without touching lists, drafts, timelines or delivery",
  { timeout: 30000 },
  async () => {
    const { t, as, scope, get, userId, contactId, draft } = await fixture();
    const { organizationId } = scope;
    await t.run(async ({ db }) => {
      const campaignId = await db.insert("emailCampaigns", {
        organizationId,
        createdBy: userId,
        createdAt: at,
        followUps: [],
        status: "review",
        imported: true,
      });
      await db.insert("outreachEmails", {
        organizationId,
        contactId,
        campaignId,
        step: 0,
        to: "office@example.test",
        subject: "Existing",
        body: "Existing copy",
        replyToken: "fixture",
        status: "draft",
      });
    });
    const snapshot = () =>
      t.run(async ({ db }) => ({
        lists: await db.query("outreachLists").collect(),
        members: await db.query("outreachMembers").collect(),
        contacts: await db.query("outreachContacts").collect(),
        emailCampaigns: await db.query("emailCampaigns").collect(),
        emails: await db.query("outreachEmails").collect(),
        calls: await db.query("prospectCalls").collect(),
        texts: await db.query("ownerTexts").collect(),
        inbox: await db.query("inboxEvents").collect(),
        followUps: await db.query("inboxPlans").collect(),
        jobs: await db.system.query("_scheduled_functions").collect(),
      }));
    const before = await snapshot();
    expect(await get()).toEqual([]);
    const first = await as.mutation(campaign.save, { ...draft, name: "  Vendor introduction  " });
    expect(first).toEqual({
      id: expect.any(String),
      name: draft.name,
      contactIds: draft.contactIds,
      steps: draft.steps,
      revision: 1,
      updatedAt: expect.any(String),
    });
    expect(await as.mutation(campaign.save, draft)).toEqual(first);
    expect(await get()).toEqual([first]);
    await expect(as.mutation(campaign.save, { ...draft, name: draft.name.toUpperCase(), steps: [call] })).rejects.toThrow(
      /different name/,
    );
    const second = await as.mutation(campaign.save, { ...draft, name: "Walkthrough" });
    expect(await get()).toEqual([second, first]);
    const edit = { ...draft, id: first.id, revision: 1, name: "Check requirements", steps: [call] };
    const updated = await as.mutation(campaign.save, edit);
    expect(updated).toMatchObject({ id: first.id, revision: 2, name: edit.name, steps: [call] });
    await expect(as.mutation(campaign.save, edit)).rejects.toThrow(/changed/);
    await expect(as.mutation(campaign.save, { ...edit, revision: 2, name: second.name })).rejects.toThrow(/different name/);
    expect(await get()).toEqual([updated, second]);
    expect(await snapshot()).toEqual(before);
  },
);

test("direct reads and saves require the sole platform owner and pinned company, including after access changes", async () => {
  const { t, as, get, other, userId, draft, scope, foreignList } = await fixture();
  const assistant = t.withIdentity({ issuer: "fieldquote-assistant", subject: userId + "|assistant:other" });
  for (const client of [other.as, assistant, t]) {
    await expect(client.query(campaign.plans, scope)).rejects.toThrow();
    await expect(client.mutation(campaign.save, draft)).rejects.toThrow();
  }
  const foreign = { organizationId: other.organizationId, listId: foreignList };
  await expect(as.query(campaign.plans, foreign)).rejects.toThrow();
  await expect(as.mutation(campaign.save, { ...draft, ...foreign })).rejects.toThrow();
  await expect(as.query(campaign.plans, { ...scope, listId: foreignList })).rejects.toThrow();
  await as.mutation(campaign.save, draft);
  vi.stubEnv("OUTREACH_INBOX_ORG_ID", "");
  await expect(get()).rejects.toThrow();
  await expect(as.mutation(campaign.save, draft)).rejects.toThrow();
  vi.stubEnv("OUTREACH_INBOX_ORG_ID", scope.organizationId);
  await signUp(t, "another@example.test", { role: "super_admin" });
  await expect(get()).rejects.toThrow();
  await expect(as.mutation(campaign.save, draft)).rejects.toThrow();
});

test("membership and list access are rechecked atomically and plans cannot move between lists", async () => {
  const { t, as, draft, contactId, second, foreign, member, get } = await fixture();
  const first = await as.mutation(campaign.save, draft);
  const edit = { ...draft, id: first.id, revision: first.revision };
  await expect(as.mutation(campaign.save, { ...edit, listId: second })).rejects.toThrow(/original list/);
  await expect(as.mutation(campaign.save, { ...draft, listId: second })).rejects.toThrow(/no longer/);
  await expect(as.mutation(campaign.save, { ...edit, contactIds: [contactId, foreign] })).rejects.toThrow(/no longer/);
  await t.run(({ db }) => db.patch(contactId, { listIds: [] }));
  await expect(as.mutation(campaign.save, edit)).rejects.toThrow(/no longer/);
  await t.run(async ({ db }) => {
    await db.patch(contactId, { listIds: [draft.listId] });
    await db.delete(member);
  });
  await expect(as.mutation(campaign.save, edit)).rejects.toThrow(/no longer/);
  expect(await get()).toEqual([first]);
  await t.run(({ db }) => db.patch(draft.listId, { archivedAt: at }));
  await expect(get()).rejects.toThrow(/Restore/);
  await expect(as.mutation(campaign.save, edit)).rejects.toThrow(/Restore/);
});

test("Opt-outs, paused follow-up and unmatched number stops prevent even a direct audience save", async () => {
  const {
    t,
    as,
    get,
    draft,
    contactId,
    scope: { organizationId },
  } = await fixture();
  await as.mutation(api.inbox.manage, { organizationId, contactId, revision: 0, edit: { kind: "pause" } });
  await expect(as.mutation(campaign.save, draft)).rejects.toThrow(/paused/);
  await as.mutation(api.inbox.manage, { organizationId, contactId, revision: 1, edit: { kind: "resume" } });
  const stop = await t.run(({ db }) =>
    db.insert("emailOptOuts", { organizationId, email: "office@example.test", at, how: "reply" }),
  );
  await expect(as.mutation(campaign.save, draft)).rejects.toThrow(/blocked/);
  await t.run(async ({ db }) => {
    await db.delete(stop);
    await db.insert("inboxEvents", {
      organizationId,
      phone: "+14325550101",
      direction: "in",
      channel: "text",
      status: "Received",
      body: "STOP",
      at,
      stop: true,
    });
  });
  await expect(as.mutation(campaign.save, draft)).rejects.toThrow(/blocked/);
  expect(await get()).toEqual([]);
});

test("rejects malformed steps, duplicate contacts and invalid revisions without partial records", async () => {
  const { as, draft, get } = await fixture();
  const invalid = [
    { name: "  " },
    { name: "A".repeat(81) },
    { revision: 1 },
    { contactIds: [] },
    { contactIds: [...draft.contactIds, ...draft.contactIds] },
    { steps: [] },
    { steps: Array(7).fill(call) },
    { steps: [text] },
    { steps: [call, text, email] },
    { steps: [call, { ...call, day: 1.5 }] },
    { steps: [call, { ...text, day: 31 }] },
    { steps: [{ ...call, body: " " }] },
    { steps: [{ ...email, subject: " " }] },
    { steps: [{ ...email, subject: "A\nB" }] },
    { steps: [{ ...email, subject: "A".repeat(151) }] },
    { steps: [{ ...call, body: "A".repeat(2001) }] },
  ];
  for (const fields of invalid) await expect(as.mutation(campaign.save, { ...draft, ...fields })).rejects.toThrow();
  expect(await get()).toEqual([]);
});

test("a full 100-contact audience can be saved, while 101 contacts are rejected", { timeout: 20000 }, async () => {
  const { t, as, draft, base, scope, get } = await fixture();
  const ids = await t.run(async ({ db }) =>
    Promise.all(
      Array.from({ length: 100 }, async (_, i) => {
        const contactId = await db.insert("outreachContacts", { ...base, key: "sample-" + i, listIds: [scope.listId] });
        await db.insert("outreachMembers", { ...scope, contactId });
        return contactId;
      }),
    ),
  );
  const full = await as.mutation(campaign.save, { ...draft, contactIds: ids });
  expect(full.contactIds).toEqual(ids);
  await expect(as.mutation(campaign.save, { ...draft, contactIds: [...ids, ...draft.contactIds] })).rejects.toThrow(/100/);
  expect(await get()).toEqual([full]);
});

test("managed access follows the platform owner's current mailbox without changing company roles", async () => {
  const {
    t,
    as,
    userId,
    draft,
    scope: { organizationId },
    get,
  } = await fixture();
  const mailboxId = await t.run(async ({ db }) => {
    const membership = await db
      .query("memberships")
      .withIndex("by_organization_and_user", (q) => q.eq("organizationId", organizationId).eq("userId", userId))
      .unique();
    await db.delete(membership!._id);
    return db.insert("mailboxes", {
      organizationId,
      userId,
      email: "sender@example.test",
      dailyCap: 5,
      connectedAt: at,
      refreshTokenEnc: "fixture",
    });
  });
  const saved = await as.mutation(campaign.save, draft);
  expect(await get()).toEqual([saved]);
  await t.run(({ db }) => db.patch(mailboxId, { revokedAt: at }));
  await expect(get()).rejects.toThrow(/unavailable/);
  await expect(as.mutation(campaign.save, { ...draft, id: saved.id, revision: 1 })).rejects.toThrow(/unavailable/);
});

test("the per-list bound keeps existing plans editable and never drops an older plan", async () => {
  const { t, as, draft, userId, scope, second, get } = await fixture();
  await t.run(async ({ db }) => {
    for (let i = 1; i <= 50; i++)
      await db.insert("inboxCampaigns", { ...draft, name: "Plan " + i, by: userId, updatedAt: at, revision: 1 });
  });
  const saved = await get();
  expect(saved).toHaveLength(50);
  await expect(as.mutation(campaign.save, draft)).rejects.toThrow(/50 plans/);
  const edited = await as.mutation(campaign.save, { ...draft, id: saved[49].id, revision: 1 });
  expect((await get())[0]).toEqual(edited);
  expect(await as.query(campaign.plans, { ...scope, listId: second })).toEqual([]);
});

test("an incoming reply before saving or a completed conversation holds the contact without losing the saved draft", async () => {
  const {
    t,
    as,
    draft,
    get,
    contactId,
    scope: { organizationId },
  } = await fixture();
  const initial = await as.mutation(campaign.save, draft);
  const edited = { ...draft, id: initial.id, revision: 1, name: "Revised" };
  await as.mutation(api.inbox.manage, { organizationId, contactId, revision: 0, edit: { kind: "complete" } });
  await expect(as.mutation(campaign.save, edited)).rejects.toThrow(/on hold/);
  await as.mutation(api.inbox.manage, { organizationId, contactId, revision: 1, edit: { kind: "reopen" } });
  await t.run(({ db }) =>
    db.insert("inboxEvents", {
      organizationId,
      contactId,
      at,
      channel: "email",
      direction: "in",
      status: "Reply",
      body: "Where can we meet?",
    }),
  );
  await expect(as.mutation(campaign.save, edited)).rejects.toThrow(/on hold/);
  expect(await get()).toEqual([initial]);
});
