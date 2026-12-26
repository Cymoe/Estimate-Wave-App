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
  await t.run(ctx => ctx.db.patch(p._id, { lastNote: "Private call detail" }));
  const contact = await t.run(ctx => ctx.db.get(p.contactId!));
  const args = { organizationId, listId: contact!.listIds[0] };
  for (const view of [
    await staff.as.query(api.outreach.contactsPage, args),
    await staff.as.query(api.outreach.contacts, { organizationId }),
    await staff.as.query(api.outreach.changes, { ...args, since: "2000-01-01T00:00:00.000Z" }),
  ]) {
    expect(view.rows[0]).toMatchObject({
      prospectNotes: notes, enrichment: { person: { status: "locked" }, research: { status: "locked" } },
    });
    expect(JSON.stringify(view.rows)).not.toContain("Private call detail");
  }
  const { rows } = await member.as.query(api.outreach.contactsPage, args);
  expect(rows).toHaveLength(1);
  expect(rows[0]).not.toHaveProperty("prospectNotes");
  await expect(other.as.query(api.outreach.contactsPage, args)).rejects.toThrow(/access/);
  expect(await t.run(ctx => ctx.db.get(p.contactId!))).toEqual(contact);
  await t.run(ctx => ctx.db.patch(p._id, { contactId: undefined }));
  expect((await staff.as.query(api.outreach.contactsPage, args)).rows[0]).not.toHaveProperty("prospectNotes");
});
