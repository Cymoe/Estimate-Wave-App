import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { setup, signUp } from "./test.setup";
import { bytes, zip } from "./zip.fixture";
import { addressKey } from "./lib/parcels";
import { nextQuarter } from "./mcadSync";

const start = "2027-01-31T15:00:00.000Z";
const page = "https://midcad.org/open-records/";
const url = "https://midcad.org/wp-content/uploads/2026/03/2025-AND-PRIOR-DELQ-ATTORNEY-FILE.zip";
const html = '<a href="' + url + '">2025 and Prior Years Delinquent Attorney File</a>';
const list = (date = "2027-01-10", due = "98.32", extra = "") => zip({
  "attorney.txt": bytes("Account|Owner|Property Address|Tax Year|Total Due|As Of\nR000000001|ONE EXAMPLE|1 TEST ST|2025|" + due + "|" + date + extra.split("\n").slice(1).map(r => "\n" + r + "|" + date).join("")),
}, date);

beforeEach(() => vi.useFakeTimers({ now: Date.parse(start) }));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function prepare() {
  const t = setup();
  const { as, userId } = await signUp(t, "review@example.com", { role: "staff" });
  const site = { zip: list(), html, http: 200 };
  const request = vi.fn(async (input: string, options: RequestInit) => {
    if (options.redirect !== "error") throw new Error("Must not follow redirects");
    if (input === page) return new Response(site.html, { status: site.http });
    if (input === url) return new Response(site.zip as BodyInit);
    throw new Error("Unexpected external call");
  });
  vi.stubGlobal("fetch", request);
  const parcel = async (n: number, owner: string, use = "A1", deedDate?: string) => {
    const siteAddress = n + " TEST ST";
    return t.run((ctx) => ctx.db.insert("parcels", {
      county: "Midland", cadId: "R" + String(n).padStart(9, "0"), useCode: use, siteAddress,
      addressKey: addressKey(siteAddress), owner, mailing: { address: siteAddress }, companyOwned: false,
      ownerOccupied: true, importedAt: start, deedDate,
    }));
  };
  await parcel(1, "ONE EXAMPLE");
  const settle = () => t.finishAllScheduledFunctions(vi.runAllTimers);
  const status = () => as.query(api.mcadSync.status, {});
  const records = () => t.run(ctx => ctx.db.query("sellerRecords").collect());
  const files = () => as.query(api.recordFiles.list, {});
  const enable = async () => {
    await as.mutation(api.mcadSync.setEnabled, { enabled: true });
    await settle();
  };
  const save = async () => {
    await as.mutation(api.recordFiles.save, { id: (await files())[0].id });
    await settle();
  };
  const check = async () => {
    await as.mutation(api.mcadSync.checkNow, {});
    await settle();
  };
  const tick = async (day: string) => {
    vi.setSystemTime(Date.parse(day + "T12:12:00.000Z"));
    await t.mutation(internal.mcadSync.due, {});
    await settle();
  };
  return { t, as, userId, site, request, parcel, settle, status, records, files, enable, save, check, tick };
}

