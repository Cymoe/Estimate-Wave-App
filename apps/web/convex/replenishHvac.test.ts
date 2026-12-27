import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { setup, signUp } from "./test.setup";

const date = "2026-11-03";
const company = "Webb Leads";
const trade = "commercial hvac";
const at = "2026-11-04T04:30:00Z"; // Still Nov 3 in Chicago.
const notes = "Ask for Jordan Example, Owner. “Who follows up on open quotes?”";
const phone = (n: number) => "4325550" + String(n).padStart(3, "0");
const business = (n: number) => "Heating and Cooling " + n;
const email = (n: number) => "office" + n + "@air.example";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.parse(at));
});
afterEach(() => vi.useRealTimers());

function batch(...numbers: number[]) {
  const contacts = numbers.map(n => ({
    business: business(n), phone: phone(n),
    person: { name: "Jordan Example", title: "Owner", source: "https://air.example/team" },
    email: { address: email(n), source: "https://air.example/contact", kind: "company" as const },
  }));
  const csv = ["Company,Phone,Vertical,Email,Tier,Reviews,Notes", ...contacts.map(c =>
    [c.business, c.phone, trade, c.email.address, "A", "100", '"01 · Start here. ' + notes + '"'].join(","))].join("\n");
  return { date, company, contacts, csv };
}

async function start(size = 0) {
  const t = setup();
  const { as, organizationId } = await signUp(t, "owner@example.com", { role: "super_admin" });
  await t.run(ctx => ctx.db.patch(organizationId, { name: company, toolsUnlockedAt: at }));
  if (size) {
    const rows = Array.from({ length: size }, (_, i) => ({
      company: business(i), trade, phone: phone(i), email: email(i), notes,
    }));
    await as.mutation(api.prospects.importRows, { organizationId, importId: "existing-offices", rows });
  }
  const snapshot = () => t.run(async ctx => ({
    offices: await ctx.db.query("prospects").collect(), contacts: await ctx.db.query("outreachContacts").collect(),
    days: await ctx.db.query("webbSalesDays").collect(), calls: await ctx.db.query("prospectCalls").collect(),
    counts: await ctx.db.query("prospectCounts").collect(),
  }));
  const assign = async () => {
    const { offices } = await snapshot();
    return t.run(ctx => ctx.db.insert("webbSalesDays", {
      organizationId, date, prospectIds: offices.slice(0, 5).map(o => o._id), replenished: 0,
    }));
  };
  const fill = (args: ReturnType<typeof batch>) => t.mutation(internal.prospects.replenishHvac, args);
  return { t, as, organizationId, snapshot, assign, fill };
}

test("requires the owner's unambiguous enabled account, a Central date and the existing assignment", async () => {
  const s = await start();
  const input = batch(10);
  await expect(s.fill(input)).rejects.toThrow(/assignments/);
  await s.assign();
  const before = await s.snapshot();
  await expect(s.fill({ ...input, date: "2026-11-04" })).rejects.toThrow(/Chicago/);
  await expect(s.fill({ ...input, company: "Other" })).rejects.toThrow();
  await s.t.run(ctx => ctx.db.patch(s.organizationId, { toolsUnlockedAt: undefined }));
  await expect(s.fill(input)).rejects.toThrow(/enabled/);
  await s.t.run(ctx => ctx.db.patch(s.organizationId, { toolsUnlockedAt: at }));
  const other = await signUp(s.t, "other@example.com");
  await s.t.run(ctx => ctx.db.patch(other.organizationId, { name: company }));
  await expect(s.fill(input)).rejects.toThrow(/single active/);
  expect(await s.snapshot()).toEqual(before);
});

test("reserve offices have sourced contacts and no priority, calls, edits or new assignments", async () => {
  const s = await start(3);
  await s.assign();
  const before = await s.snapshot();
  expect(await s.fill(batch(10, 11))).toEqual({ date, added: 2, remaining: 5, replenished: 2 });
  const result = await s.snapshot();
  expect(result.days).toEqual([{ ...before.days[0], replenished: 2 }]);
  expect(result.calls).toEqual([]);
  expect(result.contacts.slice(0, 3)).toEqual(before.contacts);
  expect(result.offices.slice(0, 3)).toEqual(before.offices);
  expect(result.offices[3]).toMatchObject({ notes, place: -1, email: email(10), status: "to_call" });
  expect(result.contacts[3].person?.name).toBe("Jordan Example");
  expect(result.contacts[3].emails?.[0].email).toBe(email(10));
  expect(result.contacts[3].enrichment?.person.tries?.[0].note).toContain("https://air.example/team");
  expect(result.contacts[3].enrichment?.email.tries?.[0].note).toContain("https://air.example/contact");
  await expect(s.fill(batch(10, 11))).rejects.toThrow();
  await expect(s.fill(batch(12, 13, 14, 15))).rejects.toThrow();
  expect(await s.snapshot()).toEqual(result);
  expect(await s.fill(batch(12, 13, 14))).toEqual({ date, added: 3, remaining: 8, replenished: 5 });
  await expect(s.fill(batch(16))).rejects.toThrow(/five/);
});

