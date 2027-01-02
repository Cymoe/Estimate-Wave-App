"use node";
// The attorney list is a dated snapshot. It has a different layout from the certified roll.
// Only fields needed to check an account against the roll go into the records inbox.
import { Readable } from "node:stream";
import { createInflateRaw, inflateRawSync } from "node:zlib";
import { parseCsv } from "./ads";
import { DISTRICT_ROLL } from "./districtRoll";
import { fileText, MAX_FILE_BYTES, Unreadable } from "./sheet";
import { moneyCents, recordDate, type RecordFile, type RecordLine } from "./signals";
import type { Owing } from "./mcadWeb";
import { zipEntries } from "./zip";

/** Never fall back to last year's list when this year's link is broken or ambiguous. */
export function attorneyLink(html: string): { url: string; year: number } {
  let year = 0;
  const latest: string[] = [];
  for (const [, attrs, content] of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const label = content.replace(/<[^>]+>|&nbsp;|&#160;/gi, " ").replace(/\s+/g, " ").trim();
    const found = label.match(/^(20\d\d) (?:and|&(?:amp;)?) prior years? delinquent attorney file(?:\.zip)?(?: \(opens in a new tab\))?$/i);
    if (!found || Number(found[1]) < year) continue;
    if (Number(found[1]) > year) latest.length = 0;
    year = Number(found[1]);
    latest.push(attrs.match(/\shref\s*=\s*["']([^"']+)["']/i)?.[1] ?? "");
  }
  if (!year) throw new Unreadable("No cumulative delinquent attorney file found on MCAD Open Records.");
  const links = new Set<string>();
  for (const href of latest) {
    let url: URL;
    try {
      url = new URL(href.replace(/&amp;/g, "&"), DISTRICT_ROLL.page);
    } catch {
      throw new Unreadable("MCAD posted an invalid link to its delinquent attorney file.");
    }
    if (url.protocol !== "https:" || url.host !== "midcad.org" || url.username || url.password || !/^\/wp-content\/uploads\/.+\.zip$/i.test(url.pathname))
      throw new Unreadable("The delinquent attorney file must be a ZIP on MCAD's own site.");
    url.hash = "";
    links.add(url.href);
  }
  if (links.size !== 1) throw new Unreadable("MCAD lists more than one delinquent attorney file for the latest year.");
  return { year, url: [...links][0] };
}

function tableEntry(bytes: Uint8Array) {
  if (bytes.length > MAX_FILE_BYTES) throw new Unreadable("The MCAD ZIP is too large.");
  const tables = zipEntries(bytes).filter(({ name }) =>
    /\.(csv|tsv|txt|dat|xlsx)$/i.test(name) && !/(^|\/)(__MACOSX\/|\._)|(?:^|[ _./-])(readme|layout|matrix|dictionary)(?:[ _.-]|$)/i.test(name));
  if (tables.length !== 1) throw new Unreadable("Expected one data table in the MCAD ZIP. Check the file layout.");
  return tables[0];
}

/** When the list inside the ZIP was written. */
export const attorneyDate = (bytes: Uint8Array) => tableEntry(bytes).date;

function tableOf(bytes: Uint8Array) {
  const { method, size, data, date } = tableEntry(bytes);
  if (size > MAX_FILE_BYTES || (method !== 0 && method !== 8)) throw new Unreadable("The MCAD table is too large or uses unsupported compression.");
  let raw: Uint8Array;
  try {
    raw = method === 0 ? data : inflateRawSync(data, { maxOutputLength: MAX_FILE_BYTES });
  } catch {
    throw new Unreadable("The MCAD ZIP could not be unpacked.");
  }
  if (raw.length !== size) throw new Unreadable("The MCAD download is incomplete.");
  if (raw[0] === 0x50 && raw[1] === 0x4b) {
    const sheets = zipEntries(raw).filter(({ name }) => /^xl\/worksheets\/[^/]+\.xml$/i.test(name));
    if (sheets.length !== 1) throw new Unreadable("Expected one worksheet in the MCAD workbook.");
  }
  return { text: fileText(raw), date };
}

const normal = (s: string) => s.toLowerCase().replace(/^(?:collector|delq|delinquent|attorney|atty)_/i, "").replace(/[^a-z0-9]/g, "");
const accountHeader = /^(?:id|(?:account|acct|property|prop|parcel|cad)(?:id|number|no|num|nbr)?)$/;
function columns(header: string[]) {
  const names = header.map(normal);
  const pick = (...candidates: RegExp[]) => {
    for (const re of candidates) {
      const at = names.findIndex((n) => re.test(n));
      if (at < 0) continue;
      if (names.some((n, i) => i !== at && re.test(n))) throw new Unreadable("The MCAD file has ambiguous column names.");
      return at;
    }
    return -1;
  };
  // The district's 57-column attorney export lists base tax and payments separately.
  // Require its documented fields together. A lone Tax column is never a balance.
  const standard = names.length === 57 && new Set(names).size === 57 &&
    "yr id code geoid ownerid ownername stmtnum payplan tax paid isnsf iswarrant isinstall isquarter issplit isbankrupt isdefer issuit situsstreet situsnum situsdir latefee latepaid ispersonal isinterestonly"
      .split(" ").every(n => names.includes(n));
  const cols = {
    standard,
    bankrupt: names.indexOf("isbankrupt"), paid: names.indexOf("paid"), plan: names.indexOf("payplan"), ownerId: names.indexOf("ownerid"),
    holds: "isnsf iswarrant isinstall isquarter issplit isbankrupt isdefer issuit ispersonal isinterestonly".split(" ").map(n => names.indexOf(n)),
    account: pick(accountHeader),
    owner: pick(/^(?:owner(?:name)?1?|taxpayer(?:name)?)$/, /^name$/),
    // Generic "Address" may refer to the tax bill's mailing address.
    site: pick(/^(?:propertyaddress|situs(?:address)?|siteaddress|physicaladdress|propertylocation)$/),
    number: pick(/^(?:strnum|streetnumber|situsnum)$/), direction: pick(/^(?:strdir|streetdirection|situsdir)$/), street: pick(/^(?:street(?:name)?|situsstreet)$/),
    year: pick(/^(?:tax|delinquent|delq)?(?:years?|yr)$/),
    unit: standard ? names.indexOf("code") : pick(/^(?:entity|jurisdiction|taxingunit|unit)(?:id|code)$/, /^(?:entity|jurisdiction|taxingunit|unit)(?:name)?$/),
    amount: standard ? names.indexOf("tax") : pick(/^total(?:amount|amt|tax|balance)?(?:due|owed|delinquent)$/, /^(?:amount|amt|balance)(?:due|owed)$/, /^(?:taxdue|(?:total)?balance|owed|due)$/),
    snapshot: pick(/^(?:asof(?:date)?|snapshotdate|filedate|reportdate|extractdate)$/),
    confidential: pick(/^(?:confidential(?:ity)?|confid|conf)(?:flag|status)?$/),
  };
  const missing = [
    cols.account < 0 && "account", cols.owner < 0 && cols.site < 0 && (cols.number < 0 || cols.street < 0) && "owner or property address",
    cols.year < 0 && "tax year", cols.amount < 0 && "total due",
  ].filter(Boolean);
  if (missing.length) throw new Unreadable(`Unrecognized MCAD layout. Check columns for ${missing.join(", ")}.`);
  return cols;
}

function dateOf(value: string) {
  const date = recordDate(value);
  if (!date || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date)
    throw new Unreadable("The MCAD file has an invalid date.");
  return date;
}

function yearsOf(text: string, latest: number) {
  const years = new Set<number>();
  for (const part of text.split(/[,;]/)) {
    const m = part.trim().match(/^(\d{4})(?:\s*(?:-|to|thru|through)\s*(\d{4}))?$/i);
    const first = Number(m?.[1]), last = Number(m?.[2] ?? first);
    if (!m || first < 1900 || last > latest || last < first) throw new Unreadable("The tax years do not match the MCAD posting.");
    for (let year = first; year <= last; year++) years.add(year);
  }
  return [...years].sort();
}

type Account = { ownerId?: string; row: RecordLine; charges: Map<string, number>; years: Set<number>; aggregate: boolean };

type AttorneyResult = { file: RecordFile; owing: Owing; /** Accounts in bankruptcy, which the web file doesn't mark. */ bankrupt: string[]; principal?: { held: number; outside: number }; fileDate?: string; snapshotDate?: string };
const MAX_LINE = 16_384;
const MAX_TABLE = 192 * 1024 * 1024;

/** Require positive, explicit dollar amounts. A repeated unit and year counts once. */
function attorneyReader(year: number, date: string | undefined, maxRows: number) {
  const fileDate = date ? dateOf(date) : undefined;
  const file: RecordFile = { rows: [], read: 0, empty: 0, paid: 0, foreclosures: 0 };
  const accounts = new Map<string, Account>();
  const excluded = new Set<string>();
  // Every account's unpaid bills, held back or not: whoever isn't here has paid. `unsure` owe an amount that isn't clear.
  const debts = new Map<string, Map<string, number>>();
  const unsure = new Set<string>();
  const later = new Set<string>();
  const bankrupt = new Set<string>();
  let snapshotDate: string | undefined;
  let header: string[] | undefined;
  let at: ReturnType<typeof columns> | undefined;
  let sep = "";
  let line = 0, outside = 0;
  function add(raw: string) {
    if (!raw.trim()) return;
    if (++line > maxRows + 10 || raw.length > MAX_LINE) throw new Unreadable("The MCAD table exceeds the row or line length limit.");
    if (!header) sep = raw.includes("|") ? "|" : raw.includes("\t") ? "\t" : ",";
    if (sep === "," && (raw.match(/"/g)?.length ?? 0) % 2) throw new Unreadable("The MCAD file has a broken CSV row.");
    const cells = (sep === "," ? parseCsv(raw)[0] ?? [] : raw.split(sep).map((v) => v.replace(/^"(.*)"$/, "$1"))).map((v) => v.trim());
    if (!at || !header) {
      if (line < 10 && !cells.some((v) => accountHeader.test(normal(v)))) return;
      header = cells;
      at = columns(cells);
      return;
    }
    if (cells.length !== header.length) throw new Unreadable("The MCAD columns changed part way through the file.");
    if (cells[at.account] === header[at.account] && cells.every((c, i) => c === header![i])) return;
    if (++file.read > maxRows) throw new Unreadable("The MCAD table exceeds the row limit.");
    const get = (i: number) => (cells[i] ?? "").replace(/\s+/g, " ").trim();
    const id = get(at.account).toUpperCase();
    if (/^[A-QS-Z]\d{9}$/.test(id)) return;
    if (!/^R\d{9}$/.test(id)) throw new Unreadable("An MCAD account number is missing or malformed.");
    // Count later years even if this account was already held back.
    if (at.standard && /^\d{4}$/.test(get(at.year)) && Number(get(at.year)) > year) { outside++; later.add(id); return; }
    if (at.standard) {
      if (!/^(?:false|0|no|n)?$/i.test(get(at.bankrupt))) bankrupt.add(id);
      const [tax, paid] = [moneyCents(get(at.amount)), moneyCents(get(at.paid))];
      if (tax === undefined || paid === undefined || paid < 0 || paid > tax) unsure.add(id);
      else if (tax > paid) debts.set(id, (debts.get(id) ?? new Map<string, number>()).set(`${get(at.year)}|${get(at.unit).toUpperCase()}`, tax - paid));
    }
    const owner = get(at.owner);
    const address = get(at.site) || (get(at.number) && get(at.street) ? [get(at.number), get(at.direction), get(at.street)].filter(Boolean).join(" ") : "");
    if (!/^(?:N|NO|FALSE|0)?$/i.test(get(at.confidential)) || /\b(?:confidential|withheld|redacted)\b/i.test(owner + " " + address)) excluded.add(id);
    if (excluded.has(id)) return;
    if (at.standard) {
      // Keep plans, contested bills and uncertain identities out of the first review.
      if (get(at.plan) || at.holds.some(i => !/^(?:false|0|no|n)$/i.test(get(i))) || !owner || !get(at.ownerId)) {
        excluded.add(id);
        return;
      }
    }
    if (!owner && !address) {
      file.empty++;
      excluded.add(id);
      return;
    }
    if (at.snapshot >= 0) {
      const stamp = dateOf(get(at.snapshot));
      if (snapshotDate && snapshotDate !== stamp) throw new Unreadable("The MCAD file mixes different snapshot dates.");
      snapshotDate = stamp;
    }
    const value = get(at.amount);
    let amount = moneyCents(value);
    if (amount === undefined || !Number.isSafeInteger(amount) || !/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2}0*)?$/.test(value))
      throw new Unreadable("An MCAD balance is missing or unclear.");
    if (at.standard) {
      const paid = get(at.paid);
      const cents = moneyCents(paid);
      if (!/^-?\d+(?:\.\d{1,2})?$/.test(paid) || cents === undefined || !Number.isSafeInteger(cents))
        throw new Unreadable("An MCAD payment is missing or unclear.");
      if (paid.startsWith("-") || cents > amount) { excluded.add(id); return; }
      amount -= cents;
    }
    const years = yearsOf(get(at.year), year);
    const unit = get(at.unit).toUpperCase();
    if (at.unit >= 0 && (!unit || /^(?:SUB)?TOTALS?$/.test(unit))) throw new Unreadable("An MCAD charge has no specific taxing unit.");
    let a = accounts.get(id);
    if (!a) {
      a = { ownerId: get(at.ownerId), row: { line, caseNumber: id, ...(owner && { owner }), ...(address && { address }), owedCents: 0 }, charges: new Map(), years: new Set(), aggregate: years.length > 1 };
      accounts.set(id, a);
    }
    if ((a.row.owner ?? "") !== owner || (a.row.address ?? "") !== address || (at.standard && a.ownerId !== get(at.ownerId))) {
      if (!at.standard) throw new Unreadable("Different properties or owners share an MCAD account number.");
      excluded.add(id);
      return;
    }
    const key = `${unit}|${years.join(",")}`;
    if (a.charges.get(key) === amount) return;
    // A total covering several years may already include other rows on the account.
    if (a.charges.has(key) || (a.charges.size && (a.aggregate || years.length > 1)))
      throw new Unreadable("An MCAD account has overlapping balances. Check the file before saving.");
    a.charges.set(key, amount);
    if (amount > 0) {
      a.row.owedCents! += amount;
      if (!Number.isSafeInteger(a.row.owedCents)) throw new Unreadable("An MCAD account total is too large.");
      for (const y of years) a.years.add(y);
    }
  }
  function finish(): AttorneyResult {
    if (!header) throw new Unreadable("The MCAD file has no recognizable account header.");
    const stamp = snapshotDate ?? fileDate;
    for (const [id, { row, years }] of accounts) {
      if (excluded.has(id)) continue;
      if (!row.owedCents) { file.paid++; continue; }
      file.rows.push({ ...row, yearsOwed: years.size, detail: `MCAD tax years ${[...years].sort().join(", ")}${at?.standard ? " · Estimated base tax after payments, excluding fees and interest" : ""}`, ...(stamp && { date: stamp }) });
    }
    if (!file.rows.length) throw new Unreadable("No eligible real property accounts with balances found in the MCAD file.");
    const owing: Owing = {};
    if (at?.standard) for (const [id, bills] of debts) owing[id] = [[...bills.values()].reduce((a, b) => a + b, 0), new Set([...bills.keys()].map((k) => k.slice(0, 4))).size];
    else {
      for (const r of file.rows) owing[r.caseNumber!] = [r.owedCents!, r.yearsOwed!];
      for (const id of excluded) unsure.add(id);
    }
    for (const id of unsure) owing[id] = [0, 0];
    for (const id of later) owing[id] ??= [0, 0];
    return { file, owing, bankrupt: [...bankrupt], fileDate, snapshotDate, ...(at?.standard ? { principal: { held: excluded.size, outside } } : {}) };
  }
  return { add, finish };
}

export function readAttorneyZip(bytes: Uint8Array, year: number): AttorneyResult {
  const { text, date } = tableOf(bytes);
  const reader = attorneyReader(year, date, 150_000);
  for (const [raw] of text.matchAll(/[^\r\n]+/g)) reader.add(raw);
  return reader.finish();
}

/**
 * MCAD's March posting expands to 95 MB. Keep only the current line and real
 * accounts, even if a damaged member has no line breaks or lies about its size.
 * Small files still use the county reader for Excel, UTF-16 and uncompressed ZIPs.
 */
export async function readAttorneyArchive(bytes: Uint8Array, year: number): Promise<AttorneyResult> {
  const { size, name, method, data, date } = tableEntry(bytes);
  if (size <= MAX_FILE_BYTES) return readAttorneyZip(bytes, year);
  if (size > MAX_TABLE || method !== 8 || !/\.(csv|tsv|txt|dat)$/i.test(name))
    throw new Unreadable("The MCAD table is too large or uses unsupported compression.");

  const reader = attorneyReader(year, date, 700_000);
  // Split on bytes so a character divided between two chunks is decoded once.
  const utf8 = new TextDecoder("utf-8", { fatal: true });
  const latin = new TextDecoder("windows-1252");
  const line = new Uint8Array(MAX_LINE + 1);
  let used = 0;
  let total = 0;
  function emit() {
    const raw = line.subarray(0, used - Number(line[used - 1] === 13));
    if (raw.includes(0)) throw new Unreadable("The MCAD table is not plain text.");
    let text: string;
    try { text = utf8.decode(raw); } catch { text = latin.decode(raw); }
    reader.add(text);
    used = 0;
  }
  const stream = Readable.from([data]).pipe(createInflateRaw());
  try {
    for await (const chunk of stream) {
      const piece = chunk as Uint8Array;
      total += piece.length;
      if (total > size) throw new Unreadable("The MCAD table exceeds its stated size.");
      for (let from = 0; from < piece.length;) {
        const end = piece.indexOf(10, from);
        const part = piece.subarray(from, end < 0 ? piece.length : end);
        if (used + part.length > line.length) throw new Unreadable("The MCAD table exceeds the line length limit.");
        line.set(part, used);
        used += part.length;
        if (end < 0) break;
        emit();
        from = end + 1;
      }
    }
    if (used) emit();
    if (total !== size) throw new Unreadable("The MCAD download is incomplete.");
    return reader.finish();
  } catch (error) {
    if (error instanceof Unreadable) throw error;
    throw new Unreadable("The MCAD ZIP could not be unpacked.");
  }
}

/** For a rejected archive, report the structure privately. Never return filenames, arbitrary headings or cell values. */
export function attorneyLayout(bytes: Uint8Array): string {
  const entries = zipEntries(bytes);
  const types = entries.slice(0, 8).map(e => {
    const type = e.name.match(/\.(xlsx?|dat|tsv|csv|txt|pdf|dbf|zip|docx?|rtf|xml)$/i)?.[1] ?? "other";
    return type.toLowerCase() + " " + e.size;
  });
  const files = entries.length + " entries (bytes) " + types.join(", ");
  try {
    const { text, date } = tableOf(bytes);
    const lines = text.slice(0, 65536).split(/\r?\n/).filter(Boolean).slice(0, 10);
    const first = lines[0] ?? "";
    const widths = lines.slice(0, 3).map(l => l.length).join("/");
    const sep = first.includes("|") ? "|" : first.includes("\t") ? "tab" : first.includes(",") ? "comma" : "none";
    const shape = files + ", " + (date ?? "undated") + ", widths " + widths + ", delimiter " + sep;
    const header = lines.map(l => l.split(/[|,\t]/).map(normal)).find(cells => cells.some(c => accountHeader.test(c)) && cells.some(c => /^(?:taxyear|yr|year|owner|ownername|entity|taxyr|taxdue|balance|street|name)$/.test(c)));
    if (!header) return shape;
    const tokens = /^(?:account|acct|cad|prop|property|id|no|num|nbr|number|entity|name|tax|year|yr|unit|code|owner|street|str|dir|city|address|addr|situs|site|zip|state|total|due|delq|delinquent|amt|amount|owed|unpaid|base|levy|bal|balance|fees?|atty|attorney|pen|penalty|int|interest|cost|pandi|date|paid|pay|payment|last|asof|conf|confidential|flag|status|value|market|appr|type|parcel|[1234]){1,5}$/;
    return (shape + ", " + header.length + " columns " + header.map(c => c.length < 40 && tokens.test(c) ? c : "?").join("|")).slice(0, 1050);
  } catch {
    return files;
  }
}
