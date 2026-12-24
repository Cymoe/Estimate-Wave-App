// A bounded, private snapshot for an investor. Keep only the inputs needed
// to repeat the identity decision. Never retain a cursor, API key, contact
// point, raw response, or a suppressed person's identifier.
import { v } from "convex/values";
import { open, seal } from "./secretBox";
import type { assessLeadOcean } from "./leadOceanMatch";
import type { OceanFlag } from "./oceanCompleteness";

export const oceanReviewArgs = v.object({
  organizationId: v.id("organizations"),
  companyListId: v.id("outreachLists"),
  contactId: v.optional(v.id("outreachContacts")),
  after: v.optional(v.id("outreachContacts")),
});

export const evidenceLifetime = 14 * 86400000;
export type SearchPage = {
  rows: unknown[];
  thin: boolean;
  capped: boolean;
  flags?: OceanFlag[];
  expected?: number;
};
export type EvidenceScope = { listId: string; contactId: string; identity: string };
export type EvidenceStore = {
  scope: EvidenceScope;
  previous?: string;
  save: (box: string) => Promise<boolean>;
};
export type Saved = SearchPage & { scope: EvidenceScope; searchKey: string; positions: number[]; omitted: boolean };
type ObjectRow = Record<string, unknown>;
const asRow = (x: unknown): ObjectRow => (x && typeof x === "object" && !Array.isArray(x) ? (x as ObjectRow) : {});

function pick(row: ObjectRow, keys: string[]) {
  const out: ObjectRow = {};
  for (const key of keys) {
    const value = row[key];
    if (value == null) continue;
    if (
      typeof value === "boolean" ||
      (typeof value === "number" && Number.isSafeInteger(value) && Math.abs(value) < 1000000)
    )
      out[key] = value;
    else if (
      typeof value === "string" &&
      value.length <= 512 &&
      !/@[^\s@]+\.|https?:\/\/|(?:\d[\s().+-]*){10}/i.test(value)
    )
      out[key] = value;
    // Don't truncate or coerce evidence. Losing part of a title or street
    // could turn a contradiction into a match on replay.
    else throw new Error("Unsafe evidence");
  }
  return out;
}
function facts(raw: unknown) {
  const entry = asRow(raw);
  const meta = asRow(entry.meta);
  const profile = asRow(entry.profile_data);
  const contact = asRow(entry.contact_data);
  const jobs = contact.contact_current_experiences ?? [];
  if (!Array.isArray(jobs) || jobs.length > 12) throw new Error("Invalid roles");
  const id = asRow(meta.source_ids).person_id ?? entry.person_id;
  if (typeof id !== "string" || !/^\d{1,32}$/.test(id)) throw new Error("No stable ID");
  return {
    ...(entry.person_id != null ? { person_id: id } : {}),
    meta: {
      ...(asRow(meta.source_ids).person_id != null ? { source_ids: { person_id: id } } : {}),
      ...(meta.view === "thin" ? { view: "thin" } : {}),
    },
    profile_data: {
      ...pick(profile, ["profile_full_name", "profile_first_name", "profile_last_name", "profile_headline"]),
      profile_address: pick(asRow(profile.profile_address), [
        "city",
        "state",
        "country",
        "country_code",
        "street",
        "street_address",
        "address_line_1",
        "address",
        "postal_code",
        "zip_code",
        "zip",
        "address_line_2",
        "street_2",
        "unit",
      ]),
    },
    contact_data: {
      ...pick(contact, ["has_email", "has_phone", "contact_still_at_company_status"]),
      contact_current_experiences: jobs.map((job) =>
        pick(asRow(job), ["company_name", "job_title", "current", "end_date"]),
      ),
    },
  };
}

export async function saveEvidence(
  store: EvidenceStore,
  searchKey: string,
  page: SearchPage,
  assessment: ReturnType<typeof assessLeadOcean>,
  originalPositions?: number[],
) {
  const positions: number[] = [];
  const rows: unknown[] = [];
  let omitted = false;
  for (const [i, decision] of assessment.decisions.entries()) {
    if (decision.confidence !== "probable") {
      // Hard name conflicts cannot change for this identity. Other excluded
      // profiles could affect uniqueness, so a later replay remains advisory.
      if (decision.reason !== "nameMismatch") omitted = true;
      continue;
    }
    try {
      rows.push(facts(page.rows[i]));
      positions.push(originalPositions?.[i] ?? i + 1);
    } catch {
      omitted = true;
    }
  }
  // Keep a sealed stop marker even if all rows were unsafe to store.
  // A retry must not silently repeat a metered search for that reason.
  const saved: Saved = {
    scope: store.scope,
    searchKey,
    positions,
    omitted,
    rows,
    thin: page.thin,
    capped: page.capped,
    flags: page.flags,
    expected: page.expected,
  };
  const box = await seal(JSON.stringify(saved));
  if (box.length > 131072 || !(await store.save(box))) throw new Error("Unable to save the review");
  return rows.length;
}

// A corrupt box or unavailable key must never automatically buy another search.
export async function readEvidence(scope: EvidenceScope, box: string): Promise<Saved | undefined> {
  const saved: Saved = JSON.parse(await open(box));
  if (saved.scope.listId !== scope.listId || saved.scope.contactId !== scope.contactId) throw new Error("Wrong scope");
  if (saved.scope.identity !== scope.identity) return;
  return saved;
}
