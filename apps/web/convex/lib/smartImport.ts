import { normalizePhone } from "./intake";

export const SMART_CHUNK = 25;

// Keep misplaced credentials out of both manual lists and agent submissions.
export const containsImportKey = (value: string) => /wli_[a-zA-Z0-9_-]{43}/.test(value);
export type SmartRow = {
  company: string; trade: string; phone?: string; email?: string;
  person?: string; title?: string; research?: string; notes?: string;
  website?: string; city?: string; address?: string; state?: string; zip?: string; market?: string;
  tier?: string; rating?: number; reviews?: number; sources?: string[]; origin?: string;
  emailKind?: "direct" | "company";
};
export type SmartCheck = {
  action: "add" | "fill" | "skip" | "conflict" | "blocked";
  message: string; fields: string[]; version?: string;
};
export type MappedRow = { line: number; row: SmartRow; issues: string[] };

export const smartName = (name: string) => name.toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, " ").trim().replace(/ (?:inc|llc|l l c|incorporated|corp|ltd|co)$/, "");

// Imported links are references, never requests to fetch a page.
function publicLink(value: string) {
  if (!/^https?:\/\/[^/]/i.test(value) || /[\s\\]/u.test(value)) return false;
  try {
    const u = new URL(value);
    return !u.username && !u.password && u.hostname.includes(".") && !u.hostname.endsWith(".local") &&
      !/^[\d.]+$/.test(u.hostname);
  } catch { return false; }
}

const lengths = {
  company: 160, trade: 40, phone: 40, email: 254, person: 120, title: 120,
  website: 300, city: 80, address: 200, state: 50, zip: 16, market: 80, tier: 1,
  notes: 500, research: 4000, origin: 120,
} as const;

// Run on the client before preview and again on the server. Never silently
// discard an invalid supplied cell and then purchase a replacement for it.
export function prepareSmartRow(raw: SmartRow): { row: SmartRow; issues: string[] } {
  const issues: string[] = [];
  if (containsImportKey(JSON.stringify(raw))) issues.push("Remove the agent key before importing.");
  const row: SmartRow = { company: "", trade: "other" };
  for (const field of Object.keys(lengths) as (keyof typeof lengths)[]) {
    const text = raw[field]?.replace(/\s+/gu, " ").trim();
    if (!text) continue;
    if (text.length > lengths[field]) issues.push(`Shorten ${field} to ${lengths[field]} characters.`);
    if (/[\p{Cc}\p{Cf}]/u.test(text)) issues.push(`Remove hidden characters in ${field}.`);
    if (/^[=@]|^[+-](?:[=0-9@]|[a-z]+\s*\()/i.test(text) && field !== "phone") issues.push(`Use plain text in ${field}.`);
    row[field] = text;
  }
  if (!smartName(row.company)) issues.push("Choose a company name.");
  row.trade = row.trade.toLowerCase().replace(/_+/g, " ");
  if (row.phone) {
    const normalized = normalizePhone(row.phone);
    if (!normalized || !/^[+\d\s().-]+$/.test(row.phone)) issues.push("Check the US office phone.");
    else row.phone = normalized;
  }
  if (row.email) {
    row.email = row.email.toLowerCase();
    if (!/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(row.email) || /(^\.|\.\.|\.@|@\.|\.$)/.test(row.email))
      issues.push("Use one valid business email.");
  }
  if (raw.emailKind) {
    if (!row.email || (raw.emailKind === "direct" && !row.person)) issues.push("Check the email and its owner.");
    row.emailKind = raw.emailKind;
  }
  if (row.title && !row.person) issues.push("A job title needs a decision maker.");
  if (row.person && (!/\p{L}/u.test(row.person) || /[@<>]|https?:\/\//i.test(row.person) ||
      /^(?:the )?(?:(?:general|sales|service|commercial|operations|office|branch|managing|regional|hvac|business|company|senior) )*(?:owner|founder|director|lead|manager|partner|member|president|vp|ceo|unknown|tbd|n\/?a)$/i.test(row.person) ||
      smartName(row.person) === smartName(row.company))) issues.push("Check the person's name. Use a name for Decision Maker.");
  if (row.website) {
    if (!/^https?:\/\//i.test(row.website)) row.website = "https://" + row.website;
    if (row.website.length > 300 || !publicLink(row.website)) issues.push("Check the website.");
  }
  if (raw.sources?.length) {
    row.sources = [...new Set(raw.sources.map(s => s.trim()).filter(Boolean))];
    if (row.sources.length > 10 || row.sources.some(s => s.length > 500 || !publicLink(s)))
      issues.push("Use up to 10 web links of 500 characters each.");
  }
  if (row.tier) {
    row.tier = row.tier.toUpperCase();
    if (!/^[ABC]$/.test(row.tier)) issues.push("Use tier A, B or C.");
  }
  if (raw.rating !== undefined) {
    if (!Number.isFinite(raw.rating) || raw.rating < 0 || raw.rating > 5) issues.push("Check the rating.");
    else row.rating = raw.rating;
  }
  if (raw.reviews !== undefined) {
    if (!Number.isSafeInteger(raw.reviews) || raw.reviews < 0 || raw.reviews > 10_000_000) issues.push("Check the review count.");
    else row.reviews = raw.reviews;
  }
  if (!row.phone && !row.email && !row.website) issues.push("Add a phone, business email or website.");
  return { row, issues };
}

// Do this across the whole file before batching. Only exact duplicate rows
// can be reduced to the first one without choosing between conflicting values.
export function markDuplicates(mapped: MappedRow[]): MappedRow[] {
  const copy = mapped.map(r => ({ ...r, issues: [...r.issues] }));
  const seen = new Map<string, MappedRow>();
  for (const record of copy) {
    const { row } = record;
    const hasIssues = record.issues.length > 0;
    const keys = [row.phone && "phone:" + row.phone, row.email && "email:" + row.email,
      row.company && "company:" + smartName(row.company)];
    for (const key of keys) {
      if (!key) continue;
      const prior = seen.get(key);
      if (!prior) { seen.set(key, record); continue; }
      const message = (line: number) => `Duplicate of row ${line}.`;
      if (!record.issues.some(m => m.startsWith("Duplicate"))) record.issues.push(message(prior.line));
      if ((hasIssues || JSON.stringify(prior.row) !== JSON.stringify(row)) && !prior.issues.some(m => m.startsWith("Duplicate"))) {
        prior.issues.push(`Duplicate with different details on row ${record.line}. Review both rows.`);
      }
    }
  }
  return copy;
}
