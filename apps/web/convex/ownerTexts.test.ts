import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { fillText, greetingName, smsLink, TEXT_BODY, textProblem } from "./lib/ownerText";
import { setup, signUp } from "./test.setup";

type T = ReturnType<typeof setup>;
async function proCompany(t: T, email = "owner@roof.example") {
  const co = await signUp(t, email);
  await t.run((ctx) => ctx.db.patch(co.organizationId, { toolsUnlockedAt: "2026-10-01T00:00:00.000Z" }));
  return co;
}
type Co = Awaited<ReturnType<typeof proCompany>>;
const scrubbed = { phone: { status: "found", source: "batchdata", tries: [{ source: "tracerfy-dnc", outcome: "miss" }] } };
const LOCKED = { email: { status: "locked" }, person: { status: "locked" }, research: { status: "locked" } };
const mobile = (number: string, over = {}) => ({ number, type: "mobile", source: "batchdata", ...over });

async function owner(t: T, co: Co, name: string, over: Record<string, unknown> = {}) {
  const { address = "3 OAK ST", ...rest } = over;
  return (await t.run(async (ctx) => {
    const parcelId = await ctx.db.insert("parcels", { county: "Midland", cadId: `T:${name}`, useCode: "A1", siteAddress: "3 OAK ST", addressKey: "3 OAK", owner: name, mailing: {}, companyOwned: false, ownerOccupied: true, importedAt: "2026-11-01T00:00:00.000Z" } as never);
    return await ctx.db.insert("outreachContacts", {
      organizationId: co.organizationId, key: `k-${name}`, name, mailing: { address: "1 MAIN ST", city: "MIDLAND", state: "TX", zip: "79701" },
      property: { parcelId, address, valueCents: 100, useCode: "A1" }, properties: 1, totalValueCents: 100, why: "Posted for auction", kinds: ["investor"],
      listIds: [], status: "new", phones: [mobile("4325550100")], enrichment: { ...LOCKED, ...scrubbed }, createdAt: "2026-11-01T00:00:00.000Z", ...rest,
    } as never);
  })) as Id<"outreachContacts">;
}
const nextFor = (co: Co, contactIds: Id<"outreachContacts">[]) => co.as.query(api.ownerTexts.next, { organizationId: co.organizationId, contactIds });