test("two agents cannot claim the same last place, and a worked company stops counting toward 50", async () => {
  const s = await start(50);
  await s.assign();
  await expect(s.fill(batch(60))).rejects.toThrow(/50/);
  const [office] = (await s.snapshot()).offices;
  await s.as.mutation(api.prospects.log, { organizationId: s.organizationId, id: office._id, outcome: "voicemail" });
  await expect(s.fill(batch(60, 61))).rejects.toThrow(/50/);
  const results = await Promise.allSettled([s.fill(batch(60)), s.fill(batch(61))]);
  expect(results.filter(r => r.status === "fulfilled")).toEqual([
    { status: "fulfilled", value: { date, added: 1, remaining: 50, replenished: 1 } },
  ]);
  const { days, offices, contacts } = await s.snapshot();
  expect(days[0].replenished).toBe(1);
  expect(offices).toHaveLength(51);
  expect(contacts).toHaveLength(51);
});

test("an alternate line, the same business under new punctuation, or a repeated mailbox rejects the whole batch", async () => {
  const s = await start(1);
  await s.assign();
  const [office] = (await s.snapshot()).offices;
  await s.t.run(ctx => ctx.db.patch(office.contactId!, { phones: [
    { number: office.phone, type: "unknown", source: "csv" },
    { number: "+1 (432) 555-0021", type: "unknown", source: "csv" },
  ] }));
  const before = await s.snapshot();
  const args = batch(20, 22);
  const rename = (name: string) => ({
    ...args, csv: args.csv.replace(business(22), name), contacts: [args.contacts[0], { ...args.contacts[1], business: name }],
  });
  for (const bad of [batch(20, 0), batch(20, 21), rename("HEATING & COOLING 0 LLC"), rename("Heating & Cooling 20 Inc."),
    { ...args, csv: args.csv.replace(email(22), email(0)),
      contacts: [args.contacts[0], { ...args.contacts[1], email: { ...args.contacts[1].email, address: email(0) } }] },
  ]) await expect(s.fill(bad)).rejects.toThrow();
  expect(await s.snapshot()).toEqual(before);
});

test("a missing contact, invalid source, wrong trade, DNC or opted-out email leaves the plan and stock untouched", async () => {
  const s = await start();
  await s.assign();
  await s.as.mutation(api.calls.addDoNotCall, { phone: phone(10) });
  await s.t.run(ctx => ctx.db.insert("emailOptOuts", {
    organizationId: s.organizationId, email: email(11), how: "unsubscribe", at,
  }));
  const before = await s.snapshot();
  const args = batch(20, 21);
  const second = args.contacts[1];
  for (const bad of [batch(20, 10), batch(20, 11), { ...args, contacts: [] },
    { ...args, csv: args.csv.replace(trade, "roofing") },
    { ...args, contacts: [args.contacts[0], { ...second, person: { ...second.person, source: "call-guide" } }] },
    { ...args, contacts: [args.contacts[0], { ...second, email: { ...second.email, source: "http://air.example" } }] },
  ]) await expect(s.fill(bad)).rejects.toThrow();
  expect(await s.snapshot()).toEqual(before);
});

test("120 existing offices stay ahead of new imports and today's sealed owner views match the app", async () => {
  const s = await start(120);
  const request = { company, date };
  const morning = await s.t.mutation(internal.webbSales.dailyBrief, request);
  expect(morning.remaining).toBe(50); // At least 50, no import.
  expect(morning.rows.map(row => row.phone)).toEqual([0, 1, 2, 3, 4].map(phone));
  await expect(s.fill(batch(130))).rejects.toThrow(/50/);
  await s.as.mutation(api.webbSales.startToday, { organizationId: s.organizationId });
  const app = await s.as.query(api.webbSales.workspace, { organizationId: s.organizationId });
  expect(app.today.map(row => row.prospect.phone)).toEqual(morning.rows.map(row => row.phone));
  expect(await s.t.query(internal.webbSales.dailyCheck, request)).toEqual(morning);
  expect((await s.snapshot()).offices).toHaveLength(120);
}, 20_000);

test("a refill cannot displace today's calls, and tomorrow receives the stored contacts and evidence", async () => {
  const s = await start(1);
  const first = await s.t.mutation(internal.webbSales.dailyBrief, { company, date });
  expect(first.rows.map(r => r.phone)).toEqual([phone(0)]);
  await s.fill(batch(1, 2, 3, 4, 5));
  const repeat = await s.t.mutation(internal.webbSales.dailyBrief, { company, date });
  expect(repeat.rows).toEqual(first.rows);
  expect(repeat).toMatchObject({ remaining: 6, replenished: 5 });
  const workspace = () => s.as.query(api.webbSales.workspace, { organizationId: s.organizationId });
  expect((await workspace()).today.map(r => r.prospect.phone)).toEqual([phone(0)]);
  vi.setSystemTime(Date.parse("2026-11-04T14:00:00Z"));
  const next = await s.t.mutation(internal.webbSales.dailyBrief, { company, date: "2026-11-04" });
  expect(next.replenished).toBe(0);
  expect(next.rows.map(r => r.phone)).toEqual([0, 1, 2, 3, 4].map(phone));
  expect(next.rows[1]).toMatchObject({
    company: business(1), contactName: "Jordan Example", contactTitle: "Owner", email: email(1),
    personSource: "https://air.example/team", emailSource: "https://air.example/contact", emailKind: "company",
  });
});
