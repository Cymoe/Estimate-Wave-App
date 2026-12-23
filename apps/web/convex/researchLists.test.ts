import { test, expect } from "vitest";
import { api, internal } from "./_generated/api";
import { facetFor, listOrder } from "./lib/outreach";
import { setup, signUp } from "./test.setup";

const request = {
  sender: "ops@north.test",
  company: "North",
  title: "Rental turns",
  county: "Midland",
  csv: "Prospect,Email,Subject,Body,Fit,Source\nHouses,office@houses.net,Repairs,Hello,Rentals,https://houses.net",
};

async function fixture() {
  const t = setup();
  const { as, organizationId, userId } = await signUp(t, "admin@north.test");
  await t.run(async (ctx) => {
    await ctx.db.patch(organizationId, { name: request.company, toolsUnlockedAt: new Date().toISOString() });
    await ctx.db.insert("mailboxes", {
      organizationId,
      userId,
      email: request.sender,
      refreshTokenEnc: "mock",
      connectedAt: new Date().toISOString(),
      dailyCap: 5,
    });
  });
  return { t, as, organizationId };
}

test("research is fixed, review only, isolated and retry safe", async () => {
  const { t, as, organizationId } = await fixture();
  const other = await signUp(t, "admin@south.test");
  const create = internal.emailOutreach.createResearchList;
  await expect(t.mutation(create, { ...request, company: "South" })).rejects.toThrow();
  expect((await t.mutation(create, request)).state).toBe("created");
  expect((await t.mutation(create, request)).state).toBe("existing");
  const [list] = await as.query(api.outreach.lists, { organizationId });
  const page = await as.query(api.outreach.contactsPage, { organizationId, listId: list.id });
  expect(page.rows).toHaveLength(1);
  expect(listOrder(page.facts!.definition!).label).toBe("name A to Z");
  expect(() => facetFor(list.definition)).toThrow("needs a use code");
  expect((await as.query(api.outreach.contacts, { organizationId, listId: list.id })).rows).toHaveLength(1);
  expect(list.title).toBe(request.title);
  expect(list.researchCampaignId).toBeTruthy();
  await t.mutation(internal.outreach.refreshList, { listId: list.id });
  await expect(as.mutation(api.outreach.extend, { organizationId, listId: list.id })).rejects.toThrow();
  await expect(other.as.query(api.emailOutreach.campaign, { organizationId: other.organizationId, campaignId: list.researchCampaignId! })).rejects.toThrow();
  expect(await t.query(internal.emailOutreach.verifyResearchList, request)).toEqual({ members: 1, drafts: 1, scheduled: 0 });
  await expect(t.mutation(create, { ...request, title: "Retry" })).rejects.toThrow();
  expect(await as.query(api.outreach.lists, { organizationId })).toHaveLength(1);
});

test("a duplicate row blocks the entire import", async () => {
  const { t, as, organizationId } = await fixture();
  await expect(t.mutation(internal.emailOutreach.createResearchList, { ...request, csv: request.csv + "\n" + request.csv.split("\n")[1] })).rejects.toThrow();
  expect(await as.query(api.outreach.lists, { organizationId })).toEqual([]);
});

test("the connected platform admin can save without a company membership, ordinary members cannot", async () => {
  const { t, organizationId } = await fixture();
  const member = await t.run(async (ctx) => {
    const row = (await ctx.db.query("memberships").withIndex("by_organization", (q) => q.eq("organizationId", organizationId)).unique())!;
    await ctx.db.patch(row._id, { role: "member" });
    return row;
  });
  const create = internal.emailOutreach.createResearchList;
  await expect(t.mutation(create, request)).rejects.toThrow(/Check company/);
  await t.run((ctx) => ctx.db.delete(member._id));
  await expect(t.mutation(create, request)).rejects.toThrow(/Check company/);
  await t.run((ctx) => ctx.db.patch(member.userId, { role: "super_admin" }));
  await expect(t.mutation(create, { ...request, company: "Wrong" })).rejects.toThrow();
  expect((await t.mutation(create, request)).state).toBe("created");
  expect(await t.query(internal.emailOutreach.verifyResearchList, request)).toEqual({ members: 1, drafts: 1, scheduled: 0 });
});
