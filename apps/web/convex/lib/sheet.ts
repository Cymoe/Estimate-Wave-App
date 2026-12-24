"use node";
// A county's file as text. These come by email from outside, so it's read here by a small reader that only looks at
// cell values: no formulas, links, macros or outside files, and nothing bigger than a real list. An .xlsx is a zip of
// XML; its biggest sheet comes out as CSV, dates as 2026-12-24 and account numbers with their zeros.
import { inflateRawSync } from "node:zlib";

/** The biggest file taken, and the most one part of it may open up to. */
export const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_PART_BYTES = 150 * 1024 * 1024;
const MAX_ROWS = 100_000;
const MAX_COLUMNS = 200;

/** Why a file can't be read, in words for the page. */
export class Unreadable extends Error {}

type Part = { method: number; size: number; at: number };

function partsOf(buf: Buffer): Map<string, Part> {
  let end = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--)
    if (buf.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  if (end < 0) throw new Unreadable("This Excel file is damaged.");
  const parts = new Map<string, Part>();
  let at = buf.readUInt32LE(end + 16);
  for (let n = buf.readUInt16LE(end + 10); n > 0 && at + 46 <= buf.length && buf.readUInt32LE(at) === 0x02014b50; n--) {
    const name = buf.readUInt16LE(at + 28);
    if (buf.readUInt16LE(at + 8) & 1) throw new Unreadable("This Excel file is locked with a password.");
    parts.set(buf.toString("utf8", at + 46, at + 46 + name).replace(/^\//, ""), { method: buf.readUInt16LE(at + 10), size: buf.readUInt32LE(at + 20), at: buf.readUInt32LE(at + 42) });
    at += 46 + name + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
  }
  return parts;
}

function partText(buf: Buffer, part: Part | undefined): string | undefined {
  if (!part || part.at + 30 > buf.length) return undefined;
  const start = part.at + 30 + buf.readUInt16LE(part.at + 26) + buf.readUInt16LE(part.at + 28);
  const raw = buf.subarray(start, start + part.size);
  if (part.method === 0) return raw.toString("utf8");
  if (part.method !== 8) throw new Unreadable("This Excel file is packed in a way the app can't open.");
  try {
    return inflateRawSync(raw, { maxOutputLength: MAX_PART_BYTES }).toString("utf8");
  } catch {
    throw new Unreadable("This Excel file is damaged or too big.");
  }
}

const unescape = (s: string) =>
  s
    .replace(/&#(x[0-9a-f]+|\d+);/gi, (_, n: string) => {
      const code = n[0].toLowerCase() === "x" ? parseInt(n.slice(1), 16) : Number(n);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
const attr = (tag: string, name: string) => {
  const m = tag.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`));
  return m ? unescape(m[1] ?? m[2]) : undefined;
};
/** The words in a shared or inline string, without the phonetic ones beside them. */
const wordsIn = (xml: string) =>
  [...xml.replace(/<(?:\w+:)?rPh\b[\s\S]*?<\/(?:\w+:)?rPh>/g, "").matchAll(/<(?:\w+:)?t\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?t>)/g)].map((m) => unescape(m[1] ?? "")).join("");

/** How a cell's number is shown: as a date, with leading zeros, or as it is. */
type Shown = "date" | number | undefined;
function shownAs(styles: string | undefined): Shown[] {
  if (!styles) return [];
  const custom = new Map([...styles.matchAll(/<(?:\w+:)?numFmt\b([^>]*)>/g)].map(([, t]) => [attr(t, "numFmtId"), attr(t, "formatCode") ?? ""]));
  const xfs = styles.match(/<(?:\w+:)?cellXfs\b[^>]*>([\s\S]*?)<\/(?:\w+:)?cellXfs>/)?.[1] ?? "";
  return [...xfs.matchAll(/<(?:\w+:)?xf\b([^>]*)>/g)].map(([, t]) => {
    const id = attr(t, "numFmtId") ?? "0";
    const code = custom.get(id);
    if (code === undefined) return (Number(id) >= 14 && Number(id) <= 17) || id === "22" ? "date" : undefined;
    const bare = code.replace(/"[^"]*"|\\.|\[[^\]]*\]/g, "").split(";")[0];
    if (/^0{2,}$/.test(bare)) return bare.length;
    return /[yd]/i.test(bare) ? "date" : undefined;
  });
}

const DAY_MS = 86_400_000;
const serialDate = (n: number, from1904: boolean) => new Date(Date.UTC(1899, 11, 30) + (Math.floor(n) + (from1904 ? 1462 : 0)) * DAY_MS).toISOString().slice(0, 10);
const columnOf = (ref: string) => [...(ref.match(/^[A-Z]+/)?.[0] ?? "")].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
const csv = (s: string) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

function xlsxText(buf: Buffer): string {
  const parts = partsOf(buf);
  const book = partText(buf, parts.get("xl/workbook.xml"));
  if (!book) throw new Unreadable("This isn't an Excel or CSV file.");
  const from1904 = /<(?:\w+:)?workbookPr\b[^>]*\bdate1904\s*=\s*["'](1|true)["']/.test(book);
  const strings = [...(partText(buf, parts.get("xl/sharedStrings.xml")) ?? "").matchAll(/<(?:\w+:)?si\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?si>)/g)].map((m) => wordsIn(m[1] ?? ""));
  const shown = shownAs(partText(buf, parts.get("xl/styles.xml")));
  let best = "";
  for (const [name, part] of parts) {
    if (!/^xl\/worksheets\/[^/]+\.xml$/.test(name)) continue;
    const lines: string[] = [];
    for (const [, row] of (partText(buf, part) ?? "").matchAll(/<(?:\w+:)?row\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?row>)/g)) {
      if (!row) continue;
      if (lines.length >= MAX_ROWS) throw new Unreadable(`This list has more than ${MAX_ROWS.toLocaleString("en-US")} rows. Ask for it in parts.`);
      const cells: string[] = [];
      let next = 0;
      for (const [, tag, inside] of row.matchAll(/<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g)) {
        const ref = attr(tag, "r");
        const i = ref ? columnOf(ref) : next;
        next = i + 1;
        if (i < 0 || i >= MAX_COLUMNS || inside === undefined) continue;
        const type = attr(tag, "t") ?? "n";
        const value = unescape(inside.match(/<(?:\w+:)?v\b[^>]*>([\s\S]*?)<\/(?:\w+:)?v>/)?.[1] ?? "");
        const as = shown[Number(attr(tag, "s") ?? 0)];
        const n = Number(value);
        cells[i] =
          type === "s" ? (strings[Number(value)] ?? "")
          : type === "inlineStr" ? wordsIn(inside)
          : type === "e" ? ""
          : type === "n" && value && as === "date" && n > 0 && n < 2_958_466 ? serialDate(n, from1904)
          : type === "n" && value && typeof as === "number" && Number.isInteger(n) && n >= 0 ? value.padStart(as, "0")
          // 0.1 + 0.2 is kept by Excel as 0.30000000000000004, and a long account number as 1.23E+10.
          : type === "n" && value && Number.isFinite(n) && (/e/i.test(value) || value.length > 15) ? String(Number(n.toPrecision(15)))
          : value;
      }
      if (cells.some((c) => c?.trim())) lines.push(Array.from(cells, (c) => csv(c ?? "")).join(","));
    }
    const text = lines.join("\n");
    if (text.length > best.length) best = text;
  }
  if (!best) throw new Unreadable("There is nothing in this Excel file.");
  return best;
}

/** What a file says, as rows of text; or why it can't be read. Goes by what's in it, not by its name. */
export function fileText(bytes: Uint8Array): string {
  if (!bytes.length) throw new Unreadable("This file is empty.");
  if (bytes.length > MAX_FILE_BYTES) throw new Unreadable("This file is too big.");
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const starts = (hex: string) => buf.subarray(0, hex.length / 2).toString("hex") === hex;
  if (starts("25504446")) throw new Unreadable("This is a PDF, which the app can't read.");
  if (starts("d0cf11e0")) throw new Unreadable("This is an old or locked Excel file.");
  if (starts("504b0304")) return xlsxText(buf);
  if (starts("fffe")) return new TextDecoder("utf-16le").decode(bytes);
  if (starts("feff")) return new TextDecoder("utf-16be").decode(bytes);
  if (buf.subarray(0, 4096).includes(0)) throw new Unreadable("This isn't an Excel or CSV file.");
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}