describe("quarterly Midland tax list", () => {
  test("only staff can see, enable or run the schedule, and it is dormant until enabled", async () => {
    const { t, status, request, tick } = await prepare();
    const other = (await signUp(t, "other@example.com")).as;
    expect(await status()).toBeNull();
    await tick("2027-03-01");
    await expect(other.query(api.mcadSync.status, {})).rejects.toThrow(/staff/);
    await expect(other.mutation(api.mcadSync.setEnabled, { enabled: true })).rejects.toThrow(/staff/);
    await expect(other.mutation(api.mcadSync.checkNow, {})).rejects.toThrow(/staff/);
    expect(request).not.toHaveBeenCalled();
    expect(nextQuarter("2027-11-30", 30)).toBe("2028-02-29T12:12:00.000Z");
  });

  test("review once, re-check every three calendar months, skip identical bytes, save a changed balance at the same URL exactly once", async () => {
    const { as, t, site, tick, enable, save, check, request, status, files, records } = await prepare();
    await enable();
    expect(await status()).toMatchObject({ outcome: "review", nextAt: "2027-04-30T12:12:00.000Z", matched: 1, year: 2025, fileDate: "2027-01-10" });
    expect(await records()).toEqual([]);
    expect((await files())[0]).toMatchObject({ status: "ready", source: "cad", directMcad: true });
    await check();
    expect(await files()).toHaveLength(1);
    expect(await records()).toHaveLength(0);
    await save();
    expect(await records()).toMatchObject([{ source: "cad", owedCents: 9832, date: "2027-01-10" }]);
    await tick("2027-04-29");
    expect(request).toHaveBeenCalledTimes(4);
    await tick("2027-04-30");
    expect(await status()).toMatchObject({ outcome: "unchanged", nextAt: "2027-07-31T12:12:00.000Z" });
    expect(await files()).toHaveLength(1);
    site.zip = list("2027-07-15", "11.22");
    await tick("2027-07-31");
    expect(await status()).toMatchObject({ outcome: "saved", nextAt: "2027-10-31T12:12:00.000Z" });
    expect(await records()).toMatchObject([{ source: "cad", owedCents: 1122, date: "2027-07-15" }]);
    expect(await files()).toHaveLength(2);
    expect(await t.run(ctx => ctx.db.query("recordRequests").collect())).toEqual([]);
    expect(request.mock.calls.map(c => c[0])).toEqual([page, url, page, url, page, url, page, url]);
    await expect(as.mutation(api.signals.replaceRoll, { uploadId: (await files())[0].uploadId!, mostGone: true })).rejects.toThrow(/subset/);
  });

  test("rejects another property by the same owner, transfers, land and conflicting owners, without dropping other sources", async () => {
    const { t, parcel, site, enable, save, records, files } = await prepare();
    await parcel(2, "TWO EXAMPLE", "C1");
    await parcel(3, "NEW OWNER");
    await parcel(4, "FOUR EXAMPLE", "A1", "2027-01-20");
    await t.run(ctx => ctx.db.insert("sellerRecords", { county:"Midland", kind:"tax_delinquent", sourceId:"county", date:"2027-01-02", importedAt:start, owedCents:8855 }));
    site.zip = list("2027-01-10", "27.26", "\nR000000002|TWO EXAMPLE|2 TEST ST|2025|20\nR000000003|OLD OWNER|3 TEST ST|2025|30\nR000000004|FOUR EXAMPLE|4 TEST ST|2025|40\nR000000005|ONE EXAMPLE|1 TEST ST|2025|50");
    await enable();
    expect((await files())[0].check?.matched).toBe(1);
    await save();
    const all = await records();
    expect(all).toHaveLength(2);
    expect(all.find(r => r.source === "cad")).toMatchObject({ caseNumber: "R000000001", owedCents: 2726 });
    expect(all.find(r => !r.source)?.owedCents).toBe(8855);
  });

  test("holds sharp drops, stale and malformed data, then rechecks the same link after a repair", async () => {
    const { site, enable, save, parcel, tick, status, files, records, check, as } = await prepare();
    await parcel(2, "TWO EXAMPLE");
    site.zip = list("2027-01-10", "98.32", "\nR000000002|TWO EXAMPLE|2 TEST ST|2025|20");
    await enable();
    await save();
    site.zip = list("2027-04-18", "10");
    await tick("2027-04-30");
    expect(await status()).toMatchObject({ outcome: "review" });
    expect((await files())[0].check?.warnings.join(" ")).toMatch(/coverage/);
    site.zip = list("2026-01-25", "14");
    await check();
    // Both accounts already have newer data, so this is stopped before the Save button.
    expect(await status()).toMatchObject({ outcome: "error" });
    expect((await files())[0].status).toBe("unreadable");
    await expect(as.mutation(api.recordFiles.save, { id: (await files())[0].id })).rejects.toThrow(/ready to save/);
    site.zip = zip({ "data.txt": bytes("Unexpected layout") });
    await check();
    expect(await status()).toMatchObject({ outcome: "error" });
    expect((await records()).map(r => r.owedCents).sort()).toEqual([2000, 9832]);
    site.zip = list("2027-04-21", "34.81", "\nR000000002|TWO EXAMPLE|2 TEST ST|2025|10");
    await check();
    expect(await status()).toMatchObject({ outcome: "saved" });
  });

  test("a repacked ZIP cannot re-date a balance, and later changes in ownership sever the old match", async () => {
    const { t, as, site, enable, save, records, tick, status } = await prepare();
    await enable();
    await save();
    const parcelId = (await records())[0].parcelId!;
    site.zip = zip({ "file.txt": bytes("Account|Owner|Tax Year|Total Due\nR000000001|ONE EXAMPLE|2025|150") }, "2027-04-22");
    await tick("2027-04-30");
    expect(await status()).toMatchObject({ outcome: "review" });
    expect((await records())[0].owedCents).toBe(9832);
    expect((await t.query(internal.signals.wholesaleRecordPage, { county: "Midland" })).rows).toHaveLength(1);
    await t.run(ctx => ctx.db.patch(parcelId, { owner: "DIFFERENT PERSON" }));
    expect((await t.query(internal.signals.wholesaleRecordPage, { county: "Midland" })).rows).toHaveLength(0);
    expect((await as.query(api.signals.home, { parcelId }))?.signals).toHaveLength(0);
  });

  test("newer data saved after preview stays intact and a direct upload cannot be placed by hand", async () => {
    const { t, as, enable, save, records, files } = await prepare();
    await enable();
    const parcelId = await t.run(async ctx => (await ctx.db.query("parcels").first())!._id);
    await t.run(ctx => ctx.db.insert("sellerRecords", {
      parcelId, county: "Midland", source: "cad", kind: "tax_delinquent", date: "2027-01-24", importedAt: start,
      caseNumber: "R000000001", sourceId: "record:Midland:tax_delinquent:cad:R000000001#" + parcelId, owedCents: 124,
    }));
    await save();
    expect(await records()).toMatchObject([{ owedCents: 124 }]);
    await expect(as.mutation(api.signals.placeRecords, { county: "Midland", kind: "tax_delinquent",
      uploadId: (await files())[0].uploadId, picks: [{ row: { line: 1 }, parcelIds: [parcelId] }],
    })).rejects.toThrow(/must match/);
  });

  test("retries after an outage, protects against overlapping pulls, stops on disable and access loss", async () => {
    const { t, as, userId, request, site, status, check, tick, settle } = await prepare();
    site.http = 503;
    await as.mutation(api.mcadSync.setEnabled, { enabled: true });
    await expect(as.mutation(api.mcadSync.checkNow, {})).rejects.toThrow(/already/);
    await settle();
    expect(await status()).toMatchObject({ outcome: "error", nextAt: "2027-02-01T12:00:00.000Z" });
    site.http = 200;
    await tick("2027-02-01");
    expect(await status()).toMatchObject({ outcome: "review", nextAt: "2027-04-30T12:12:00.000Z" });
    await as.mutation(api.mcadSync.checkNow, {});
    await as.mutation(api.mcadSync.setEnabled, { enabled: false });
    await settle();
    await tick("2027-04-30");
    expect(request).toHaveBeenCalledTimes(3);
    await expect(check()).rejects.toThrow(/Turn on/);
    await as.mutation(api.mcadSync.setEnabled, { enabled: true });
    await settle();
    await t.run(ctx => ctx.db.patch(userId, { role: undefined }));
    await tick("2027-07-30");
    expect((await t.run(ctx => ctx.db.query("mcadSync").unique()))?.enabled).toBe(false);
  });
});

