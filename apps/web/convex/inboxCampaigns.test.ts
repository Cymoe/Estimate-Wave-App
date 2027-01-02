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
  // Each message is within the character limit, but the combined encoded
  // payload would leave insufficient room for the document envelope.
  const large = ids.map((contactId, i) => ({
    contactId,
    to: "person" + i + "@example.test",
    step: 1,
    subject: "Sample",
    body: "Example" + "\u0001".repeat(1400),
  }));
  await expect(as.mutation(campaign.save, { ...draft, contactIds: ids, personal: large })).rejects.toThrow(/too much saved copy/);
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

const ramp = { revision: 3, mailboxIds: [41, 42], start: 5, increase: 5, cap: 20 };
const copy = {
  step: 1,
  to: "office@example.test",
  subject: "Vendor list at the office",
  body: "Hi Sam,\n\nWho reviews vendor paperwork?",
};

async function withMailboxes() {
  const data = await fixture();
  const {
    t,
    scope: { organizationId },
    userId,
    contactId,
  } = data;
  vi.stubEnv("MAILBOX_KEY", btoa("x".repeat(32)));
  const connection = await t.run(async ({ db }) => {
    const mailboxId = await db.insert("mailboxes", {
      organizationId,
      userId,
      email: "owner@example.test",
      dailyCap: 5,
      connectedAt: at,
      refreshTokenEnc: "fixture",
    });
    return db.insert("inboxSmartleadConnections", {
      organizationId,
      userId,
      mailboxId,
      revision: 3,
      keyEnc: "fixture",
      checkedAt: new Date().toISOString(),
      mailboxes: [
        { id: 41, email: "west@example.test", cap: 25, active: true },
        { id: 42, email: "east@example.test", cap: 20, active: true },
        { id: 43, email: "off@example.test", cap: 30, active: false },
      ],
    });
  });
  return { ...data, connection, personal: [{ ...copy, contactId }] };
}

test("a mailbox selection, ramp and exact individual email round trip as a private draft only", async () => {
  const { t, as, draft, connection, personal, get } = await withMailboxes();
  const snapshot = () =>
    t.run(async ({ db }) => ({
      connection: await db.get(connection),
      mailboxes: await db.query("mailboxes").collect(),
      emails: await db.query("outreachEmails").collect(),
      toolLeads: await db.query("sendLeads").collect(),
      jobs: await db.system.query("_scheduled_functions").collect(),
    }));
  const before = await snapshot();
  const input = { ...draft, delivery: ramp, personal };
  const saved = await as.mutation(campaign.save, input);
  expect(saved).toMatchObject({ personal, delivery: ramp, revision: 1 });
  expect(await as.mutation(campaign.save, input)).toEqual(saved);
  expect(await get()).toEqual([saved]);
  await expect(as.mutation(campaign.save, { ...input, delivery: { ...ramp, start: 1 } })).rejects.toThrow(/different name/);
  await expect(as.mutation(campaign.save, { ...input, personal: [{ ...personal[0], body: "Another note." }] })).rejects.toThrow(
    /different name/,
  );
  const revised = await as.mutation(campaign.save, {
    ...input,
    id: saved.id,
    revision: 1,
    delivery: { ...ramp, increase: 0 },
    personal: [{ ...personal[0], body: "Another note." }],
  });
  expect(revised.personal?.[0].body).toBe("Another note.");
  expect(revised.delivery?.increase).toBe(0);
  const cleared = await as.mutation(campaign.save, { ...draft, id: saved.id, revision: 2, personal: [] });
  expect(cleared.delivery).toBeUndefined();
  expect(cleared.personal).toBeUndefined();
  expect(await get()).toEqual([cleared]);
  expect(await snapshot()).toEqual(before);
});

test("only a current, active, explicitly selected sender can be planned within its own provider limit", async () => {
  const { t, as, draft, connection, get } = await withMailboxes();
  for (const change of [
    { mailboxIds: [] },
    { mailboxIds: [41, 41] },
    { mailboxIds: [9999] },
    { mailboxIds: [43] },
    { mailboxIds: Array.from({ length: 11 }, (_, i) => i + 1) },
    { mailboxIds: [41.1] },
    { revision: 2 },
    { start: 0 },
    { start: 4.5 },
    { start: 21 },
    { increase: -1 },
    { increase: 21 },
    { increase: 2.5 },
    { cap: 10.1 },
    { cap: 0 },
    { cap: 21 },
    { cap: 201 },
  ])
    await expect(as.mutation(campaign.save, { ...draft, delivery: { ...ramp, ...change } })).rejects.toThrow();
  await expect(as.mutation(campaign.save, { ...draft, steps: [call], delivery: ramp })).rejects.toThrow(/email step/);
  expect(await get()).toEqual([]);
  const saved = await as.mutation(campaign.save, { ...draft, delivery: { ...ramp, mailboxIds: [41], cap: 25 } });
  await t.run(({ db }) => db.patch(connection, { revision: 4 }));
  await expect(as.mutation(campaign.save, { ...draft, delivery: ramp, id: saved.id, revision: 1 })).rejects.toThrow();
  expect(await get()).toEqual([saved]);
  const unlinked = await as.mutation(campaign.save, { ...draft, id: saved.id, revision: 1 });
  expect(unlinked.delivery).toBeUndefined();
});

