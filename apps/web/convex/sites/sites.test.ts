import { describe, expect, test, vi } from "vitest";
import { api } from "../_generated/api";
import { setup, signUp } from "../test.setup";
import { GOODFIT_SAMPLE, hostOf, slugOf, structuredData } from "../lib/sites";

describe("the rules", () => {
  test("domains and slugs read one way; the structured data names the business, its towns, services and FAQs, and a rating only when there is one", () => {
    expect(hostOf("https://www.GoodFitPainting.com/about?x=1")).toBe("goodfitpainting.com");
    expect(hostOf("goodfitpainting.com:443")).toBe("goodfitpainting.com");
    expect(slugOf("GoodFit Painting!")).toBe("goodfit-painting");
    const [business, faq] = structuredData(GOODFIT_SAMPLE, "https://goodfitpainting.com") as Array<Record<string, any>>;
    expect(business).toMatchObject({ "@type": "HousePainter", name: "GoodFit Painting", telephone: GOODFIT_SAMPLE.phone, address: { addressLocality: "Midland" } });
    expect(business.areaServed.map((a: { name: string }) => a.name)).toEqual(["Midland", "Odessa"]);
    expect(business.makesOffer.map((o: any) => o.itemOffered.name)).toEqual(["Cabinet painting", "Interior painting", "Exterior painting", "Fence staining"]);
    expect(business.aggregateRating).toMatchObject({ ratingValue: 5 });
    expect(faq["@type"]).toBe("FAQPage");
    expect((structuredData({ ...GOODFIT_SAMPLE, rating: undefined, faqs: [] }, "x")[0] as Record<string, unknown>).aggregateRating).toBeUndefined();
  });
});

describe("a company site", () => {
  test("made from sample details it stays unpublished and can't be published until confirmed; then its domain shows it", async () => {
    const t = setup();
    const owner = await signUp(t, "owner@webbleads.example", { role: "super_admin" });
    const id = await owner.as.mutation(api.sites.sites.startSample, {});
    expect(await owner.as.mutation(api.sites.sites.startSample, {})).toBe(id);
    const [site] = await owner.as.query(api.sites.sites.list, {});
    expect(site).toMatchObject({ slug: "goodfit-painting", domains: ["goodfitpainting.com"], published: false, sample: true });
    // Not on its domain, and only staff see the preview.
    expect(await t.query(api.sites.sites.byHost, { host: "goodfitpainting.com" })).toBeNull();
    expect(await t.query(api.sites.sites.bySlug, { slug: "goodfit-painting" })).toBeNull();
    expect(await owner.as.query(api.sites.sites.bySlug, { slug: "goodfit-painting" })).toMatchObject({ name: "GoodFit Painting", sample: true });
    await expect(owner.as.mutation(api.sites.sites.setPublished, { id, published: true })).rejects.toThrow("sample details");
    await owner.as.mutation(api.sites.sites.save, { id, phone: "(432) 555-0199", domains: ["https://www.GoodFitPainting.com", "goodfitpainting.com"], services: ["cabinet-painting", "nonsense"], rating: null });
    await owner.as.mutation(api.sites.sites.confirm, { id });
    await owner.as.mutation(api.sites.sites.setPublished, { id, published: true });
    const shown = await t.query(api.sites.sites.byHost, { host: "www.goodfitpainting.com" });
    expect(shown).toMatchObject({ phone: "(432) 555-0199", rating: null, services: [{ slug: "cabinet-painting", name: "Cabinet painting" }] });
    expect(await t.query(api.sites.sites.byHost, { host: "someoneelse.com" })).toBeNull();
    // A company can't change or publish it.
    const company = await signUp(t, "painter@elsewhere.example");
    await expect(company.as.mutation(api.sites.sites.save, { id, phone: "1" })).rejects.toThrow();
    await expect(company.as.query(api.sites.sites.list, {})).rejects.toThrow();
  });

  test("its photos are the Library's finished jobs per service and its before-and-afters; nobody in shot, no collages", async () => {
    const t = setup();
    const owner = await signUp(t, "owner@webbleads.example", { role: "super_admin" });
    const id = await owner.as.mutation(api.sites.sites.startSample, {});
    await t.run(async (ctx) => {
      const add = async (fileName: string, tags: string[], description: string, pairKey?: string) =>
        ctx.db.insert("adAssets", { storageId: await ctx.storage.store(new Blob(["jpg"], { type: "image/jpeg" })), kind: "photo", fileName, contentType: "image/jpeg", size: 3, tags, description, ...(pairKey ? { pairKey } : {}), uploadedBy: owner.userId, createdAt: new Date().toISOString() });
      await add("kitchen.jpg", ["cabinets", "cabinets-painted", "after"], "A finished kitchen with sage painted cabinets; no people.");
      await add("mirror.jpg", ["cabinets", "cabinets-painted", "after"], "A vanity with a mirror reflecting a person.");
      await add("collage.jpg", ["cabinets", "cabinets-painted", "after"], "Collage of three kitchens.");
      await add("before.jpg", ["cabinets", "cabinets-painted", "before"], "Dated oak cabinets.", "p1");
      await add("after.jpg", ["cabinets", "cabinets-painted", "after"], "The same kitchen with white painted cabinets.", "p1");
      await add("mistagged.jpg", ["exterior-repaint", "after"], "Finished white painted kitchen cabinets.");
      await add("house.jpg", ["exterior-repaint", "after"], "Exterior of a house with gray siding.");
    });
    const site = await owner.as.query(api.sites.sites.bySlug, { slug: "goodfit-painting" });
    expect(site!.photos.byService["cabinet-painting"].map((p) => p.alt).sort()).toEqual(["A finished kitchen with sage painted cabinets; no people.", "The same kitchen with white painted cabinets."]);
    expect(site!.photos.byService["exterior-painting"].map((p) => p.alt)).toEqual(["Exterior of a house with gray siding."]);
    expect(site!.photos.pairs).toHaveLength(1);
    expect(site!.photos.pairs[0].caption).toBe("The same kitchen with white painted cabinets.");
    expect(id).toBeTruthy();
  });

  test("the estimate form sends a lead into Intake from the website, with consent, so the Dispatcher can answer it; bad entries are refused", async () => {
    vi.useFakeTimers();
    const t = setup();
    const owner = await signUp(t, "owner@webbleads.example", { role: "super_admin" });
    const siteId = await owner.as.mutation(api.sites.sites.startSample, {});
    const form = { siteId, name: "Dana Reyes", phone: "(432) 555-0142", email: "dana@example.com", address: "4 Elm St, Midland", service: "cabinet-painting", timing: "Next month", details: "Oak kitchen." };
    await expect(t.mutation(api.sites.sites.requestEstimate, { ...form, phone: "555" })).rejects.toThrow("10-digit");
    await expect(t.mutation(api.sites.sites.requestEstimate, { ...form, email: "nope" })).rejects.toThrow("valid email");
    await t.mutation(api.sites.sites.requestEstimate, form);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const [lead] = await t.run((ctx) => ctx.db.query("intakeLeads").collect());
    expect(lead).toMatchObject({ source: "api", name: "Dana Reyes", phone: "4325550142", email: "dana@example.com", address: "4 Elm St, Midland", city: "Midland" });
    expect(lead.consent?.value).toBeTruthy();
    expect(JSON.stringify(lead)).toContain("goodfitpainting.com's website");
    vi.useRealTimers();
  });
});
