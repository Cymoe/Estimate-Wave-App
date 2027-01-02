import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { setup, signUp } from "./test.setup";

type T = ReturnType<typeof setup>;
type ListId = Id<"outreachLists">;
const AT = "2026-11-01T00:00:00.000Z";
const LOCKED = { phone: { status: "locked" }, email: { status: "locked" }, person: { status: "locked" } };
const FOUND = { ...LOCKED, phone: { status: "found", source: "batchdata", chargedCents: 25, at: AT } };
const phone = (number: string, over = {}) => ({ number, type: "mobile", source: "batchdata", ...over });

beforeEach(() => void vi.useFakeTimers({ now: new Date("2026-12-08T18:00:00Z") }));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});
const settle = (t: T) => t.finishAllScheduledFunctions(vi.runAllTimers);

async function world() {
  const t = setup();
  const boss = await signUp(t, "boss@webb.example", { role: "super_admin" });
  await t.run((ctx) => ctx.db.patch(boss.organizationId, { toolsUnlockedAt: AT, name: "Sample Builders", walletBalanceCents: 500 }));
  const land = (await boss.as.mutation(api.marketplace.createCompany, { data: { name: "Sample Land Co", accountType: "real_estate", leadTrades: ["roofing"] } }))!;
  const list = (title: string, who = "land", over = {}) =>
    t.run((ctx) => ctx.db.insert("outreachLists", { organizationId: boss.organizationId, title, definition: { county: "Midland", who }, rowCount: 0, done: 0, truncated: false, createdBy: boss.userId, createdAt: AT, ...over } as never)) as Promise<ListId>;
  const owner = (name: string, listIds: ListId[], over: Record<string, unknown> = {}, organizationId = boss.organizationId) =>
    t.run(async (ctx) => {
      const id = await ctx.db.insert("outreachContacts", {
        organizationId, key: `k-${name}`, name, mailing: { address: "1 MAIN ST", city: "MIDLAND", state: "TX", zip: "79701" }, properties: 1, totalValueCents: 100, why: "Owns land",
        kinds: ["land"], listIds, onLists: listIds.length, status: "new", enrichment: LOCKED, createdAt: AT, ...over,
      } as never);
      for (const listId of listIds) {
        await ctx.db.insert("outreachMembers", { organizationId, listId, contactId: id });
        const l = (await ctx.db.get(listId))!;
        await ctx.db.patch(listId, { rowCount: l.rowCount + 1 });
      }
      return id;
    });
  const move = async (listIds: ListId[]) => {
    await boss.as.mutation(api.moveLists.start, { toId: land._id, fromId: boss.organizationId, listIds });
    await settle(t);
    return (await boss.as.query(api.moveLists.latest, { toId: land._id }))!;
  };
  const all = () => t.run(async (ctx) => (await ctx.db.query("outreachContacts").collect()).map((c) => ({ ...c, here: c.organizationId === boss.organizationId })));
  return { t, boss, old: boss.organizationId, land: land._id, list, owner, move, all };
}

describe("a real estate account", () => {
  it("is set only by the platform owner: tools on, no trades, theirs, an empty wallet", async () => {
    const { t, boss, land } = await world();
    const saved = (await t.run((ctx) => ctx.db.get(land)))!;
    expect(saved).toMatchObject({ accountType: "real_estate", leadTrades: [], walletBalanceCents: 0 });
    expect(saved.toolsUnlockedAt).toBeTruthy();
    expect(await boss.as.query(api.organizations.myRole, { id: land })).toBe("owner");
    // A company can't make itself one.
    const other = await signUp(t, "roof@co.example");
    await other.as.mutation(api.organizations.update, { id: other.organizationId, data: { accountType: "real_estate", name: "Roof Co" } });
    const made = await other.as.mutation(api.organizations.create, { data: { name: "Mine", accountType: "real_estate" } });
    for (const id of [other.organizationId, made!._id]) expect((await t.run((ctx) => ctx.db.get(id)))?.accountType).toBeUndefined();
    await expect(other.as.mutation(api.marketplace.createCompany, { data: { name: "X", accountType: "real_estate" } })).rejects.toThrow();
  });

  it("is made once by the owner's private channel, and never takes over another company", async () => {
    const { t } = await world();
    expect(await t.mutation(internal.marketplace.realEstateAccount, { company: "Second Land" })).toEqual({ state: "created", ready: true });
    expect(await t.mutation(internal.marketplace.realEstateAccount, { company: "Second Land" })).toEqual({ state: "existing", ready: true });
    await expect(t.mutation(internal.marketplace.realEstateAccount, { company: "Sample Builders" })).rejects.toThrow("Another kind");
  });
});