describe("initial MCAD pull from the sealed county workflow", () => {
  test("requires one platform owner, checks once, leaves matches in review and honors a staff stop", async () => {
    const { t, as, request, settle, records, files } = await prepare();
    const start = () => t.mutation(internal.mcadSync.agentStart, {});
    const status = () => t.query(internal.mcadSync.agentStatus, {});
    await expect(start()).rejects.toThrow(/single platform owner/);
    await signUp(t, "admin@example.com", { role: "super_admin" });
    expect(await status()).toEqual({ state: "off", enabled: false });
    expect(await start()).toEqual({ ok: true });
    expect(await status()).toMatchObject({ enabled: true, state: "checking" });
    await start();
    await settle();
    const answer = await status();
    expect(answer).toMatchObject({ state: "ready", enabled: true, year: 2025, read: 1, matched: 1, excluded: 0,
      fileDate: "2027-01-10", nextAt: "2027-04-30T12:12:00.000Z" });
    expect(JSON.stringify(answer)).not.toMatch(/ONE EXAMPLE|TEST ST|R000000001|http|98\.32/);
    expect(await files()).toMatchObject([{ directMcad: true, status: "ready" }]);
    expect(await records()).toEqual([]);
    await as.mutation(api.mcadSync.setEnabled, { enabled: false });
    await start();
    expect(await status()).toEqual({ state: "off", enabled: false });
    expect(request).toHaveBeenCalledTimes(2);
    await signUp(t, "another@example.com", { role: "super_admin" });
    await expect(status()).rejects.toThrow(/single platform owner/);
  });

  test("a download failure is not a successful import", async () => {
    const { t, site, settle, records } = await prepare();
    await signUp(t, "admin@example.com", { role: "super_admin" });
    site.http = 500;
    await t.mutation(internal.mcadSync.agentStart, {});
    await settle();
    expect(await t.query(internal.mcadSync.agentStatus, {})).toMatchObject({ state: "failed", enabled: true, error: expect.stringContaining("500") });
    expect(await records()).toEqual([]);
  });
});

