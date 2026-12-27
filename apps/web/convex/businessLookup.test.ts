import { afterEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { FREE_LOOKUPS } from "./lib/outreach";
import { setup, signUp } from "./test.setup";

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const at = "2026-12-21T18:00:00.000Z";
const locked = { status: "locked" } as const;
const failed = { status: "failed", at } as const;
const found = { status: "found", source: "csv", at } as const;
const person = { name: "Alex Example", title: "President", source: "csv" };
const phones = [{ number: "4325550100", type: "unknown" as const, line: "work" as const, source: "csv" }];
const emails = [{ email: "office@air.example", source: "csv" }];
const research = { question: "Call notes", answer: "Ask about service.", sources: [], at };
const all = ["person", "phone", "email", "research"] as const;

async function fixture(owner = false) {
  vi.useFakeTimers({ now: Date.parse(at) });
  vi.stubGlobal("fetch", vi.fn(async () => { throw Error("Unexpected lookup"); }));
  const t = setup();
  const { as, userId, organizationId } = await signUp(t, "owner@air.example", owner ? { role: "super_admin" } : {});
  const listId = await t.run(async ctx => {
    await ctx.db.patch(organizationId, { toolsUnlockedAt: at, walletBalanceCents: 5000, outreachFreeUsed: FREE_LOOKUPS });
    return ctx.db.insert("outreachLists", { organizationId, title: "Imported", definition: { county: "Texas", who: "custom" },
      createdAt: at, createdBy: userId, rowCount: 0, done: 0, truncated: false });
  });
  const contactId = await t.run(ctx => ctx.db.insert("outreachContacts", {
    organizationId, name: "Example Air", company: "Example Air", key: "business:import:example", kinds: ["custom"],
    listIds: [listId], status: "new", createdAt: at, updatedAt: at, why: "Test", mailing: {}, properties: 0, totalValueCents: 0,
  }));
  const patch = (data: Partial<Doc<"outreachContacts">>) => t.run(ctx => ctx.db.patch(contactId, data));
  const link = async (contactName?: string, email?: string) => {
    const phone = phones[0].number;
    await patch({ key: "business:" + phone });
    return await t.run(ctx => ctx.db.insert("prospects", {
      organizationId, contactId, company: "Example Air", trade: "commercial hvac", phone, importId: "test-list",
      notes: 'Ask for Jordan Example, Director. “What happens next?”', contactName, email,
      createdBy: userId, place: 1, status: "to_call", createdAt: at, updatedAt: at,
    }));
  };
  const queue = () => t.run(ctx => ctx.db.query("outreachQueue").collect());
  const read = () => t.run(async ctx => (await ctx.db.get(contactId))!);
  const start = (fields: typeof all[number][] = [...all]) => as.mutation(api.outreach.enrich,
    { organizationId, contactIds: [contactId], fields, bulk: true, listId });
  const activate = async () => {
    const [job] = await queue();
    await t.run(ctx => ctx.db.patch(job._id, { state: "active" }));
    return { contactId, queueId: job._id, listId, budgetId: job.budgetId! };
  };
  return { as, t, organizationId, contactId, listId, start, queue, link, read, patch, activate };
}

test.each(all)("only the missing %s enters a bulk job and a bundled reply cannot replace other columns", async field => {
  const { t, contactId, start, patch, queue, read, activate } = await fixture();
  const data = { person, phones, emails, research };
  const key = field === "phone" ? "phones" : field === "email" ? "emails" : field;
  await patch({ ...data, [key]: undefined, enrichment: { person: found, phone: found, email: found, research: found, [field]: locked } });
  const before = await read();
  expect(await start()).toMatchObject({ queued: 1 });
  expect(await queue()).toMatchObject([{ fields: [field] }]);
  expect(await t.query(internal.outreach.contactForTrace, { contactId })).toMatchObject({ fields: [field] });
  const { queueId } = await activate();
  const replacement = { person: { name: "Casey Example", source: "shared" }, phones: [{ ...phones[0], number: "4325550101" }],
    emails: [{ ...emails[0], email: "other@air.example" }], research: { ...research, answer: "Other answer" } };
  for (const f of all) await t.mutation(internal.outreach.recordEnrichment,
    { queueId, contactId, field: f, source: "shared", ...replacement });
  const after = await read();
  expect(after).toMatchObject({ ...data, [key]: replacement[key] });
  for (const f of all) if (f !== field) expect(after.enrichment?.[f]).toEqual(before.enrichment?.[f]);
  expect(await start()).toMatchObject({ queued: 0, costCents: 0 });
  expect(fetch).not.toHaveBeenCalled();
});

test("a legacy call contact protects its linked record, with no inference from the script", async () => {
  const { t, contactId, start, link, queue, read } = await fixture();
  const id = await link("Caller Example", "saved@air.example");
  expect(await start(["phone", "email", "person"])).toMatchObject({ queued: 0, costCents: 0 });
  expect(await queue()).toEqual([]);
  await t.run(ctx => ctx.db.patch(id, { email: undefined }));
  await start(["email", "person"]);
  expect(await t.query(internal.outreach.contactForTrace, { contactId })).toMatchObject({
    person: { name: "Caller Example" }, fields: ["email"],
  });
  expect((await read()).person).toBeUndefined();
  await t.run(ctx => ctx.db.patch(id, { contactName: undefined }));
  await start(["person"]);
  expect((await queue()).map(q => q.fields)).toEqual([["email"], ["person"]]);
});

test("an existing business value outranks failed or unchecked status, including owner and staff retries", async () => {
  const { as, t, contactId, organizationId, start, queue, patch, read } = await fixture(true);
  await patch({ phones, emails, person, research, enrichment: {
    person: failed, email: failed, phone: { ...found, unchecked: true }, research: locked,
  } });
  const before = await read();
  expect(await start()).toMatchObject({ queued: 0, costCents: 0 });
  expect(await as.mutation(api.outreach.retryFailed, { organizationId, dryRun: true })).toMatchObject({ asked: 0 });
  expect(await t.mutation(internal.outreach.retryNobody, { before: "2027-01-01" })).toMatchObject({ asked: 0 });
  expect(await t.mutation(internal.outreach.setPersonFromResearch, { contactId, name: "Another Example" })).toBe(false);
  expect(await read()).toEqual(before);
  expect(await queue()).toEqual([]);
  expect(await t.run(ctx => ctx.db.query("outreachBudgets").collect())).toEqual([]);
});

test("data saved during a lookup prevents reservations, screening, retries and charges even with a stale running marker", async () => {
  const { t, contactId, listId, organizationId, start, activate, read, patch, queue } = await fixture();
  await start();
  const { queueId, budgetId } = await activate();
  await patch({ person, phones, emails, research });
  expect(await t.query(internal.outreach.lookupCurrent, { contactId, queueId, listId })).toBe(false);
  expect(await t.query(internal.outreach.contactForTrace, { contactId })).toBeNull();
  expect(await t.mutation(internal.outreachCosts.reserve, { queueId, budgetId, source: "batchdata", units: 1 })).toMatchObject({ ok: false });
  expect(await t.mutation(internal.outreach.tryAgainLater, {
    contactId, queueId, field: "phone", attempt: 0, source: "batchdata", tries: [], emailTries: [],
  })).toEqual([]);
  await t.mutation(internal.outreachDnc.stage, { queueId, screen: { source: "batchdata", tries: [], phones } });
  for (const field of all) await t.mutation(internal.outreach.recordEnrichment, {
    contactId, field, queueId, source: "vendor", person: { name: "Other Example", source: "vendor" },
    phones: [{ ...phones[0], number: "4325550199" }], emails: [{ ...emails[0], email: "other@air.example" }],
    research: { ...research, answer: "Replacement" },
  });
  expect(await read()).toMatchObject({ person, phones, emails, research,
    enrichment: { person: found, phone: found, email: found, research: found } });
  expect(await queue()).toMatchObject([{ fields: [] }]);
  expect(await t.run(ctx => ctx.db.query("outreachDncBatches").collect())).toEqual([]);
  expect(await t.run(ctx => ctx.db.get(organizationId))).toMatchObject({ walletBalanceCents: 5000, outreachFreeUsed: FREE_LOOKUPS });
  expect(fetch).not.toHaveBeenCalled();
});

test("a complete linked contact stays out of the free pass and the paid batch after it", async () => {
  const { as, t, organizationId, contactId, link, read } = await fixture();
  vi.stubEnv("OUTREACH_FREE_DISCOVERY", "on");
  await link("Caller Example", "saved@air.example");
  const before = await read();
  await as.mutation(api.freePass.start, { organizationId, contactIds: [contactId], title: "Imported" });
  await t.finishAllScheduledFunctions(() => vi.runAllTimers());
  expect(await read()).toEqual(before);
  expect(await t.run(ctx => ctx.db.query("outreachFreePasses").first())).toMatchObject({
    state: "done", missing: [], emailOnly: [], screen: [], noEmail: 0,
  });
  expect(fetch).not.toHaveBeenCalled();
});

test("a caller saving a contact while a job is running prevents a second provider or a late save", async () => {
  const { t, contactId, listId, link, read, start, activate } = await fixture();
  const id = await link();
  await start(["person", "email"]);
  const { queueId } = await activate();
  await t.run(ctx => ctx.db.patch(id, { contactName: "Caller Example", email: "saved@air.example" }));
  expect(await t.query(internal.outreach.lookupCurrent, { contactId, queueId, listId })).toBe(false);
  for (const field of ["person", "email"] as const)
    await t.mutation(internal.outreach.recordEnrichment, { contactId, queueId, field, source: "vendor", person, emails });
  const after = await read();
  expect(after.person).toBeUndefined();
  expect(after.emails).toBeUndefined();
  expect(await t.run(ctx => ctx.db.get(id))).toMatchObject({ contactName: "Caller Example", email: "saved@air.example" });
  expect(await start(["person", "email"])).toMatchObject({ queued: 0 });
});

test("a worker that exits before a request releases superseded fields without failing or buying them", async () => {
  const { t, contactId, start, activate, read, patch, queue } = await fixture();
  await start(["phone"]);
  const { queueId } = await activate();
  await patch({ phones });
  expect(await t.query(internal.outreach.contactForTrace, { contactId })).toBeNull();
  await t.mutation(internal.outreach.lookupDone, { queueId });
  expect(await queue()).toEqual([]);
  expect(await read()).toMatchObject({ phones, enrichment: { phone: found } });
  expect(await t.mutation(internal.outreach.giveUp, { contactId, queueId, fields: ["phone"], at })).toEqual({ failed: 0 });
  expect(fetch).not.toHaveBeenCalled();
});
