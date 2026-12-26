import { expect, test } from "vitest";
import { api } from "./_generated/api";
import { setup, signUp } from "./test.setup";

test("staff see old imported call briefs in Outreach without using a lookup or revealing later call notes", async () => {
  const t = setup();
  const staff = await signUp(t, "staff@example.com", { role: "staff" });
  const { organizationId } = staff;
  const member = await signUp(t, "member@example.com");
  const other = await signUp(t, "other@example.com", { role: "staff" });
  const now = new Date().toISOString();
  await t.run(async ctx => {
    await ctx.db.patch(organizationId, { toolsUnlockedAt: now });
    await ctx.db.insert("memberships", { organizationId, userId: member.userId, role: "member", createdAt: now });
  });
  const notes = '01 · Start here. Ask for Morgan Example, owner. “How do you follow up?”';
  const row = { company: "Example Air", phone: "4325550111", trade: "commercial hvac", notes };
  await staff.as.mutation(api.prospects.importRows, { organizationId, importId: "test-brief", rows: [row] });
  const [p] = await staff.as.query(api.prospects.list, { organizationId, tab: "call" });
  await staff.as.mutation(api.prospects.update, { organizationId, id: p._id, contactName: "Morgan Example", email: "" });
  await staff.as.mutation(api.prospects.log, { organizationId, id: p._id, outcome: "voicemail", note: "Private call detail" });
  const contact = await t.run(ctx => ctx.db.get(p.contactId!));
  const args = { organizationId, listId: contact!.listIds[0] };
  const since = "2000-01-01T00:00:00.000Z";
  expect((await staff.as.query(api.outreach.lists, { organizationId }))[0]).toMatchObject({ id: args.listId, prospectTrade: row.trade });
  expect((await member.as.query(api.outreach.lists, { organizationId }))[0]).not.toHaveProperty("prospectTrade");
  await expect(staff.as.mutation(api.outreach.extend, args)).rejects.toThrow(/Outreach → Calls/);
  await expect(member.as.mutation(api.outreach.extend, args)).rejects.toThrow(/can't be extended/);
  for (const view of [
    await staff.as.query(api.outreach.contactsPage, args),
    await staff.as.query(api.outreach.contacts, { organizationId }),
    await staff.as.query(api.outreach.changes, { ...args, since }),
  ]) {
    expect(view.rows[0]).toMatchObject({
      prospectId: p._id, prospectStatus: "to_call", prospectContactName: "Morgan Example", prospectLastOutcome: "voicemail",
      prospectNotes: notes, enrichment: { person: { status: "locked" }, research: { status: "locked" } },
    });
    expect(JSON.stringify(view.rows)).not.toContain("Private call detail");
  }
  for (const view of [
    await member.as.query(api.outreach.contactsPage, args),
    await member.as.query(api.outreach.contacts, { organizationId }),
    await member.as.query(api.outreach.changes, { ...args, since }),
  ]) {
    expect(view.rows).toHaveLength(1);
    expect(Object.keys(view.rows[0]).filter(k => k.startsWith("prospect"))).toEqual([]);
  }
  await expect(other.as.query(api.outreach.contactsPage, args)).rejects.toThrow(/access/);
  await expect(other.as.query(api.outreach.lists, { organizationId })).rejects.toThrow(/access/);
  expect(await t.run(ctx => ctx.db.get(p.contactId!))).toEqual(contact);
  await t.run(ctx => ctx.db.patch(p._id, { contactId: undefined }));
  const unlinked = (await staff.as.query(api.outreach.contactsPage, args)).rows[0];
  expect(Object.keys(unlinked).filter(k => k.startsWith("prospect"))).toEqual([]);
});

test("linked businesses without briefs still open their own call card, even when two companies saved the same number", async () => {
  const t = setup();
  const staff = await signUp(t, "staff@example.com", { role: "staff" });
  const other = await signUp(t, "other@example.com", { role: "staff" });
  const row = { company: "Example Air", phone: "4325550111", trade: "commercial hvac" };
  const { organizationId } = staff;
  await t.run(ctx => ctx.db.patch(organizationId, { toolsUnlockedAt: new Date().toISOString() }));
  await other.as.mutation(api.prospects.importRows, { organizationId: other.organizationId, importId: "other-brief", rows: [{ ...row, notes: "Other account" }] });
  await staff.as.mutation(api.prospects.importRows, { organizationId, importId: "test-brief", rows: [row] });
  const [p] = await staff.as.query(api.prospects.list, { organizationId, tab: "call" });
  const [foreign] = await other.as.query(api.prospects.list, { organizationId: other.organizationId, tab: "call" });
  const current = async () => (await staff.as.query(api.outreach.contactsPage, { organizationId })).rows[0];
  const card = await current();
  expect(card).toMatchObject({ prospectId: p._id, prospectStatus: "to_call" });
  for (const field of ["prospectNotes", "prospectLastOutcome", "prospectContactName"]) expect(card).not.toHaveProperty(field);
  await t.run(async ctx => {
    await ctx.db.patch(p._id, { contactId: foreign.contactId });
    await ctx.db.patch(foreign.contactId!, { person: { name: "Other account", source: "csv" } });
  });
  expect(await current()).not.toHaveProperty("prospectId");
  expect((await staff.as.query(api.prospects.open, { organizationId, id: p._id })).prospect.contactName).toBeUndefined();
});
