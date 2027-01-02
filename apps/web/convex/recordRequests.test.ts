import { createHash } from "node:crypto";
import { brotliCompressSync, deflateRawSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { mailKey, ownerKey } from "./lib/outreach";
import { addressKey, looseKey } from "./lib/parcels";
import { OFFICES, fromOffice, isEmail, letterFor, officeOf } from "./lib/recordOffices";
import { fileText } from "./lib/sheet";
import { RECORD_KINDS } from "./lib/signals";
import { setup, signUp } from "./test.setup";

const NOW = Date.parse("2026-12-24T15:00:00.000Z");
const SECRET = "whsec_" + btoa("a-test-secret-of-some-length");
beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  vi.stubEnv("RESEND_API_KEY", "re_test");
  vi.stubEnv("REPLY_DOMAIN", "replies.webbleads.com");
  vi.stubEnv("RESEND_WEBHOOK_SECRET", SECRET);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

type T = ReturnType<typeof setup>;
const settle = (t: T) => t.finishAllScheduledFunctions(vi.runAllTimers);
const enc = (s: string) => new TextEncoder().encode(s);

/** An .xlsx as Excel lays one out: a zip of XML parts. */
function zip(parts: Record<string, string>): Uint8Array {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let at = 0;
  for (const [name, body] of Object.entries(parts)) {
    const data = deflateRawSync(Buffer.from(body));
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0);
    h.writeUInt16LE(8, 8);
    h.writeUInt32LE(data.length, 18);
    h.writeUInt16LE(name.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(8, 10);
    c.writeUInt32LE(data.length, 20);
    c.writeUInt16LE(name.length, 28);
    c.writeUInt32LE(at, 42);
    local.push(h, Buffer.from(name), data);
    central.push(c, Buffer.from(name));
    at += 30 + name.length + data.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(parts).length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(at, 16);
  return new Uint8Array(Buffer.concat([...local, dir, end]));
}
const sheet = (rows: string) => `<?xml version="1.0"?><worksheet><cols><col min="1" max="2"/></cols><sheetData>${rows}</sheetData></worksheet>`;

/** The email service: what was sent, and the files on what comes back. */
function mail(files: Array<{ id?: string; filename: string; body: string | Uint8Array; content_type?: string; size?: number }> = [], over: { text?: string; dmarc?: string; sendFails?: boolean } = {}) {
  const out: Array<{ to: string[]; subject: string; text: string; reply_to?: string }> = [];
  const state = { files, down: false };
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === "https://api.resend.com/emails") {
      if (over.sendFails) return new Response(JSON.stringify({ message: "domain not verified" }), { status: 403 });
      out.push(JSON.parse(String(init!.body)));
      return new Response(JSON.stringify({ id: "em_1" }));
    }
    if (url.includes("/attachments")) {
      if (state.down) return new Response("no", { status: 500 });
      return new Response(JSON.stringify({ data: state.files.map((f, i) => ({ id: f.id ?? `att_${i}`, filename: f.filename, size: f.size ?? f.body.length, content_type: f.content_type ?? "text/csv", download_url: `https://files.example/${i}` })) }));
    }
    if (url.startsWith("https://files.example/")) {
      const body = state.files[Number(url.split("/").pop())].body;
      return new Response(typeof body === "string" ? body : (body as unknown as BodyInit));
    }
    if (url.startsWith("https://api.resend.com/emails/receiving/")) return new Response(JSON.stringify({ text: over.text ?? "Here you go.", headers: {}, ...(over.dmarc ? { authentication: { dmarc: over.dmarc } } : {}) }));
    throw new Error(`unexpected ${url}`);
  }));
  return { out, state };
}

