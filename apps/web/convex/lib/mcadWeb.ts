"use node";
// What is owed on every Midland account, from the appraisal district's web file (the tables behind its website): the
// balances, then the owner and address of the accounts that owe. The district collects for every taxing office in
// Midland, the county included. Its tables run to hundreds of megabytes, so each is read a line at a time.
import { Readable } from "node:stream";
import { createInflateRaw } from "node:zlib";
import { DISTRICT_ROLL, own, rollLinks } from "./districtRoll";
import { Unreadable } from "./sheet";
import { moneyCents, recordDate, type RecordLine } from "./signals";
import { linesEach, zipEntry, type ZipEntry } from "./zip";

export const WEB_TAX = "export_webtax.txt";
export const WEB_PROPERTY = "export_webprop.txt";
/** Fewer real accounts than this isn't the whole file, and nobody is called paid on its word. Midland has about 78,000. Tests lower it. */
export const WEB_LIMITS = { accounts: 50_000 };

/** Cents owed and over how many years, for every account that owes, held back or not. Zero cents: it owes, but how much isn't clear. */
export type Owing = Record<string, [cents: number, years: number]>;
export type WebBalances = {
  fileDate: string;
  /** The newest tax year with a bill past due. */
  year: number;
  /** Tax lines read. */
  read: number;
  /** Accounts that owe but have a payment plan, a lawsuit, postponed taxes, a bankruptcy or a withheld owner. */
  held: number;
  rows: RecordLine[];
  owing: Owing;
};

/** The newest web file's link, only when it is a ZIP on the district's own site. */
export function webLink(html: string): string {
  const { web } = rollLinks(html);
  if (!web) throw new Unreadable("No Web File found on MCAD Open Records.");
  let url: URL;
  try {
    url = new URL(web.replace(/&amp;/g, "&"), DISTRICT_ROLL.page);
  } catch {
    throw new Unreadable("MCAD posted an invalid link to its Web File.");
  }
  if (url.protocol !== "https:" || url.host !== "midcad.org" || url.username || url.password || !/^\/wp-content\/uploads\/.+\.zip$/i.test(url.pathname))
    throw new Unreadable("The Web File must be a ZIP on MCAD's own site.");
  url.hash = "";
  return url.href;
}

/** When the balances in a web file were written. */
export function webDate(zip: Uint8Array): string {
  const date = zipEntry(zip, WEB_TAX)?.date;
  if (!date || !Number.isFinite(Date.parse(date))) throw new Unreadable("The MCAD Web File has no dated tax table.");
  return date;
}

/** An entry's bytes as they unpack. One that comes out another size than the zip says was cut off. */
async function* whole(entry: ZipEntry): AsyncGenerator<Uint8Array> {
  if (entry.method !== 0 && entry.method !== 8) throw new Unreadable("The MCAD Web File uses unsupported compression.");
  let size = 0;
  const pieces = entry.method === 0 ? [entry.data] : Readable.from([Buffer.from(entry.data.buffer, entry.data.byteOffset, entry.data.byteLength)]).pipe(createInflateRaw());
  for await (const piece of pieces) {
    size += (piece as Uint8Array).length;
    if (size > entry.size) break;
    yield piece as Uint8Array;
  }
  if (size !== entry.size) throw new Unreadable("The MCAD download is incomplete.");
}