test("an unfamiliar posting returns a private description of the layout without filename or record values", async () => {
  const { t, site, settle } = await prepare();
  await signUp(t, "admin@example.com", { role: "super_admin" });
  site.zip = zip({ "private-name.csv": bytes("Account,Owner,Year,Base Tax,ExtraSecret\nR000000002,SECRET OWNER,2025,91.48,11 SECRET ST") });
  await t.mutation(internal.mcadSync.agentStart, {});
  await settle();
  const result = await t.query(internal.mcadSync.agentStatus, {});
  expect(result).toMatchObject({ state: "failed", warnings: [expect.stringContaining("account|owner|year|basetax|?")] });
  expect(JSON.stringify(result)).not.toMatch(/private-name|SECRET|R000000002|91\.48/i);
});

test("staff review the corrected first file in pages without a second pull, a save or access for nonstaff", async () => {
  const { t, as, site, settle, request, files, records, parcel } = await prepare();
  await signUp(t, "admin@example.com", { role: "super_admin" });
  const guest = (await signUp(t, "nonstaff@example.com")).as;
  const retry = () => t.mutation(internal.mcadSync.agentRetry, {});
  await expect(retry()).rejects.toThrow();
  site.zip = zip({ "data.txt": bytes("old layout") });
  await t.mutation(internal.mcadSync.agentStart, {});
  await settle();
  const id = (await files())[0].id;
  expect((await files())[0].status).toBe("unreadable");
  // Stand in for a previously unreadable posting without downloading anything again.
  for (let i = 2; i <= 21; i++) await parcel(i, "HOME " + i);
  const csv = ["Account,Owner,Year,Amount Due", "R000000001,ONE EXAMPLE,2025,100.79",
    ...Array.from({length:20}, (_,i) => "R" + String(i + 2).padStart(9,"0") + ",HOME " + (i + 2) + ",2025,50"),
    "R000000021,HOME 21,2024,20"];
  const fixed = zip({ "data.csv": bytes(csv.join("\n")) }, "2027-01-10");
  await t.run(async ctx => {
    const originalId = await ctx.storage.store(new Blob([new Uint8Array(fixed)]));
    await ctx.db.patch(id, { originalId });
  });
  await retry();
  await settle();
  expect(request).toHaveBeenCalledTimes(2);
  expect(await t.query(internal.mcadSync.agentStatus, {})).toMatchObject({ state: "ready", matched: 21 });
  const review = (offset: number) => as.action(api.recordFiles.reviewMcad, { id, offset });
  await expect(guest.action(api.recordFiles.reviewMcad, { id, offset: 0 })).rejects.toThrow(/staff/);
  await expect(review(-1)).rejects.toThrow();
  const page = await review(0);
  expect(page.total).toBe(21);
  expect(page.rows).toHaveLength(20);
  expect(page.rows[0]).toEqual({ account:"R000000021", address:"21 TEST ST", owner:"HOME 21", years:"2024, 2025", baseCents:7000 });
  expect((await review(20)).rows).toHaveLength(1);
  await expect(retry()).rejects.toThrow();
  expect(await records()).toEqual([]);
  expect((await files())[0].status).toBe("ready");
  await as.mutation(api.recordFiles.setAside, { id });
  await expect(review(0)).rejects.toThrow();
});