async function parcel(t: T, site: string, owner: string) {
  const mailing = { address: site, city: "MIDLAND", state: "TX", zip: "79701" };
  return (await t.run((ctx) =>
    ctx.db.insert("parcels", {
      county: "Midland", cadId: `T:${site}`, useCode: "A1", siteAddress: site, addressKey: addressKey(site), looseKey: looseKey(site), owner,
      ownerKey: `${ownerKey(owner)}|${mailKey(mailing) ?? ""}`, ownerOccupied: true, companyOwned: false, marketValueCents: 20_000_000, deedDate: "2018-04-02", importedAt: "2026-12-01T00:00:00.000Z", mailing,
    }),
  )) as Id<"parcels">;
}
const staff = async (t: T) => {
  const co = await signUp(t, "ops@webb.example", { role: "staff" });
  await t.run((ctx) => ctx.db.patch(co.organizationId, { toolsUnlockedAt: "2026-10-01T00:00:00.000Z" }));
  return co;
};
const ask = (office = "midland_tax", over: Record<string, unknown> = {}) => {
  const o = officeOf(office)!;
  const who = { name: "Sam Staff", phone: "432-555-0100" };
  return { office, email: o.email ?? "clerk@co.midland.tx.us", ...who, ...letterFor(o, who, NOW), repeat: false, ...over };
};
async function deliver(t: T, to: string, from = "Tax Office <tax101@co.midland.tx.us>", id = "in_1", subject = "RE: list") {
  const body = JSON.stringify({ type: "email.received", data: { email_id: id, from, to: [to], subject } });
  const ts = Math.floor(Date.now() / 1000);
  const key = await crypto.subtle.importKey("raw", Uint8Array.from(atob(SECRET.slice(6)), (c) => c.charCodeAt(0)), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc(`m.${ts}.${body}`)));
  return t.fetch("/email/inbound", { method: "POST", headers: { "svix-id": "m", "svix-timestamp": String(ts), "svix-signature": `v1,${btoa(String.fromCharCode(...mac))}` }, body });
}
const ROLL = "Account,Owner,Property Address,Amount Due\nA1,ADAMS AMY,1 MAIN ST,900\nA2,BAKER BOB,2 MAIN ST,500\nA3,SMITH JOHN,,100\nA4,NOBODY HERE,99 NOWHERE RD,50\nA5,PAID PAT,5 MAIN ST,0";
const homes = async (t: T) => {
  await parcel(t, "1 MAIN ST", "ADAMS AMY");
  await parcel(t, "2 MAIN ST", "BAKER BOB");
  await parcel(t, "5 OAK ST", "SMITH JOHN");
  return await parcel(t, "9 PINE ST", "SMITH JOHN");
};