describe("moving lists to it", () => {
  it("offers the owner lists, never the business call lists", async () => {
    const { boss, land, list } = await world();
    const a = await list("Land");
    await list("Roofs", "commercial");
    await list("Call these", "custom", { prospectTrade: "roofing" });
    const [from] = await boss.as.query(api.moveLists.sources, { toId: land });
    expect(from.name).toBe("Sample Builders");
    expect(from.lists.map((l) => [l.title, l.realEstate]).sort()).toEqual([["Land", true], ["Roofs", false]]);
    expect(from.lists.find((l) => l.title === "Land")!.id).toBe(a);
  });

  it("moves each owner's own record with everything on it, in small steps", async () => {
    vi.stubEnv("MOVE_LISTS_PAGE", "2");
    const { t, boss, old, land, list, owner, move, all } = await world();
    const [a, b] = [await list("Land"), await list("Likely", "likely_seller")];
    const ids = [];
    for (let i = 0; i < 5; i++) ids.push(await owner(`OWNER ${i}`, i === 0 ? [a, b] : i < 4 ? [a] : [b], { phones: [phone(`432555010${i}`, i === 1 ? { dnc: true } : {})], enrichment: FOUND, note: i === 2 ? "Call after five" : undefined, status: i === 3 ? "skip" : "new" }));
    await t.run(async (ctx) => {
      await ctx.db.insert("ownerTexts", { organizationId: old, contactId: ids[0], phone: "4325550100", userId: boss.userId, at: AT, outcome: "sent" });
      const orderId = await ctx.db.insert("letterOrders", { organizationId: old, userId: boss.userId, at: AT, count: 1, cents: 256, state: "placed" });
      await ctx.db.insert("ownerLog", { organizationId: old, contactId: ids[0], kind: "note", words: "Hi", at: AT });
      await ctx.db.insert("ownerThreads", { organizationId: old, contactId: ids[0], lastAt: AT, lastKind: "note", line: "Note: Hi" });
      await ctx.db.insert("letterMails", { organizationId: old, contactId: ids[0], key: "OWNER 0|1 MAIN ST|79701", orderId, at: AT });
      const parcelId = await ctx.db.insert("parcels", { county: "Midland", cadId: "T1", useCode: "D1", siteAddress: "RURAL", addressKey: "RURAL", owner: "OWNER 0", mailing: {}, companyOwned: false, ownerOccupied: false, importedAt: AT } as never);
      await ctx.db.insert("landDeals", { organizationId: old, contactId: ids[0], parcelId, input: { stage: "offered", comps: [] }, version: 1, history: [], followUpOrder: "Y", updatedAt: AT, updatedBy: boss.userId } as never);
    });
    const before = await all();
    const done = await move([a, b]);
    expect(done).toMatchObject({ status: "done", from: "Sample Builders", before: { owners: 5, phones: 5, notes: 1 }, after: { owners: 5, phones: 5, notes: 1 } });
    const after = await all();
    expect(after.map((c) => c._id)).toEqual(before.map((c) => c._id));
    for (const c of after) {
      const was = before.find((x) => x._id === c._id)!;
      expect(c).toMatchObject({ organizationId: land, phones: was.phones, enrichment: was.enrichment, status: was.status, listIds: was.listIds });
      expect(c.note).toBe(was.note);
    }
    await t.run(async (ctx) => {
      for (const table of ["outreachMembers", "ownerTexts", "letterMails", "ownerLog", "ownerThreads", "landDeals", "outreachLists"] as const)
        for (const row of await ctx.db.query(table).collect()) expect(row.organizationId).toBe(land);
      // Nothing looked up, nothing charged.
      expect(await ctx.db.query("outreachQueue").collect()).toEqual([]);
      expect(await ctx.db.query("walletTransactions").collect()).toEqual([]);
      expect((await ctx.db.get(old))!.walletBalanceCents).toBe(500);
    });
    expect((await boss.as.query(api.outreach.lists, { organizationId: old })).length).toBe(0);
    expect((await boss.as.query(api.outreach.lists, { organizationId: land })).map((l) => l.rowCount).sort()).toEqual([2, 4]);
  });

  it("keeps an owner in both when a list with them, or their lead, stays behind", async () => {
    const { t, boss, old, land, list, owner, move, all } = await world();
    const [a, roofs] = [await list("Land"), await list("Roofs", "commercial")];
    const shared = await owner("SHARED", [a, roofs], { phones: [phone("4325550101", { dnc: true })], note: "Nice", kinds: ["land", "commercial"], enrichment: FOUND });
    const leadId = await t.run((ctx) => ctx.db.insert("leads", { organizationId: old, userId: boss.userId, name: "Lead", status: "new", createdAt: AT, updatedAt: AT } as never));
    const lead = await owner("LEAD", [a], { leadId, status: "lead", phones: [phone("4325550102")] });
    expect(await move([a])).toMatchObject({ status: "done", after: { owners: 2, phones: 2, notes: 1 } });
    const rows = await all();
    expect(rows.length).toBe(4);
    expect(rows.find((c) => c._id === shared)).toMatchObject({ here: true, listIds: [roofs], kinds: ["commercial"], onLists: 1, note: "Nice" });
    expect(rows.find((c) => c.name === "SHARED" && !c.here)).toMatchObject({ organizationId: land, listIds: [a], kinds: ["land"], note: "Nice", phones: [phone("4325550101", { dnc: true })], enrichment: FOUND });
    expect(rows.find((c) => c._id === lead)).toMatchObject({ here: true, listIds: [], leadId, status: "lead" });
    const copy = rows.find((c) => c.name === "LEAD" && !c.here)!;
    expect([copy.leadId, copy.status, copy.phones?.length]).toEqual([undefined, "new", 1]);
  });

  it("joins an owner the new account already has, losing nothing from either", async () => {
    const { land, list, owner, move, all } = await world();
    const a = await list("Land");
    await owner("SAME", [a], { phones: [phone("4325550101", { dnc: true }), phone("4325550102")], note: "Old note", status: "skip", enrichment: FOUND });
    await owner("SAME", [], { phones: [phone("(432) 555-0101")], note: "New note" }, land);
    expect((await move([a])).status).toBe("done");
    const [joined] = (await all()).filter((c) => !c.here);
    expect(joined).toMatchObject({ note: "New note\nOld note", status: "skip", listIds: [a], enrichment: FOUND });
    expect(joined.phones).toHaveLength(2);
    expect(joined.phones![0].dnc).toBe(true);
  });

  it("carries a no-more-emails to the new account, then and later", async () => {
    const { t, boss, old, land, list, owner, move } = await world();
    const a = await list("Land");
    const said = await owner("SAID NO", [a], { emails: [{ email: "No@owner.example", source: "x" }] });
    const later = await owner("LATER", [a], { emails: [{ email: "later@owner.example", source: "x" }] });
    await t.run(async (ctx) => {
      await ctx.db.insert("emailOptOuts", { organizationId: old, email: "no@owner.example", at: AT, how: "reply" });
      const campaignId = await ctx.db.insert("emailCampaigns", { organizationId: old, createdBy: boss.userId, createdAt: AT, followUps: [], status: "done" });
      for (const [contactId, to] of [[said, "no@owner.example"], [later, "later@owner.example"]] as const)
        await ctx.db.insert("outreachEmails", { organizationId: old, campaignId, contactId, step: 0, to, subject: "Hi", body: "Hi", status: "sent", sentAt: AT, replyToken: `t-${to}` });
    });
    expect((await move([a])).status).toBe("done");
    const outs = () => t.run(async (ctx) => (await ctx.db.query("emailOptOuts").collect()).filter((o) => o.organizationId === land).map((o) => o.email));
    expect(await outs()).toEqual(["no@owner.example"]);
    await t.mutation(internal.emailOutreach.optOut, { token: "t-later@owner.example" });
    expect((await outs()).sort()).toEqual(["later@owner.example", "no@owner.example"]);
  });

  it("moves nothing while somebody is being looked up or has an email waiting, and says so", async () => {
    const { t, boss, old, list, owner, move, all } = await world();
    const a = await list("Land");
    const [x, y] = [await owner("BUSY", [a]), await owner("DRAFT", [a])];
    await t.run(async (ctx) => {
      await ctx.db.insert("outreachQueue", { organizationId: old, contactId: x, fields: ["phone"], at: AT, notBefore: Date.now() + 1e12, state: "queued" });
      const campaignId = await ctx.db.insert("emailCampaigns", { organizationId: old, createdBy: boss.userId, createdAt: AT, followUps: [], status: "review" });
      await ctx.db.insert("outreachEmails", { organizationId: old, campaignId, contactId: y, step: 0, to: "a@b.example", subject: "Hi", body: "Hi", status: "draft", replyToken: "t" });
    });
    expect(await move([a])).toMatchObject({ status: "stopped", busy: { lookups: 1, emails: 1 } });
    expect((await all()).every((c) => c.here)).toBe(true);
    expect((await t.run((ctx) => ctx.db.get(a)))!.organizationId).toBe(old);
  });

  it("carries on a move that was cut short, moving everybody once", async () => {
    vi.stubEnv("MOVE_LISTS_PAGE", "1");
    const { t, boss, old, land, list, owner, all } = await world();
    const [a, roofs] = [await list("Land"), await list("Roofs", "commercial")];
    for (let i = 0; i < 3; i++) await owner(`O${i}`, i ? [a] : [a, roofs]);
    await boss.as.mutation(api.moveLists.start, { toId: land, fromId: old, listIds: [a] });
    await expect(boss.as.mutation(api.moveLists.start, { toId: land, fromId: old, listIds: [a] })).rejects.toThrow("still being moved");
    // Partway in, the page is lost and asked for again from the start of the pass.
    for (let i = 0; i < 7; i++) {
      vi.advanceTimersToNextTimer();
      await t.finishInProgressScheduledFunctions();
    }
    const m = (await t.run((ctx) => ctx.db.query("listMoves").first()))!;
    expect(m.status).toBe("moving");
    await t.run((ctx) => ctx.db.patch(m._id, { at: 0, cursor: undefined }));
    await boss.as.mutation(api.moveLists.resume, { toId: land });
    await settle(t);
    expect(await boss.as.query(api.moveLists.latest, { toId: land })).toMatchObject({ status: "done", after: { owners: 3 } });
    expect((await all()).map((c) => [c.name, c.here]).sort()).toEqual([["O0", false], ["O0", true], ["O1", false], ["O2", false]]);
  });

  it("can be looked over again afterwards, and notices anything that didn't come along", async () => {
    const { t, boss, old, land, list, owner, move, all } = await world();
    const [a, b, roofs] = [await list("Land"), await list("Likely", "likely_seller"), await list("Roofs", "commercial")];
    await owner("ALONE", [a, b], { phones: [phone("4325550101")], note: "Hi" });
    const shared = await owner("SHARED", [b, roofs], { phones: [phone("4325550102", { dnc: true })], emails: [{ email: "no@owner.example", source: "x" }], status: "skip" });
    await t.run(async (ctx) => {
      await ctx.db.insert("emailOptOuts", { organizationId: old, email: "no@owner.example", at: AT, how: "reply" });
      await ctx.db.insert("ownerTexts", { organizationId: old, contactId: shared, phone: "4325550102", userId: boss.userId, at: AT, outcome: "sent" });
      await ctx.db.insert("ownerLog", { organizationId: old, contactId: shared, kind: "text_in", words: "Who is this?", at: AT });
      await ctx.db.insert("ownerThreads", { organizationId: old, contactId: shared, lastAt: AT, lastKind: "text_in", line: "x", dueAt: AT, dueWhy: "reply" });
    });
    await move([a, b]);
    // Both accounts keep what was said, and who is waiting.
    await t.run(async (ctx) => {
      const threads = (await ctx.db.query("ownerThreads").collect()).filter((r) => r.dueAt);
      expect(threads.map((r) => r.organizationId).sort()).toEqual([old, land].sort());
      expect((await ctx.db.query("ownerLog").collect()).map((r) => r.words)).toEqual(["Who is this?", "Who is this?"]);
    });
    const look = async () => {
      const pages = [];
      let next: { at: number; cursor: string | null } | null = { at: 0, cursor: null };
      while (next) {
        const p: Awaited<ReturnType<typeof read>> = await read(next);
        pages.push(p);
        next = p.next;
      }
      const sum = (g: "seen" | "missing") => pages.reduce<Record<string, number>>((s, p) => { for (const [k, n] of Object.entries(p[g])) s[k] = (s[k] ?? 0) + n; return s; }, {});
      return { progress: pages[0].progress, seen: sum("seen"), missing: sum("missing") };
    };
    const read = (at: { at: number; cursor: string | null }) => t.query(internal.moveLists.check, { company: "Sample Land Co", ...at });
    const whole = { lists: 0, owners: 0, warnings: 0, skips: 0, texts: 0, deals: 0, optOuts: 0 };
    expect(await look()).toEqual({ progress: { lists: 2, unfinished: 0, short: 0 }, seen: { owners: 2, phones: 2, emails: 1, notes: 1 }, missing: whole });
    // Break each of them, and it says so.
    const rows = await all();
    await t.run(async (ctx) => {
      const [copy, alone] = [rows.find((c) => c.name === "SHARED" && !c.here)!, rows.find((c) => c.name === "ALONE")!];
      await ctx.db.patch(copy._id, { phones: [phone("4325550102")], status: "new" } as never);
      await ctx.db.patch(alone._id, { organizationId: old });
      await ctx.db.patch(a, { organizationId: old });
      for (const x of await ctx.db.query("ownerTexts").collect()) if (x.contactId === copy._id) await ctx.db.delete(x._id);
      for (const x of await ctx.db.query("emailOptOuts").collect()) if (x.organizationId !== old) await ctx.db.delete(x._id);
    });
    // The owner is missing from both of its lists.
    expect((await look()).missing).toEqual({ ...whole, lists: 1, owners: 2, warnings: 1, skips: 1, texts: 1, optOuts: 1 });
    await expect(t.query(internal.moveLists.check, { company: "Sample Builders", at: 0, cursor: null })).rejects.toThrow("No such");
  });

  it("is only for the platform owner, and only into a real estate account", async () => {
    const { t, boss, old, land, list } = await world();
    const a = await list("Land");
    const staff = await signUp(t, "staff@webb.example", { role: "staff" });
    await expect(staff.as.query(api.moveLists.sources, { toId: land })).rejects.toThrow();
    await expect(staff.as.mutation(api.moveLists.start, { toId: land, fromId: old, listIds: [a] })).rejects.toThrow();
    await expect(boss.as.mutation(api.moveLists.start, { toId: staff.organizationId, fromId: old, listIds: [a] })).rejects.toThrow("real estate account");
  });
});
