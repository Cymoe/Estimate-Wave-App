import { describe, expect, test } from "vitest";
import { api } from "../_generated/api";
import { setup, signUp } from "../test.setup";
import { handleOf } from "./growth";

const FORM = { name: "Dana Reyes", company: "Reyes Painting", email: "Dana@ReyesPainting.example", phone: "(512) 555-0142", town: "Austin", state: "TX", jobsPerMonth: "8", adSpend: "$1,500", instagram: "https://instagram.com/reyespainting/", notes: "Mostly interiors." };

describe("the growth page", () => {
  test("handles are kept bare, from a link, an @ or as typed", () => {
    expect(handleOf("https://www.instagram.com/goodfitpainting/")).toBe("goodfitpainting");
    expect(handleOf("https://www.tiktok.com/@goodfit")).toBe("goodfit");
    expect(handleOf("@goodfit")).toBe("goodfit");
    expect(handleOf("  ")).toBe("");
  });

  test("anyone can apply once; it's checked, kept, and the owner is told; only staff see it and move it along", async () => {
    const t = setup();
    const owner = await signUp(t, "owner@webbleads.example", { role: "super_admin" });
    const company = await signUp(t, "painter@elsewhere.example");
    await expect(t.mutation(api.content.growth.apply, { ...FORM, email: "nope" })).rejects.toThrow("valid email");
    await expect(t.mutation(api.content.growth.apply, { ...FORM, phone: "555" })).rejects.toThrow("10-digit");
    await expect(t.mutation(api.content.growth.apply, { ...FORM, town: "" })).rejects.toThrow("town and state");
    expect(await t.mutation(api.content.growth.apply, FORM)).toEqual({ duplicate: false });
    // The same person again, by email or by phone, is told they're already on the list.
    expect(await t.mutation(api.content.growth.apply, { ...FORM, phone: "5125550199" })).toEqual({ duplicate: true });
    expect(await t.mutation(api.content.growth.apply, { ...FORM, email: "other@example.com" })).toEqual({ duplicate: true });
    await expect(company.as.query(api.content.growth.admin, {})).rejects.toThrow();
    const { applications } = await owner.as.query(api.content.growth.admin, {});
    expect(applications).toMatchObject([{ name: "Dana Reyes", company: "Reyes Painting", email: "dana@reyespainting.example", phone: "5125550142", instagram: "reyespainting", status: "new" }]);
    // The owner's notice is queued.
    const queued = await t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).map((f) => f.name));
    expect(queued.some((n) => n.includes("notify"))).toBe(true);
    await expect(company.as.mutation(api.content.growth.setStatus, { id: applications[0].id, status: "talking" })).rejects.toThrow();
    await owner.as.mutation(api.content.growth.setStatus, { id: applications[0].id, status: "talking" });
    expect((await owner.as.query(api.content.growth.admin, {})).applications[0].status).toBe("talking");
    await owner.as.mutation(api.content.growth.remove, { id: applications[0].id });
    expect((await owner.as.query(api.content.growth.admin, {})).applications).toEqual([]);
  });

  test("the page shows the handles and the last three posted videos; the numbers only once switched on, as totals", async () => {
    const t = setup();
    const owner = await signUp(t, "owner@webbleads.example", { role: "super_admin" });
    expect(await t.query(api.content.growth.page, {})).toEqual({ instagram: null, tiktok: null, videos: [], numbers: null });
    await owner.as.mutation(api.content.growth.saveSettings, { instagram: "@goodfitpainting", tiktok: "https://www.tiktok.com/@goodfit" });
    const now = new Date().toISOString();
    await t.run(async (ctx) => {
      for (const [i, title] of ["One", "Two", "Three", "Four"].entries())
        await ctx.db.insert("contentIdeas", { title, status: "posted", postUrl: `https://www.instagram.com/reel/${i}`, createdAt: now, updatedAt: `2026-12-0${i + 1}T00:00:00.000Z` });
      await ctx.db.insert("contentIdeas", { title: "Not yet", status: "filmed", createdAt: now, updatedAt: now });
      await ctx.db.insert("intakeLeads", { source: "meta", status: "new", name: "Pat Lane", phone: "432-555-0188", phoneNormalized: "4325550188", adName: "WL_x_916", attempts: [], createdAt: now, updatedAt: now });
    });
    let page = await t.query(api.content.growth.page, {});
    expect(page).toMatchObject({ instagram: "goodfitpainting", tiktok: "goodfit", numbers: null });
    expect(page.videos.map((x) => x.title)).toEqual(["Four", "Three", "Two"]);
    await owner.as.mutation(api.content.growth.saveSettings, { showNumbers: true });
    page = await t.query(api.content.growth.page, {});
    expect(page.numbers).toMatchObject({ leads: 1, estimates: 0, jobs: 0, spendCents: 0 });
    // Totals only: no lead or ad is named anywhere on the page.
    expect(JSON.stringify(page)).not.toContain("Pat Lane");
    expect(JSON.stringify(page)).not.toContain("WL_x_916");
    const company = await signUp(t, "painter@elsewhere.example");
    await expect(company.as.mutation(api.content.growth.saveSettings, { showNumbers: false })).rejects.toThrow();
  });
});