/** Reads a table's lines by column name, skipping the ones `want` doesn't ask for before they are split. */
async function readTable(entry: ZipEntry, columns: string[], want: (id: string) => boolean, each: (get: (column: string) => string) => void) {
  let at: Map<string, number> | undefined;
  let width = 0;
  await linesEach(whole(entry), (line) => {
    if (!at) {
      const header = line.split(",").map((c) => c.replace(/"/g, "").trim().toLowerCase());
      at = new Map(columns.map((c) => [c, header.indexOf(c)]));
      if (header[0] !== columns[0] || [...at.values()].some((i) => i < 0) || new Set(header).size !== header.length) throw new Unreadable("Unrecognized MCAD Web File layout.");
      width = header.length;
      return;
    }
    if (!line) return;
    const id = line.slice(0, line.indexOf(","));
    if (!want(id)) return;
    // The district puts no quotes around text, and takes commas out of it: a quote is part of the words.
    const cells = line.split(",");
    if (cells.length !== width) throw new Unreadable("The MCAD columns changed part way through the file.");
    each((c) => cells[at!.get(c)!].replace(/\s+/g, " ").trim());
  });
  if (!at) throw new Unreadable("A table in the MCAD Web File is empty.");
}
const no = (flag: string) => /^(?:false|0|no?|)$/i.test(flag);

/**
 * Reads what every real account owes. Only bills already past due count: fall files list the new year's too.
 * `bankrupt` are accounts the attorney file says are in bankruptcy: they still owe, but aren't added to a list.
 */
export async function readWebFile(zip: Uint8Array, bankrupt: ReadonlySet<string> = new Set()): Promise<WebBalances> {
  const fileDate = webDate(zip);
  const [tax, property] = [zipEntry(zip, WEB_TAX), zipEntry(zip, WEB_PROPERTY)];
  if (!tax || !property) throw new Unreadable("The MCAD Web File has no property table.");
  const seen = new Set<string>();
  const debts = new Map<string, { bills: Map<string, number>; years: Set<number> }>();
  const hold = new Set<string>();
  let read = 0;
  await readTable(
    tax,
    ["webtax_id", "webtax_yr", "webtax_code", "webtax_due", "webtax_plan", "webtax_isdefer", "webtax_issuit", "webtax_pidt", "webtax_isper"],
    (id) => id.startsWith("R"),
    (get) => {
      const id = get("webtax_id");
      if (!/^R\d{9}$/.test(id)) throw new Unreadable("An MCAD account number is malformed.");
      read++;
      if (!seen.has(id)) seen.add(own(id));
      const due = moneyCents(get("webtax_due"));
      if (due === undefined || !/^-?\d*(?:\.\d+)?$/.test(get("webtax_due"))) throw new Unreadable("An MCAD balance is missing or unclear.");
      if (due <= 0) return;
      const year = Number(get("webtax_yr"));
      if (!Number.isInteger(year) || year < 1900 || year > 2100) throw new Unreadable("An MCAD bill has no tax year.");
      // The day penalties start. The district writes 1900 when it has none: the state's own day is February 1.
      const late = recordDate(get("webtax_pidt").split(" ")[0]);
      if ((late && late > `${year}-12-31` ? late : `${year + 1}-02-01`) > fileDate) return;
      const debt = debts.get(id) ?? { bills: new Map(), years: new Set() };
      if (!debts.has(id)) debts.set(own(id), debt);
      const bill = own(`${year}|${get("webtax_code")}`);
      if (debt.bills.has(bill) && debt.bills.get(bill) !== due) throw new Unreadable("An MCAD account has two balances for one bill.");
      debt.bills.set(bill, due);
      debt.years.add(year);
      if (get("webtax_plan") || !no(get("webtax_isdefer")) || !no(get("webtax_issuit")) || !no(get("webtax_isper"))) hold.add(own(id));
    },
  );
  if (seen.size < WEB_LIMITS.accounts) throw new Unreadable("The MCAD Web File isn't the whole county. The last list was kept.");
  if (!debts.size) throw new Unreadable("No past-due balances were found in the MCAD Web File.");

  const people = new Map<string, { owner: string; address: string }>();
  await readTable(property, ["webprop_id", "webprop_name", "webprop_situs", "webprop_confidential"], (id) => debts.has(id), (get) => {
    const id = get("webprop_id");
    const owner = get("webprop_name");
    if (!owner || !no(get("webprop_confidential")) || /\b(?:confidential|withheld|redacted)\b/i.test(owner)) return;
    if (people.has(id) && people.get(id)!.owner !== owner) hold.add(own(id));
    people.set(own(id), { owner: own(owner), address: own(get("webprop_situs")) });
  });

  const owing: Owing = {};
  const rows: RecordLine[] = [];
  let year = 0;
  let held = 0;
  for (const [id, { bills, years }] of debts) {
    const owedCents = [...bills.values()].reduce((a, b) => a + b, 0);
    owing[id] = [owedCents, years.size];
    const list = [...years].sort();
    year = Math.max(year, list[list.length - 1]);
    const who = people.get(id);
    if (!who || hold.has(id) || bankrupt.has(id)) {
      held++;
      continue;
    }
    rows.push({
      line: rows.length + 1, caseNumber: id, owner: who.owner, ...(who.address ? { address: who.address } : {}), owedCents, yearsOwed: years.size,
      detail: `MCAD tax years ${list.join(", ")} · Unpaid tax before penalties and interest`, date: fileDate,
    });
  }
  return { fileDate, year, read, held, rows, owing };
}