describe("texting owners one by one", () => {
  // A Tuesday, noon in Texas.
  beforeEach(() => void vi.useFakeTimers({ now: new Date("2026-12-08T18:00:00Z"), toFake: ["Date"] }));
  afterEach(() => void vi.useRealTimers());

  it("brings up everyone but who was marked off by hand, with what to know about them", async () => {
    const t = setup();
    const co = await proCompany(t);
    const ids = [
      await owner(t, co, "COLE JANE M"),
      await owner(t, co, "COLE JOHN"), // the same number
      await owner(t, co, "NO PHONE", { phones: [] }),
      await owner(t, co, "LAND LINE", { phones: [mobile("4325550101", { type: "landline" })] }),
      await owner(t, co, "NOT CHECKED", { phones: [mobile("4325550102")], enrichment: { ...LOCKED, phone: { status: "found" } } }),
      await owner(t, co, "DNC PERSON", { phones: [mobile("4325550103", { dnc: true })] }),
      await owner(t, co, "SAID STOP", { phones: [mobile("4325550104"), mobile("4325550108")] }),
      await owner(t, co, "SKIP ME", { phones: [mobile("4325550105")], status: "skip" }),
      await owner(t, co, "OLD LEAD", { phones: [mobile("4325550107")], status: "not_interested", email: { state: "opted_out", at: "2026-11-01T00:00:00.000Z" } }),
      await owner(t, co, "ESTATE OF ROE MARY", { phones: [mobile("4325550106")], address: "ALL, SEC 17, BLK 39" }),
    ];
    await t.run((ctx) => ctx.db.insert("doNotCall", { phone: "4325550104", list: "asked", addedAt: "2026-11-01T00:00:00.000Z" }));
    const { owners, leftOut } = await nextFor(co, ids);
    expect(owners.map((o) => [o.name, o.phone, ...o.notes])).toEqual([
      ["COLE JANE M", "4325550100"],
      ["COLE JOHN", "4325550100"],
      ["NO PHONE", "", "No mobile number found"],
      ["LAND LINE", "", "No mobile number found"],
      ["NOT CHECKED", "4325550102", "Not checked against the Do Not Call list"],
      ["DNC PERSON", "4325550103", "On the Do Not Call list"],
      ["OLD LEAD", "4325550107", "Marked not interested", "Unsubscribed from your emails"],
      ["ESTATE OF ROE MARY", "4325550106"],
    ]);
    expect([owners[0], owners[7]].map((o) => [o.first, o.address])).toEqual([["Jane", "3 Oak St"], ["", undefined]]);
    // Only the hand marks: skipped, and asked to stop.
    expect(leftOut).toEqual({ stopped: 1, skipped: 1 });
    // Nothing about why they were picked goes to the page's text.
    expect(JSON.stringify(owners)).not.toContain("auction");
  });

  it("still brings up an owner with a marked number, at another of theirs", async () => {
    const t = setup();
    const co = await proCompany(t);
    const id = await owner(t, co, "ROE PAT", { phones: [mobile("4325550101", { marked: "reported deceased" }), mobile("4325550102")] });
    expect((await nextFor(co, [id])).owners.map((o) => o.phone)).toEqual(["4325550102"]);
    expect(await co.as.query(api.ownerTexts.check, { organizationId: co.organizationId, contactId: id, phone: "4325550102" })).toEqual({});
    // Skipped on the page since the line was opened.
    await t.run((ctx) => ctx.db.patch(id, { status: "skip" }));
    expect((await co.as.query(api.ownerTexts.check, { organizationId: co.organizationId, contactId: id, phone: "4325550102" })).blocked).toBe("You skipped this owner.");
  });

  it("keeps a sent text once, takes a mistake back, and keeps them in the line", async () => {
    const t = setup();
    const co = await proCompany(t);
    const org = co.organizationId;
    const id = await owner(t, co, "COLE JANE");
    const args = { organizationId: org, contactId: id, phone: "4325550100" };
    const first = await co.as.mutation(api.ownerTexts.sent, args);
    expect(await co.as.mutation(api.ownerTexts.sent, args)).toBe(first);
    expect((await co.as.query(api.ownerTexts.status, { organizationId: org })).sentToday).toBe(1);
    // Texted, and still in the line with the date.
    expect((await nextFor(co, [id])).owners).toMatchObject([{ phone: "4325550100", texted: "2026-12-08T18:00:00.000Z" }]);
    expect(await co.as.query(api.ownerTexts.check, { organizationId: org, contactId: id, phone: "4325550100" })).toEqual({});
    expect((await co.as.query(api.outreach.contacts, { organizationId: org })).rows[0]?.texted).toBeDefined();
    // Another day's text is its own; undoing it leaves the first.
    vi.setSystemTime(new Date("2026-12-09T18:00:00Z"));
    const second = await co.as.mutation(api.ownerTexts.sent, args);
    expect(second).not.toBe(first);
    expect((await co.as.query(api.ownerTexts.status, { organizationId: org })).recent).toHaveLength(1);
    await co.as.mutation(api.ownerTexts.undoSent, { organizationId: org, id: second });
    expect((await nextFor(co, [id])).owners[0].texted).toBe("2026-12-08T18:00:00.000Z");
    await co.as.mutation(api.ownerTexts.undoSent, { organizationId: org, id: first });
    expect((await nextFor(co, [id])).owners[0].texted).toBeUndefined();
    // A number that isn't theirs isn't recorded.
    await expect(co.as.mutation(api.ownerTexts.sent, { ...args, phone: "4325550999" })).rejects.toThrow();
  });

  it("never brings back someone who said stop, for texts or calls", async () => {
    const t = setup();
    const co = await proCompany(t);
    const org = co.organizationId;
    const id = await owner(t, co, "COLE JANE");
    // Only a number this company texted: it can't put just any number on the shared list.
    await expect(co.as.mutation(api.ownerTexts.stop, { organizationId: org, phone: "4325550100" })).rejects.toThrow();
    const sent = await co.as.mutation(api.ownerTexts.sent, { organizationId: org, contactId: id, phone: "4325550100" });
    vi.setSystemTime(new Date("2026-12-08T18:05:00Z"));
    await co.as.mutation(api.ownerTexts.sent, { organizationId: org, contactId: id, phone: "4325550100" });
    expect(await co.as.mutation(api.ownerTexts.stop, { organizationId: org, phone: "(432) 555-0100" })).toEqual({ name: "COLE JANE" });
    await t.run(async (ctx) => {
      expect(await ctx.db.query("doNotCall").collect()).toMatchObject([{ phone: "4325550100", list: "asked" }]);
      expect((await ctx.db.get(id))?.phones?.[0].dnc).toBe(true);
    });
    // Neither an undo nor a fresh owner with the number gets around it.
    await expect(co.as.mutation(api.ownerTexts.undoSent, { organizationId: org, id: sent })).rejects.toThrow();
    const again = await owner(t, co, "COLE JANE LLC", { company: "Cole Jane LLC" });
    expect((await nextFor(co, [again])).leftOut.stopped).toBe(1);
    expect((await co.as.query(api.ownerTexts.status, { organizationId: org })).recent).toEqual([]);
  });

  it("is open at any hour and past 50 texts a day, but not to someone skipped by hand or who said stop", async () => {
    const t = setup();
    const co = await proCompany(t);
    const org = co.organizationId;
    const id = await owner(t, co, "COLE JANE");
    const check = () => co.as.query(api.ownerTexts.check, { organizationId: org, contactId: id, phone: "4325550100" });
    expect(await check()).toEqual({});
    await t.run(async (ctx) => {
      for (let i = 0; i < 50; i++) await ctx.db.insert("ownerTexts", { organizationId: org, contactId: id, phone: `43255501${10 + i}`, userId: co.userId, at: new Date().toISOString(), outcome: "sent" });
    });
    expect(await check()).toEqual({});
    // 3am, and a Sunday morning.
    for (const at of ["2026-12-10T09:00:00Z", "2026-12-13T14:00:00Z"]) {
      vi.setSystemTime(new Date(at));
      expect(await check()).toEqual({});
    }
    await t.run((ctx) => ctx.db.patch(id, { status: "skip" }));
    expect((await check()).blocked).toBe("You skipped this owner.");
    await t.run((ctx) => ctx.db.patch(id, { status: "new" }));
    await co.as.mutation(api.ownerTexts.sent, { organizationId: org, contactId: id, phone: "4325550100" });
    await co.as.mutation(api.ownerTexts.stop, { organizationId: org, phone: "4325550100" });
    expect((await check()).blocked).toBe("They asked you to stop.");
  });

  it("keeps wholesale owners to staff, and every company to its own", async () => {
    const t = setup();
    const co = await proCompany(t);
    const id = await owner(t, co, "POSTED HOME", { kinds: ["wholesale"] });
    const args = { organizationId: co.organizationId, contactId: id, phone: "4325550100" };
    expect((await nextFor(co, [id])).owners).toEqual([]);
    await expect(co.as.mutation(api.ownerTexts.sent, args)).rejects.toThrow();
    await t.run((ctx) => ctx.db.patch(co.userId, { role: "staff" }));
    expect((await nextFor(co, [id])).owners).toHaveLength(1);
    const other = await proCompany(t, "other@roof.example");
    await expect(other.as.query(api.ownerTexts.next, { organizationId: co.organizationId, contactIds: [id] })).rejects.toThrow();
    await expect(other.as.mutation(api.ownerTexts.sent, { ...args, organizationId: other.organizationId })).rejects.toThrow();
  });

  it("saves the company's message, and refuses one that isn't fair to send", async () => {
    const t = setup();
    const co = await proCompany(t);
    const save = (sender: string, body: string) => co.as.mutation(api.ownerTexts.saveTemplate, { organizationId: co.organizationId, sender, body });
    await save("Sam", TEXT_BODY);
    expect(await co.as.query(api.ownerTexts.status, { organizationId: co.organizationId })).toMatchObject({ saved: true, template: { sender: "Sam", body: TEXT_BODY } });
    await expect(save("", TEXT_BODY)).rejects.toThrow(/name/);
    await expect(save("Sam", "Hi {name}, {me} here")).rejects.toThrow(/STOP/);
    for (const why of ["I saw the foreclosure.", "I saw the fire.", "I saw the lien on it.", "I heard you were sued.", "Did you inherit it?"]) await expect(save("Sam", `${TEXT_BODY} ${why}`)).rejects.toThrow(/private/);
    await expect(save("Sam", `${TEXT_BODY} {why}`)).rejects.toThrow(/Only/);
    await expect(save("Sam", `${TEXT_BODY} ${"x".repeat(200)}`)).rejects.toThrow(/320/);
  });
});

