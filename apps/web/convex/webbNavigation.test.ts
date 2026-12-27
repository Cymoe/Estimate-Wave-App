import { expect, test } from "vitest";
import { api } from "./_generated/api";
import { setup, signUp } from "./test.setup";

async function accounts() {
  const t = setup();
  const owner = await signUp(t, "owner@example.com", { role: "super_admin" });
  const staff = await signUp(t, "staff@example.com", { role: "staff" });
  const other = await signUp(t, "customer@example.com");
  const id = owner.organizationId;
  const now = new Date().toISOString();
  await t.run(async ctx => {
    await ctx.db.patch(id, { name: "Webb Leads", toolsUnlockedAt: now });
    await ctx.db.insert("memberships", { organizationId: id, userId: other.userId, role: "member", createdAt: now });
  });
  return { t, owner, staff, other, id, now };
}

test("sales navigation follows verified membership and never follows the owner to a different company", async () => {
  const { t, owner, staff, other, id, now } = await accounts();
  expect((await owner.as.query(api.organizations.list)).filter(o => "webbSales" in o).map(o => o._id)).toEqual([id]);
  expect(await owner.as.query(api.organizations.get, { id })).toMatchObject({ webbSales: true });
  expect(await owner.as.query(api.organizations.get, { id: other.organizationId })).not.toHaveProperty("webbSales");
  expect(await other.as.query(api.organizations.get, { id })).not.toHaveProperty("webbSales");
  await expect(staff.as.query(api.organizations.get, { id })).rejects.toThrow();
  await t.run(ctx => ctx.db.insert("memberships", { organizationId: id, userId: staff.userId, role: "member", createdAt: now }));
  expect(await staff.as.query(api.organizations.get, { id })).toHaveProperty("webbSales", true);
  expect(await t.run(ctx => ctx.db.get(id))).not.toHaveProperty("webbSales");
});

test("ambiguous, renamed, inactive, sample and locked companies keep ordinary navigation", async () => {
  const { t, owner, other, id, now } = await accounts();
  const enabled = async () => (await owner.as.query(api.organizations.list)).some(o => "webbSales" in o);
  await t.run(ctx => ctx.db.patch(other.organizationId, { name: "Webb Leads", toolsUnlockedAt: now }));
  expect(await enabled()).toBe(false);
  await t.run(ctx => ctx.db.patch(id, { isActive: false }));
  expect(await enabled()).toBe(false);
  await t.run(ctx => ctx.db.patch(other.organizationId, { name: "Other" }));
  for (const change of [{ isSample: true }, { toolsUnlockedAt: undefined }, { name: "Renamed" }]) {
    await t.run(ctx => ctx.db.patch(id, { isActive: true, isSample: false, toolsUnlockedAt: now, ...change }));
    expect(await enabled()).toBe(false);
  }
});
