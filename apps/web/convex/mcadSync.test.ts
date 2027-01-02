import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { setup, signUp } from "./test.setup";
import { bytes, zip } from "./zip.fixture";
import { addressKey } from "./lib/parcels";
import { DISTRICT_LIMITS } from "./recordFilesRun";
import { WEB_LIMITS } from "./lib/mcadWeb";
import { nextMonth } from "./mcadSync";

const start = "2027-01-31T15:00:00.000Z";
const page = "https://midcad.org/open-records/";
const url = "https://midcad.org/wp-content/uploads/2026/03/2025-AND-PRIOR-DELQ-ATTORNEY-FILE.zip";
const html = '<a href="' + url + '">2025 and Prior Years Delinquent Attorney File</a>';
const list = (date = "2027-01-10", due = "98.32", extra = "") => zip({
  "attorney.txt": bytes("Account|Owner|Property Address|Tax Year|Total Due|As Of\nR000000001|ONE EXAMPLE|1 TEST ST|2025|" + due + "|" + date + extra.split("\n").slice(1).map(r => "\n" + r + "|" + date).join("")),
}, date);

const webUrl = "https://midcad.org/wp-content/uploads/2027/03/2027-MIDLAND-WEB.zip";
const webHtml = '<a href="' + webUrl + '">2027 MCAD Web File</a>';
type Bill = { n: number; due: string; yr?: number; code?: string; plan?: string; defer?: string; suit?: string; late?: string };
/** A web file: the bills, each account's owner and address, and `others` more accounts that owe nothing. */
function web(date: string, bills: Bill[], owners: Record<number, string>, tax = (s: string) => s) {
  const id = (n: number) => "R" + String(n).padStart(9, "0");
  const line = (b: Bill) => [id(b.n), b.yr ?? 2025, b.code ?? "101", b.due, b.due, "", "0", b.plan ?? "", b.defer ?? "False", "1/1/1900 12:00:00 AM", "1/1/1900 12:00:00 AM", b.suit ?? "False", b.late ?? "1/1/1900 12:00:00 AM", "False", "False"].join(",");
  return zip({
    "export_webtax.txt": bytes(tax(["webtax_id,webtax_yr,webtax_code,webtax_base,webtax_due,webtax_latecd,webtax_latedue,webtax_plan,webtax_isdefer,webtax_isdefdtstart,webtax_isdefdtend,webtax_issuit,webtax_pidt,webtax_ispenalty50,webtax_isper", "M000000001,2025,101,5,5,,0,,False,,,False,,False,False", ...bills.map(line)].join("\r\n"))),
    "export_webprop.txt": bytes(["webprop_id,webprop_confidential,webprop_name,webprop_situs", ...Object.entries(owners).map(([n, o]) => `${id(Number(n))},False,${o},${n} TEST ST`)].join("\r\n")),
  }, date);
}

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse(start) });
  DISTRICT_LIMITS.leastOwedCents = 1;
  WEB_LIMITS.accounts = 1;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function prepare() {
  const t = setup();
  const { as, userId } = await signUp(t, "review@example.com", { role: "staff" });
  const site = { zip: list(), html, http: 200, web: undefined as Uint8Array | undefined };
  const request = vi.fn(async (input: string, options: RequestInit) => {
    if (options.redirect !== "error") throw new Error("Must not follow redirects");
    if (input === page) return new Response(site.html, { status: site.http });
    if (input === url) return new Response(site.zip as BodyInit);
    if (input === webUrl) return site.web ? new Response(site.web as BodyInit) : new Response("", { status: 404 });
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

describe("monthly Midland tax list", () => {
  test("only staff can see, enable or run the schedule, and it is dormant until enabled", async () => {
    const { t, status, request, tick } = await prepare();
    const other = (await signUp(t, "other@example.com")).as;
    expect(await status()).toBeNull();
    await tick("2027-03-01");
    await expect(other.query(api.mcadSync.status, {})).rejects.toThrow(/staff/);
    await expect(other.mutation(api.mcadSync.setEnabled, { enabled: true })).rejects.toThrow(/staff/);
    await expect(other.mutation(api.mcadSync.checkNow, {})).rejects.toThrow(/staff/);
    expect(request).not.toHaveBeenCalled();
    expect(nextMonth("2028-01-30", 30)).toBe("2028-02-29T12:12:00.000Z");
    expect(nextMonth("2027-12-31", 31)).toBe("2028-01-31T12:12:00.000Z");
  });

  test("re-check every month, skip identical bytes, and hold every new file until staff save it", async () => {
    const { as, t, site, tick, enable, save, check, request, status, files, records } = await prepare();
    await enable();
    expect(await status()).toMatchObject({ outcome: "review", nextAt: "2027-02-28T12:12:00.000Z", matched: 1, year: 2025, fileDate: "2027-01-10" });
    expect(await records()).toEqual([]);
    expect((await files())[0]).toMatchObject({ status: "ready", source: "cad", directMcad: true });
    await check();
    expect(await files()).toHaveLength(1);
    expect(await records()).toHaveLength(0);
    await save();
    expect(await records()).toMatchObject([{ source: "cad", owedCents: 9832, date: "2027-01-10" }]);
    await tick("2027-02-27");
    expect(request).toHaveBeenCalledTimes(4);
    await tick("2027-02-28");
    expect(await status()).toMatchObject({ outcome: "unchanged", nextAt: "2027-03-31T12:12:00.000Z" });
    expect(await files()).toHaveLength(1);
    site.zip = list("2027-03-15", "11.22");
    await tick("2027-03-31");
    expect(await status()).toMatchObject({ outcome: "review", nextAt: "2027-04-30T12:12:00.000Z" });
    expect(await records()).toMatchObject([{ owedCents: 9832 }]);
    await save();
    expect(await records()).toMatchObject([{ source: "cad", owedCents: 1122, date: "2027-03-15", asOf: "2027-03-15" }]);
    expect(await files()).toHaveLength(2);
    expect(await t.run(ctx => ctx.db.query("recordRequests").collect())).toEqual([]);
    expect(request.mock.calls.map(c => c[0])).toEqual([page, url, page, url, page, url, page, url]);
    await expect(as.mutation(api.signals.replaceRoll, { uploadId: (await files())[0].uploadId!, mostGone: true })).rejects.toThrow(/subset/);
  });

  test("rejects another property by the same owner, transfers, other buildings and conflicting owners, without dropping other sources", async () => {
    const { t, parcel, site, enable, save, records, files } = await prepare();
    await parcel(2, "TWO EXAMPLE", "F1");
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
    const before = (await files()).length;
    await check();
    // Written before the one in review: never stored, and the later one stays.
    expect(await status()).toMatchObject({ outcome: "error", message: expect.stringContaining("older") });
    expect(await files()).toHaveLength(before);
    void as;
    site.zip = zip({ "data.txt": bytes("Unexpected layout") });
    await check();
    expect(await status()).toMatchObject({ outcome: "error" });
    expect((await records()).map(r => r.owedCents).sort()).toEqual([2000, 9832]);
    site.zip = list("2027-04-21", "34.81", "\nR000000002|TWO EXAMPLE|2 TEST ST|2025|10");
    await check();
    expect(await status()).toMatchObject({ outcome: "review" });
    await save();
    expect((await records()).map(r => r.owedCents).sort()).toEqual([1000, 3481]);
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
    expect(await status()).toMatchObject({ outcome: "review", nextAt: "2027-02-28T12:12:00.000Z" });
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
      owing: 1, held: 0, fileDate: "2027-01-10", nextAt: "2027-02-28T12:12:00.000Z" });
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

describe("the newest of the district's two files, and who has paid since", () => {
  const owners = { 1: "ONE EXAMPLE", 2: "TWO EXAMPLE", 3: "THREE EXAMPLE", 4: "FOUR EXAMPLE", 5: "FIVE EXAMPLE", 6: "LAND EXAMPLE" };
  async function county() {
    const t = await prepare();
    for (const n of [2, 3, 4, 5]) await t.parcel(n, owners[n as 2]);
    await t.parcel(6, owners[6], "C1");
    t.site.html = html + webHtml;
    return t;
  }

  test("the web file is used when newer: houses and land, bills past due only, and plans, suits and bankruptcies held out", async () => {
    const { t, site, enable, save, records, status, files } = await county();
    DISTRICT_LIMITS.leastOwedCents = 250_00;
    site.web = web("2027-01-20", [
      { n: 1, due: "300.10" }, { n: 1, due: "50", code: "165" }, { n: 1, due: "40", yr: 2024 }, { n: 1, due: "900", yr: 2026 },
      { n: 1, due: "700", yr: 2025, code: "102", late: "7/1/2027 12:00:00 AM" },
      { n: 2, due: "400", plan: "H" }, { n: 3, due: "400", suit: "True" }, { n: 4, due: "400", defer: "True" }, { n: 5, due: "249.99" }, { n: 6, due: "400" }, { n: 6, due: "-3", yr: 2024 },
    ], owners);
    await enable();
    expect(await status()).toMatchObject({ outcome: "review", matched: 2, owing: 6, held: 3, year: 2025, fileDate: "2027-01-20", nextAt: "2027-02-28T12:12:00.000Z" });
    expect((await files())[0]).toMatchObject({ webFile: true, name: expect.stringContaining("Web File") });
    await save();
    expect((await records()).map(r => [r.caseNumber, r.owedCents, r.yearsOwed, r.asOf]).sort()).toEqual([["R000000001", 39010, 2, "2027-01-20"], ["R000000006", 40000, 1, "2027-01-20"]]);
    expect((await t.query(internal.signals.wholesaleRecordPage, { county: "Midland" })).rows).toMatchObject([{ owedAsOf: "2027-01-20" }, { owedAsOf: "2027-01-20" }]);
  });

  test("one broken link is said out loud and the other file still works; both broken changes nothing", async () => {
    const { site, enable, check, status, files } = await county();
    await enable();
    expect(await status()).toMatchObject({ outcome: "review", fileDate: "2027-01-10", note: expect.stringContaining("404") });
    site.web = web("2027-01-20", [{ n: 1, due: "300" }], owners);
    site.html = webHtml;
    await check();
    expect(await status()).toMatchObject({ outcome: "review", fileDate: "2027-01-20", note: expect.stringMatching(/No cumulative.*Bankruptcies/) });
    // The older one it takes the place of can't be saved by mistake.
    expect(await files()).toHaveLength(1);
    site.html = webHtml.replace("https://midcad.org", "https://elsewhere.example");
    await check();
    expect(await status()).toMatchObject({ outcome: "error", message: expect.stringContaining("MCAD's own site") });
    site.html = "nothing";
    await check();
    expect(await status()).toMatchObject({ outcome: "error" });
  });

  test("a cut-off, changed or partial web file is never used", async () => {
    const { site, enable, check, status } = await county();
    site.html = webHtml;
    site.web = web("2027-01-20", [{ n: 1, due: "300" }], owners, s => s.replace("webtax_due", "other"));
    await enable();
    expect(await status()).toMatchObject({ outcome: "error", message: expect.stringContaining("layout") });
    for (const [bad, why] of [["300,1", /columns/], ["x", /unclear/]] as const) {
      site.web = web("2027-01-20", [{ n: 1, due: bad }], owners);
      await check();
      expect((await status())!.message).toMatch(why);
    }
    WEB_LIMITS.accounts = 2;
    site.web = web("2027-01-20", [{ n: 1, due: "300" }], owners);
    await check();
    expect((await status())!.message).toMatch(/whole county/);
    // Stated longer than what arrived.
    WEB_LIMITS.accounts = 1;
    const cut = web("2027-01-20", [{ n: 1, due: "300" }], owners);
    const view = new DataView(cut.buffer);
    for (let i = cut.length - 22; i >= 0; i--) if (view.getUint32(i, true) === 0x02014b50) view.setUint32(i + 24, view.getUint32(i + 24, true) + 9, true);
    site.web = cut;
    await check();
    expect((await status())!.message).toMatch(/incomplete/);
  });

  /** Records as they were loaded: by hand, with no balance date, stamped with the day they came. */
  const loaded = async (t: Awaited<ReturnType<typeof county>>["t"], rows: Array<[n: number, owedCents: number, extra?: object]>, date = "2027-01-25") =>
    t.run(async ctx => {
      for (const [n, owedCents, extra] of rows) {
        const caseNumber = "R" + String(n).padStart(9, "0");
        const p = await ctx.db.query("parcels").withIndex("by_cad_id", q => q.eq("cadId", caseNumber)).first();
        await ctx.db.insert("sellerRecords", { county: "Midland", kind: "tax_delinquent", source: "cad", parcelId: p!._id, caseNumber, owedCents, date, importedAt: start, sourceId: `record:Midland:tax_delinquent${extra && "source" in extra ? "" : ":cad"}:${caseNumber}#${p!._id}`, ...extra });
      }
    });

  test("who paid is marked and stays until staff take them off; plans, suits and the county's own records are left alone", async () => {
    const { t, as, site, enable, save, records, status, settle, tick } = await county();
    await loaded(t, [[1, 30000], [2, 40000], [3, 40000], [4, 50000], [5, 60000], [6, 70000, { caseNumber: undefined }]]);
    await loaded(t, [[5, 100, { source: undefined }]]);
    const first = [{ n: 1, due: "300" }, { n: 2, due: "400", plan: "Q" }, { n: 3, due: "400", suit: "True" }, { n: 4, due: "500" }, { n: 5, due: "555" }];
    site.web = web("2027-01-20", first, owners);
    await enable();
    await save();
    const byAccount = async () => Object.fromEntries((await records()).filter(r => r.source).map(r => [r.caseNumber ?? "none", r]));
    // The same amount is that file's. Another amount on a list loaded since can't be dated, and is kept as it was.
    expect((await byAccount()).R000000002).toMatchObject({ asOf: "2027-01-20", owedCents: 40000 });
    expect((await byAccount()).R000000005).toMatchObject({ owedCents: 60000 });
    expect((await byAccount()).R000000005.asOf).toBeUndefined();
    expect((await status())!.cleared).toBeUndefined();

    site.web = web("2027-02-20", [{ n: 2, due: "150", plan: "Q" }, { n: 3, due: "400", suit: "True" }, { n: 4, due: "500" }], owners);
    await tick("2027-02-28");
    expect(await records()).toHaveLength(7);
    expect(Object.values(await byAccount()).some(r => r.clearedAsOf)).toBe(false);
    await save();
    const now = await byAccount();
    expect(Object.entries(now).filter(([, r]) => r.clearedAsOf).map(([k]) => k).sort()).toEqual(["R000000001", "R000000005"]);
    expect(now.R000000002).toMatchObject({ owedCents: 15000, asOf: "2027-02-20" });
    expect(now.none.asOf).toBeUndefined();
    const { cleared } = (await status())!;
    expect(cleared).toMatchObject({ found: 2, of: 6, most: false, asOf: "2027-02-20" });
    expect(await records()).toHaveLength(7);

    const guest = (await signUp(t, "guest@example.com")).as;
    await expect(guest.mutation(api.signals.takeOffCleared, { id: cleared!.id })).rejects.toThrow(/staff/);
    await expect(guest.mutation(api.signals.keepCleared, { id: cleared!.id })).rejects.toThrow(/staff/);
    await as.mutation(api.signals.keepCleared, { id: cleared!.id });
    expect((await status())!.cleared).toMatchObject({ state: "kept" });
    expect(await records()).toHaveLength(7);
    await as.mutation(api.signals.takeOffCleared, { id: cleared!.id });
    await expect(as.mutation(api.signals.takeOffCleared, { id: cleared!.id })).rejects.toThrow(/already/);
    await settle();
    expect(Object.keys(await byAccount()).sort()).toEqual(["R000000002", "R000000003", "R000000004", "none"]);
    expect((await records()).filter(r => !r.source)).toHaveLength(1);
    expect((await status())!.cleared).toMatchObject({ state: "off", gone: 2 });
    expect((await as.query(api.signals.wholesaleLists, { county: "Midland" })).lists.find(l => l.key === "tax")).toMatchObject({ amountsAsOf: "2027-02-20" });
  });

  test("more than half coming off has to be said out loud, and an account that owes again is no longer marked", async () => {
    const { t, as, site, enable, save, records, status, check } = await county();
    await loaded(t, [[1, 30000], [2, 40000], [3, 40000]], "2027-01-02");
    site.web = web("2027-01-20", [{ n: 4, due: "500" }], owners);
    await enable();
    await save();
    const { cleared } = (await status())!;
    expect(cleared).toMatchObject({ found: 3, of: 4, most: true });
    await expect(as.mutation(api.signals.takeOffCleared, { id: cleared!.id })).rejects.toThrow(/more than half/);
    site.web = web("2027-01-28", [{ n: 2, due: "400", plan: "H" }, { n: 4, due: "500" }], owners);
    await check();
    await save();
    await expect(as.mutation(api.signals.takeOffCleared, { id: cleared!.id, mostGone: true })).rejects.toThrow(/changed/);
    expect((await records()).filter(r => r.clearedAsOf).map(r => r.caseNumber).sort()).toEqual(["R000000001", "R000000003"]);
  });

  test("a next check set three months off is due at once, and then runs monthly", async () => {
    const { t, enable, tick, request, status } = await prepare();
    await enable();
    await t.run(async ctx => ctx.db.patch((await ctx.db.query("mcadSync").unique())!._id, { nextAt: "2027-04-30T12:12:00.000Z" }));
    const before = request.mock.calls.length;
    await tick("2027-02-02");
    expect(request.mock.calls.length).toBeGreaterThan(before);
    expect((await status())!.nextAt).toBe("2027-03-31T12:12:00.000Z");
    const once = request.mock.calls.length;
    await tick("2027-02-03");
    expect(request.mock.calls.length).toBe(once);
  });

  test("bankruptcies in the attorney file are held out of the web file's list, and still owe", async () => {
    const names = "yr id code geoid ownerid owner_name owner_incareof owner_line1 owner_line2 owner_line3 owner_city owner_state owner_zip owner_interest legal stmtnum payplan examt txbl morate israte rate tax paid isnsf iswarrant warrantdt isinstall isquarter issplit isbankrupt bankruptnum bankruptdtstart bankruptdtend isdefer defdtstart defdtend issuit suitnum suitfiledt suitjdgdt returnmailcd situsstreet situsdir situsnum situssfx situssfx2 situsunitind situsunitnum situszip latecd latefee latepaid ispersonal pidt isinterestonly contractdt".split(" ");
    const row = (n: number, extra: Record<string, string> = {}) => {
      const values: Record<string, string> = { yr: "2025", id: "R00000000" + n, code: "CITY", ownerid: "1", owner_name: "TEST", tax: "400", paid: "0", situsstreet: "TEST", situsnum: String(n), ...extra };
      return names.map(k => values[k] ?? (k.startsWith("is") ? "False" : "")).join(",");
    };
    const { site, enable, status } = await county();
    site.zip = zip({ "a.csv": bytes([names.join(","), row(1, { isbankrupt: "True" }), row(2)].join("\n")) }, "2027-01-10");
    site.web = web("2027-01-20", [{ n: 1, due: "300" }, { n: 2, due: "300" }], owners);
    await enable();
    expect(await status()).toMatchObject({ matched: 1, owing: 2, held: 1 });
    expect((await status())!.note).toBeUndefined();
  });
});