test("personal copy is bound to the selected contact, current primary address and email step", async () => {
  const { t, as, draft, contactId, foreign, get } = await fixture();
  const message = { ...copy, contactId };
  for (const change of [
    { contactId: foreign },
    { step: -1 },
    { step: 0 },
    { step: 1.2 },
    { step: 2 },
    { step: 3 },
    { to: "other@example.test" },
    { to: copy.to + "\n" },
    { to: "" },
    { subject: "\nSubject" },
    { subject: " " },
    { subject: "A".repeat(151) },
    { body: "A".repeat(2001) },
    { body: " " },
    { subject: "{{company}}" },
    { body: "Hello {{contact}}" },
    { body: "From [name needed]" },
  ])
    await expect(as.mutation(campaign.save, { ...draft, personal: [{ ...message, ...change }] })).rejects.toThrow();
  await expect(as.mutation(campaign.save, { ...draft, personal: [message, message] })).rejects.toThrow(/one personal/);
  await expect(as.mutation(campaign.save, { ...draft, personal: Array(101).fill(message) })).rejects.toThrow(/100/);
  expect(await get()).toEqual([]);
  const input = {
    ...draft,
    personal: [
      { ...message, to: "  OFFICE@example.test " },
      { ...message, step: 2 },
    ],
    steps: [call, email, email],
  };
  const saved = await as.mutation(campaign.save, input);
  expect(saved.personal).toEqual([message, { ...message, step: 2 }]);
  await t.run(({ db }) =>
    db.patch(contactId, {
      emails: [
        { email: "new@example.test", source: "test" },
        { email: copy.to, source: "test" },
      ],
    }),
  );
  await expect(as.mutation(campaign.save, input)).rejects.toThrow(/recipient changed/);
  await expect(as.mutation(campaign.save, { ...input, id: saved.id, revision: 1 })).rejects.toThrow(/recipient changed/);
  expect(await get()).toEqual([saved]);
});

test("shared recipient addresses and new opt-outs block mailbox plans and personal copy", async () => {
  const { t, as, draft, scope, base, get, personal } = await withMailboxes();
  const otherId = await t.run(async ({ db }) => {
    const contactId = await db.insert("outreachContacts", {
      ...base,
      key: "shared",
      listIds: [scope.listId],
      emails: [{ email: "OFFICE@example.test", source: "test" }],
    });
    await db.insert("outreachMembers", { ...scope, contactId });
    return contactId;
  });
  const contactIds = [...draft.contactIds, otherId];
  await expect(as.mutation(campaign.save, { ...draft, contactIds, personal })).rejects.toThrow(/one contact per email/);
  await expect(as.mutation(campaign.save, { ...draft, contactIds, delivery: ramp })).rejects.toThrow(/one contact per email/);
  const input = { ...draft, delivery: ramp, personal };
  const saved = await as.mutation(campaign.save, input);
  await t.run(({ db }) =>
    db.insert("emailOptOuts", {
      organizationId: scope.organizationId,
      email: copy.to,
      at,
      how: "reply",
    }),
  );
  await expect(as.mutation(campaign.save, input)).rejects.toThrow(/blocked/);
  expect(await get()).toEqual([saved]);
});

test("a reply logged through Conversations holds the campaign, ignoring other organizations and duplicate snapshots", async () => {
  const { t, as, other, scope, contactId, draft } = await fixture();
  const { organizationId } = scope;
  await t.run(async ({ db }) => {
    await db.insert("ownerLog", { organizationId: other.organizationId, contactId, kind: "text_in", words: "Unrelated", at });
  });
  const saved = await as.mutation(campaign.save, draft);
  await t.run(async ({ db }) => {
    await db.patch(contactId, { email: { state: "replied", at, replyText: "Which service?" } });
    await db.insert("ownerLog", { organizationId, contactId, kind: "reply", words: "Which service?", at });
    await db.insert("ownerLog", { organizationId, contactId, kind: "text_in", words: "Can we talk?", at: "2026-02-02T00:00:00Z" });
  });
  const page = await as.query(api.inbox.page, { ...scope, day: "2026-02-03", cursor: null });
  expect(page.rows[0].events.map(e => e.body)).toEqual(["Which service?", "Can we talk?"]);
  await expect(as.mutation(campaign.save, { ...draft, id: saved.id, revision: saved.revision })).rejects.toThrow(/hold/);
});