describe("the words", () => {
  const t = { sender: "Sam", body: TEXT_BODY };
  it("fills the message in, and reads right with no name or address", () => {
    expect(textProblem(t)).toBeUndefined();
    expect(fillText(t, { first: "Mary", address: "3 Oak St" })).toBe("Hi Mary, this is Sam. I'm a local buyer. Would you consider selling 3 Oak St? If not, no problem. Reply STOP and I won't text again.");
    expect(fillText(t, {})).toMatch(/^Hi, this is Sam\..*selling your property\?/);
    expect(smsLink("(432) 555-0100", "Hi & bye?")).toBe("sms:4325550100?&body=Hi%20%26%20bye%3F");
  });
  it("greets only a person it is sure of", () => {
    const who = (name: string, over = {}) => greetingName({ name, kinds: ["homeowner"], ...over });
    expect(who("COLE JANE M")).toBe("Jane");
    expect(who("COLE J")).toBe("");
    expect(who("COLE FAMILY TRUST")).toBe("");
    expect(who("COLE JANE ESTATE")).toBe("");
    expect(who("Cole Homes LLC", { company: "Cole Homes LLC" })).toBe("");
    expect([who("GREEN SAM EST"), who("GREEN SAM DECD")]).toEqual(["", ""]);
    expect(greetingName({ name: "COLE JANE", kinds: ["homeowner"] }, { matchedOfficer: "Bo Diaz" })).toBe("");
    expect(greetingName({ name: "COLE JANE", kinds: ["homeowner"] }, { marked: "listed under another name, may be someone else" })).toBe("");
  });
});