describe("asking an office", () => {
  test("every list has an office and a letter with nothing left to fill in; emails that are listed are real ones", () => {
    const asked = (county: string) => new Set(OFFICES.filter((o) => o.county === county).map((o) => o.kind));
    expect(asked("Ector")).toEqual(new Set(RECORD_KINDS));
    // Midland's unsafe buildings are read from the city's map.
    expect(asked("Midland")).toEqual(new Set(RECORD_KINDS.filter((k) => k !== "unsafe_building")));
    for (const o of OFFICES) {
      const { subject, body } = letterFor(o, { name: "Sam Staff", phone: "432-555-0100" }, NOW);
      expect(subject).toContain(o.city ? `City of ${o.city}` : `${o.county} County`);
      expect(body).toMatch(/Sam Staff\n432-555-0100$/);
      expect(body).not.toMatch(/\[|undefined/);
      if (o.email) expect(isEmail(o.email)).toBe(true);
      // Court records aren't under the public information act.
      expect(body.includes("Chapter 552")).toBe(!["probate", "divorce", "eviction", "tax_suit"].includes(o.kind));
    }
    expect(letterFor(officeOf("midland_probate")!, { name: "a", phone: "b" }, NOW).body).toContain("since December 24, 2025");
  });

  test("goes once, answers come to its own address, and a second tap the same day is refused", async () => {
    const t = setup();
    const { as } = await staff(t);
    const { out } = mail();
    expect(await as.action(api.recordRequests.send, ask())).toEqual({ ok: true });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ to: ["tax101@co.midland.tx.us"], subject: "Public information request: delinquent property tax list, Midland County" });
    expect(out[0].reply_to).toMatch(/^r-[\w-]{20,}@replies\.webbleads\.com$/);
    await expect(as.action(api.recordRequests.send, ask())).rejects.toThrow(/already asked this office today/);
    expect(out).toHaveLength(1);
    const { offices, signature } = await as.query(api.recordRequests.offices, {});
    expect(offices.find((o) => o.key === "midland_tax")!.asked).toMatchObject({ status: "sent", late: false, repliesHere: true, replies: [] });
    expect(signature).toEqual({ name: "Sam Staff", phone: "432-555-0100" });
    vi.setSystemTime(NOW + 16 * 86_400_000);
    expect((await as.query(api.recordRequests.offices, {})).offices.find((o) => o.key === "midland_tax")!.asked!.late).toBe(true);
  });

  test("a missing address, name or phone is refused; a failed send says why and can be tried again", async () => {
    const t = setup();
    const { as } = await staff(t);
    for (const [over, why] of [[{ email: "" }, /email address/], [{ name: " " }, /name and phone/], [{ phone: "" }, /name and phone/], [{ body: "" }, /empty/], [{ office: "nope" }, /isn't one/]] as const)
      await expect(as.action(api.recordRequests.send, ask("midland_tax", over))).rejects.toThrow(why);
    mail([], { sendFails: true });
    expect(await as.action(api.recordRequests.send, ask())).toEqual({ ok: false, error: "domain not verified" });
    const { out } = mail();
    expect(await as.action(api.recordRequests.send, ask())).toEqual({ ok: true });
    expect(out).toHaveLength(1);
  });

  test("until the app can take email, the answer goes to the person who asked", async () => {
    vi.stubEnv("REPLY_DOMAIN", "");
    const t = setup();
    const { as } = await staff(t);
    const { out } = mail();
    await as.action(api.recordRequests.send, ask());
    expect(out[0].reply_to).toBe("ops@webb.example");
    expect((await as.query(api.recordRequests.offices, {})).offices.find((o) => o.key === "midland_tax")!.asked).toMatchObject({ repliesHere: false });
  });

  test("asked again only where that's on, three months later, and only once they answered", async () => {
    const t = setup();
    const { as } = await staff(t);
    const { out } = mail([{ filename: "roll.csv", body: ROLL }]);
    await as.action(api.recordRequests.send, ask("midland_tax", { repeat: true }));
    await as.action(api.recordRequests.send, ask("midland_cad"));
    await as.action(api.recordRequests.send, ask("midland_probate", { repeat: true }));
    await deliver(t, out[0].reply_to!);
    await deliver(t, out[1].reply_to!, "x@midcad.org", "in_2");
    await settle(t);
    vi.setSystemTime(Date.parse("2027-03-20T15:00:00Z"));
    expect(await t.mutation(internal.recordRequests.repeatDue, {})).toEqual({ asked: 0 });
    vi.setSystemTime(Date.parse("2027-03-25T15:00:00Z"));
    out.length = 0;
    expect(await t.mutation(internal.recordRequests.repeatDue, {})).toEqual({ asked: 1 });
    await settle(t);
    expect(out.map((m) => m.to)).toEqual([["tax101@co.midland.tx.us"]]);
    // The new one is waiting for its answer: tomorrow's look sends nothing.
    vi.setSystemTime(Date.parse("2027-08-25T15:00:00Z"));
    expect(await t.mutation(internal.recordRequests.repeatDue, {})).toEqual({ asked: 0 });
  });

  test("only staff", async () => {
    const t = setup();
    const { out } = mail();
    const customer = await signUp(t, "owner@roof.example");
    await expect(customer.as.action(api.recordRequests.send, ask())).rejects.toThrow(/staff/);
    await expect(customer.as.query(api.recordRequests.offices, {})).rejects.toThrow(/staff/);
    await expect(customer.as.query(api.recordFiles.list, {})).rejects.toThrow(/staff/);
    await expect(customer.as.mutation(api.recordFiles.uploadUrl, {})).rejects.toThrow(/staff/);
    const { as } = await staff(t);
    await as.action(api.recordRequests.send, ask());
    const [r] = await t.run((ctx) => ctx.db.query("recordRequests").collect());
    await expect(customer.as.action(api.recordRequests.writeBack, { id: r._id, text: "hi" })).rejects.toThrow(/staff/);
    await expect(customer.as.mutation(api.recordRequests.setRepeat, { id: r._id, repeat: true })).rejects.toThrow(/staff/);
    const storageId = await t.run((ctx) => ctx.storage.store(new Blob([ROLL])));
    const id = await as.mutation(api.recordFiles.fromUpload, { storageId, name: "a.csv", county: "Midland", kind: "tax_delinquent" });
    for (const f of [api.recordFiles.save, api.recordFiles.checkNow, api.recordFiles.setAside]) await expect(customer.as.mutation(f, { id })).rejects.toThrow(/staff/);
    await expect(customer.as.query(api.recordFiles.original, { id })).rejects.toThrow(/staff/);
    await expect(customer.as.action(api.recordFiles.unclear, { id })).rejects.toThrow(/staff/);
    expect(out).toHaveLength(1);
  });
});

describe("the list comes back", () => {
  test("start to finish: asked, answered, checked, saved, the unclear one picked, and on the Outreach list", async () => {
    const t = setup();
    const co = await staff(t);
    const right = await homes(t);
    const { out } = mail([{ filename: "logo.png", body: "x", content_type: "image/png" }, { filename: "Delinquent.csv", body: ROLL }]);
    await co.as.action(api.recordRequests.send, ask());
    expect((await deliver(t, out[0].reply_to!)).status).toBe(200);
    // Told twice, it's one answer.
    expect((await deliver(t, out[0].reply_to!)).status).toBe(200);
    await settle(t);
    let files = await co.as.query(api.recordFiles.list, {});
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({
      name: "Delinquent.csv", from: "Tax Office <tax101@co.midland.tx.us>", status: "ready", county: "Midland", kind: "tax_delinquent",
      check: { read: 5, rows: 4, matched: 2, unclear: 1, paid: 1, foreclosures: 0, warnings: [] },
    });
    // Nothing on a list yet.
    expect(await t.run(async (ctx) => (await ctx.db.query("sellerRecords").collect()).length)).toBe(0);
    // Whoever asked is told, with nobody's name in it.
    expect(out[1]).toMatchObject({ to: ["ops@webb.example"], subject: "A list came in from Midland County tax office" });
    expect(out[1].text).not.toMatch(/ADAMS|Adams/);
    expect((await co.as.query(api.recordRequests.offices, {})).offices.find((o) => o.key === "midland_tax")!.asked).toMatchObject({ answeredAt: expect.any(String), replies: [{ text: "Here you go.", trusted: true, files: 1 }] });

    const { id } = files[0];
    await co.as.mutation(api.recordFiles.save, { id });
    await expect(co.as.mutation(api.recordFiles.save, { id })).rejects.toThrow(/isn't ready/);
    await settle(t);
    files = await co.as.query(api.recordFiles.list, {});
    expect(files[0]).toMatchObject({ status: "saved", saved: { matched: 2, unclear: 1, notFound: 1, missing: 0 } });
    const left = await co.as.action(api.recordFiles.unclear, { id });
    expect(left.map((u) => [u.line, u.candidates.length])).toEqual([[4, 2], [5, 0]]);
    await co.as.mutation(api.signals.placeRecords, { county: "Midland", kind: "tax_delinquent", uploadId: files[0].uploadId!, picks: [{ row: left[0].row, parcelIds: [right] }] });
    await co.as.mutation(api.recordFiles.placed, { id, lines: [4] });
    expect((await co.as.action(api.recordFiles.unclear, { id })).map((u) => u.line)).toEqual([5]);
    await settle(t);
    const list = await co.as.query(api.outreach.preview, { organizationId: co.organizationId, definition: { county: "Midland", who: "wholesale", wholesale: "tax" } });
    expect(list.rows.map((r) => r.name)).toEqual(["Adams Amy", "Baker Bob", "Smith John"]);
    // The file is kept as it came.
    expect(await co.as.query(api.recordFiles.original, { id })).toBeTruthy();
  });

  test("from anyone else, or failing the mail checks: kept, unread, until staff say it's all right", async () => {
    const t = setup();
    const { as } = await staff(t);
    await homes(t);
    const { out } = mail([{ filename: "list.csv", body: ROLL }]);
    await as.action(api.recordRequests.send, ask());
    await deliver(t, out[0].reply_to!, "Tax Office <tax101@co.midland.tx.us.evil.example>");
    await settle(t);
    const [f] = await as.query(api.recordFiles.list, {});
    expect(f).toMatchObject({ status: "held" });
    expect(f.check).toBeUndefined();
    expect((await as.query(api.recordRequests.offices, {})).offices.find((o) => o.key === "midland_tax")!.asked!.answeredAt).toBeUndefined();
    await expect(as.mutation(api.recordFiles.save, { id: f.id })).rejects.toThrow(/isn't ready/);
    await as.mutation(api.recordFiles.checkNow, { id: f.id });
    await settle(t);
    expect((await as.query(api.recordFiles.list, {}))[0]).toMatchObject({ status: "ready" });

    const spoofed = mail([{ filename: "list.csv", body: ROLL }], { dmarc: "fail" });
    await deliver(t, out[0].reply_to!, "tax101@co.midland.tx.us", "in_9");
    await settle(t);
    expect((await as.query(api.recordFiles.list, {}))[0]).toMatchObject({ status: "held" });
    expect(spoofed.out).toHaveLength(1);
  });

  test("who counts as the office", () => {
    const tax = officeOf("midland_tax");
    expect(fromOffice("Jo <jo@mcounty.com>", "tax101@co.midland.tx.us", tax)).toBe(true);
    expect(fromOffice("jo@sub.co.midland.tx.us", "tax101@co.midland.tx.us", tax)).toBe(true);
    expect(fromOffice("jo@notmcounty.com", "tax101@co.midland.tx.us", tax)).toBe(false);
    expect(fromOffice('"tax101@co.midland.tx.us" <jo@bad.example>', "tax101@co.midland.tx.us", tax)).toBe(false);
    // An office on a shared email service: only that very address.
    expect(fromOffice("clerk.tx@gmail.com", "clerk.tx@gmail.com", {})).toBe(true);
    expect(fromOffice("someone@gmail.com", "clerk.tx@gmail.com", {})).toBe(false);
  });

  test("a PDF is kept and asked for again as a spreadsheet; no file at all is a message to read", async () => {
    const t = setup();
    const { as } = await staff(t);
    const { out, state } = mail([{ filename: "roll.pdf", body: "%PDF-1.7 ...", content_type: "application/pdf" }], { text: "This will cost $45. Shall we go ahead?" });
    await as.action(api.recordRequests.send, ask());
    await deliver(t, out[0].reply_to!);
    await settle(t);
    const [f] = await as.query(api.recordFiles.list, {});
    expect(f).toMatchObject({ status: "unreadable", error: "This is a PDF, which the app can't read." });
    expect(await as.action(api.recordRequests.writeBack, { id: f.requestId!, text: "Could you send a spreadsheet?" })).toEqual({ ok: true });
    expect(out.at(-1)).toMatchObject({ to: ["tax101@co.midland.tx.us"], subject: expect.stringMatching(/^Re: /), reply_to: out[0].reply_to });
    await expect(as.action(api.recordRequests.writeBack, { id: f.requestId!, text: "again" })).rejects.toThrow(/just wrote/);
    state.files = [];
    await deliver(t, out[0].reply_to!, "tax101@co.midland.tx.us", "in_2");
    await settle(t);
    expect(out.at(-1)!.subject).toBe("Midland County tax office wrote back");
    expect((await as.query(api.recordRequests.offices, {})).offices.find((o) => o.key === "midland_tax")!.asked!.replies[0]).toMatchObject({ text: "This will cost $45. Shall we go ahead?", files: 0 });
    // An out-of-office is noted, and nobody is emailed about it.
    const n = out.length;
    await deliver(t, out[0].reply_to!, "tax101@co.midland.tx.us", "in_3", "Automatic reply: closed for Christmas");
    await settle(t);
    expect(out).toHaveLength(n);
  });

  test("files that couldn't be fetched can be tried again, and none comes in twice", async () => {
    const t = setup();
    const { as } = await staff(t);
    await homes(t);
    const { out, state } = mail([{ filename: "a.csv", body: ROLL }, { filename: "huge.csv", body: "x", size: 30 * 1024 * 1024 }]);
    await as.action(api.recordRequests.send, ask());
    state.down = true;
    await deliver(t, out[0].reply_to!);
    await settle(t);
    const reply = async () => (await as.query(api.recordRequests.offices, {})).offices.find((o) => o.key === "midland_tax")!.asked!.replies[0];
    expect(await reply()).toMatchObject({ stuck: true, error: expect.stringContaining("couldn't be brought in") });
    state.down = false;
    await as.mutation(api.recordRequests.retryReply, { replyId: (await reply()).id });
    await settle(t);
    expect(await reply()).toMatchObject({ stuck: false, files: 1, error: "huge.csv is too big" });
    expect(await as.query(api.recordFiles.list, {})).toHaveLength(1);
  });

  test("an address that isn't one of ours goes on to the other replies, as before", async () => {
    const t = setup();
    mail();
    expect((await deliver(t, "r-someothertoken123@replies.webbleads.com")).status).toBe(200);
    expect(await t.run(async (ctx) => (await ctx.db.query("recordReplies").collect()).length)).toBe(0);
  });
});

describe("a list staff pick themselves", () => {
  const pick = async (t: T, as: Awaited<ReturnType<typeof staff>>["as"], body: string | Uint8Array, kind: (typeof RECORD_KINDS)[number], source?: "cad") => {
    const storageId = await t.run((ctx) => ctx.storage.store(new Blob([body as BlobPart])));
    const id = await as.mutation(api.recordFiles.fromUpload, { storageId, name: "list.csv", county: "Midland", kind, source });
    await settle(t);
    return id;
  };

  test("gets the same check, with what looks wrong said: part of a list, an old one, the wrong one, foreclosures", async () => {
    const t = setup();
    const { as } = await staff(t);
    for (let i = 1; i <= 10; i++) await parcel(t, `${i} MAIN ST`, `OWNER NUMBER${i}`);
    const roll = (n: number) => `Account,Owner,Property Address,Amount Due\n${Array.from({ length: n }, (_, i) => `A${i},OWNER NUMBER${i + 1},${i + 1} MAIN ST,100`).join("\n")}`;
    const warnings = async () => (await as.query(api.recordFiles.list, {}))[0].check?.warnings;
    const whole = await pick(t, as, roll(10), "tax_delinquent");
    expect(await warnings()).toEqual([]);
    await as.mutation(api.recordFiles.save, { id: whole });
    await settle(t);
    vi.setSystemTime(Date.now() + 1000);
    await pick(t, as, roll(3), "tax_delinquent");
    expect(await warnings()).toEqual(["This list has 3 on it. The last one had 10. It may be only part of the list."]);
    // The appraisal district's is measured against its own.
    vi.setSystemTime(Date.now() + 1000);
    await pick(t, as, roll(3), "tax_delinquent", "cad");
    expect(await warnings()).toEqual([]);
    vi.setSystemTime(Date.now() + 1000);
    await pick(t, as, "Case Number,Style,File Date\n1,FIRST BANK V. NUMBER1 OWNER,1/5/2026\n2,X V. NOT HERE,1/2/2026\n3,X V. NOR HERE,1/2/2026\n4,NOTICE OF TRUSTEE'S SALE,1/2/2026", "lis_pendens");
    expect(await warnings()).toEqual([
      "Only 1 of 3 match a property here. It may be the wrong county or the wrong kind of list.",
      "The newest record is from January 5, 2026. The list may be old.",
      "1 foreclosure notice was left out. Add those homes in Auction. Don't contact the owners.",
    ]);
  });

  test("a file with nothing to go by says so; one set aside leaves the page; a pick answers what was asked", async () => {
    const t = setup();
    const { as } = await staff(t);
    await homes(t);
    mail();
    await as.action(api.recordRequests.send, ask());
    const empty = await pick(t, as, "Hello,there\n1,2", "tax_delinquent");
    expect((await as.query(api.recordFiles.list, {}))[0]).toMatchObject({ status: "unreadable", error: expect.stringContaining("None of the 2 rows match a property here") });
    await as.mutation(api.recordFiles.setAside, { id: empty });
    expect(await as.query(api.recordFiles.list, {})).toEqual([]);
    const id = await pick(t, as, ROLL, "tax_delinquent");
    await as.mutation(api.recordFiles.save, { id });
    await settle(t);
    expect((await as.query(api.recordRequests.offices, {})).offices.find((o) => o.key === "midland_tax")!.asked!.answeredAt).toBeTruthy();
  });

  test("a save that stops part way can be done again, and nothing goes on twice", async () => {
    const t = setup();
    const { as } = await staff(t);
    await homes(t);
    const id = await pick(t, as, ROLL, "tax_delinquent");
    await as.mutation(api.recordFiles.save, { id });
    // The upload it was saving into is closed under it.
    await t.run(async (ctx) => { for (const u of await ctx.db.query("sellerUploads").collect()) await ctx.db.patch(u._id, { status: "done" }); });
    await settle(t);
    expect((await as.query(api.recordFiles.list, {}))[0]).toMatchObject({ status: "ready", error: expect.stringContaining("Saving stopped part way") });
    vi.setSystemTime(Date.now() + 1000);
    await as.mutation(api.recordFiles.save, { id });
    await settle(t);
    expect((await as.query(api.recordFiles.list, {}))[0]).toMatchObject({ status: "saved" });
    expect(await t.run(async (ctx) => (await ctx.db.query("sellerRecords").collect()).length)).toBe(2);
  });
});

describe("reading the file", () => {
  test("Excel: shared and inline words, dates, leading zeros, gaps, the biggest sheet", () => {
    const text = fileText(zip({
      "xl/workbook.xml": "<workbook><workbookPr/></workbook>",
      "xl/sharedStrings.xml": '<sst><si><t>Account</t></si><si><r><t>Own</t></r><r><t xml:space="preserve">er &amp; Co</t></r><rPh><t>no</t></rPh></si><si><t>Filed</t></si></sst>',
      "xl/styles.xml": '<styleSheet><numFmts><numFmt numFmtId="164" formatCode="m/d/yyyy;@"/><numFmt numFmtId="165" formatCode="000000"/><numFmt numFmtId="166" formatCode="[Red]&quot;day&quot; 0.00"/></numFmts><cellStyleXfs><xf numFmtId="14"/></cellStyleXfs><cellXfs><xf numFmtId="0"/><xf numFmtId="164"/><xf numFmtId="165"/><xf numFmtId="166"/></cellXfs></styleSheet>',
      "xl/worksheets/sheet1.xml": sheet('<row r="1"><c r="A1" t="s"><v>0</v></c></row>'),
      "xl/worksheets/sheet2.xml": sheet(
        '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="D1" t="s"><v>2</v></c></row><row r="2"/><row r="3"><c r="A3" s="2"><v>1234</v></c><c r="B3" t="inlineStr"><is><t>SMITH, "JO"</t></is></c><c r="C3" s="3"/><c r="D3" s="1"><v>46380</v></c></row><row r="4"><c r="A4"><v>1.2345678901E10</v></c><c r="B4" s="3"><v>0.30000000000000004</v></c><c r="D4" t="e"><v>#REF!</v></c></row>',
      ),
    }));
    expect(text.split("\n")).toEqual(["Account,Owner & Co,,Filed", '001234,"SMITH, ""JO""",,2026-12-24', "12345678901,0.3,,"]);
  });

  test("what isn't a list says what it is", () => {
    for (const [bytes, why] of [
      [enc("%PDF-1.4"), /PDF/], [new Uint8Array(), /empty/], [Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 0, 0]), /old or locked/], [zip({ "word/document.xml": "<w/>" }), /isn't an Excel/],
      [enc("PK\u0003\u0004 cut short"), /damaged/], [Uint8Array.from([1, 0, 2, 0]), /isn't an Excel/], [new Uint8Array(21 * 1024 * 1024), /too big/],
    ] as const) expect(() => fileText(bytes)).toThrow(why);
    expect(fileText(Uint8Array.from([0x4d, 0x75, 0xf1, 0x6f, 0x7a]))).toBe("Muñoz");
    expect(fileText(Uint8Array.from([0xff, 0xfe, 0x41, 0, 0x2c, 0]))).toBe("A,");
  });
});

describe("a list the owner's agent sends", () => {
  const send = async (t: T, csv: string, over: { importId?: string; only?: number } = {}) => {
    const list = { county: "Midland", kind: "tax_delinquent" as const, source: "cad" as const, name: "houses.csv" };
    const importId = over.importId ?? createHash("sha256").update([list.county, list.kind, list.source, csv].join("\n")).digest("hex");
    const data = brotliCompressSync(Buffer.from(csv)).toString("base64");
    const half = Math.ceil(data.length / 2);
    const received: number[] = [];
    for (const [part, d] of [data.slice(0, half), data.slice(half)].entries())
      if (over.only === undefined || over.only === part) received.push((await t.mutation(internal.recordFiles.agentPart, { importId, part, of: 2, ...list, data: d })).received);
    return { importId, received };
  };
  const status = (t: T, importId: string) => t.query(internal.recordFiles.agentStatus, { importId });
  const owner = async (t: T) => {
    const co = await staff(t);
    await t.run((ctx) => ctx.db.patch(co.userId, { role: "super_admin" }));
    return co;
  };
  // Runs what's due now, not the clear-out a day on.
  const soon = async (t: T) => {
    for (let i = 0; i < 20; i++) {
      vi.advanceTimersByTime(10);
      await t.finishInProgressScheduledFunctions();
    }
  };

  test("is put together, checked, and saved only on the counts that were looked at, once", async () => {
    const t = setup();
    const { as } = await owner(t);
    await homes(t);
    const { importId, received } = await send(t, ROLL);
    expect(received).toEqual([1, 2]);
    expect(await status(t, importId)).toEqual({ state: "waiting" });
    await soon(t);
    const ready = await status(t, importId);
    expect(ready).toMatchObject({ state: "ready", check: { rows: expect.any(Number), matched: 2 } });
    expect(await t.run(async (ctx) => [(await ctx.db.query("sellerRecords").collect()).length, (await ctx.db.query("recordParts").collect()).length])).toEqual([0, 0]);
    // Staff see it in Ops like any other.
    expect((await as.query(api.recordFiles.list, {}))[0]).toMatchObject({ name: "houses.csv", source: "cad", status: "ready" });
    const { rows, matched } = ready.check!;
    await expect(t.mutation(internal.recordFiles.agentSave, { importId, rows, matched: matched + 1 })).rejects.toThrow(/what the check found/);
    await t.mutation(internal.recordFiles.agentSave, { importId, rows, matched });
    await t.mutation(internal.recordFiles.agentSave, { importId, rows, matched });
    await soon(t);
    expect(await status(t, importId)).toMatchObject({ state: "saved", saved: { matched: 2 } });
    // Sent and saved again: the same file, and nothing new.
    expect((await send(t, ROLL)).received).toEqual([2, 2]);
    await t.mutation(internal.recordFiles.agentSave, { importId, rows, matched });
    await settle(t);
    expect(await t.run(async (ctx) => [(await ctx.db.query("sellerRecords").collect()).length, (await ctx.db.query("recordFiles").collect()).length, (await ctx.db.query("sellerUploads").collect()).length])).toEqual([2, 1, 1]);
  });

  test("one that isn't what was sent, or never all comes, leaves nothing behind", async () => {
    const t = setup();
    await owner(t);
    await homes(t);
    const wrong = await send(t, ROLL, { importId: "a".repeat(64) });
    await soon(t);
    expect(await status(t, wrong.importId)).toEqual({ state: "missing" });
    const half = await send(t, ROLL, { only: 0 });
    expect(await status(t, half.importId)).toEqual({ state: "missing" });
    await settle(t);
    expect(await t.run(async (ctx) => [(await ctx.db.query("recordParts").collect()).length, (await ctx.db.query("recordFiles").collect()).length])).toEqual([0, 0]);
  });

  test("needs the one platform owner", async () => {
    const t = setup();
    await staff(t);
    await expect(send(t, ROLL)).rejects.toThrow(/platform owner/);
  });
});
