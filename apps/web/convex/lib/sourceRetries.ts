import type { Doc } from "../_generated/dataModel";
import { bundledSources, contactSource, extraSource } from "./fieldPlan";
import { MISSED_BEFORE, NOT_CONNECTED, type Vendor } from "./skipTrace";

type Cell = NonNullable<Doc<"outreachContacts">["enrichment"]>["phone"];
type Tries = NonNullable<Cell["tries"]>;
type Attempt = Tries[number];
export type SourceRetries = NonNullable<Doc<"outreachQueue">["retrySources"]>;
export const retryFields = ["phone", "email"] as const;
export const SAVED_REPLY_HOLD = "Check the saved reply before buying another lookup.";
/** A free search's turn that its limit cut short. It was not asked, so an owner is not finished until it has been. */
export const FREE_LIMIT = "Free search limit reached";
export const FREE_LIMIT_ERROR = "A free search hit its limit, so it was skipped. Try again later to include it. Paid searches that already missed are not bought again.";
export const freeCut = (cell: { status: string; tries?: Tries }) =>
  (cell.status === "none" || (cell.status === "failed" && !cell.tries?.some(t => t.source === "lookup"))) &&
  !!cell.tries?.some(t => t.note === FREE_LIMIT);
/** Sources that already answered. The Comptroller is free, and names the officers the free searches look for. */
export const answered = (tries: Tries) => [...new Set(tries.filter(t => t.source !== "tx-comptroller" &&
  (t.outcome === "miss" || t.outcome === "hit" || t.note === MISSED_BEFORE)).map(t => t.source))];

export const recentMiss = (cell: Cell) =>
  cell.status === "none" && !freeCut(cell) && !!cell.at && Date.now() < Date.parse(cell.at) + 30 * 86_400_000;

/** Why a person source passed over an owner whose name it couldn't read: a couple, or a Jr or Sr. */
export const NOT_READ = ["Requires a named individual with a supported street and ZIP", "Needs a full name and an address", "Needs an officer with a known city"];
const attempted = (t: Attempt) => t.outcome !== "skipped" || t.note === MISSED_BEFORE;

// A disconnected step is evidence. An empty cell by itself is not. Older
// approvals can predate an adapter and therefore have no skipped step for it.
export function eligibleSources(
  field: keyof SourceRetries,
  cell: Cell,
  sibling: Cell,
  sources: Vendor[],
  investorPlan: boolean,
  previous?: string[],
) {
  if (cell.status !== "none" || cell.simulated) return [];
  const eligible: string[] = [];
  for (const { name, fields, connected, free } of sources) {
    if (free || !connected || !fields.includes(field)) continue;
    if (investorPlan ? !contactSource(name) : extraSource(name)) continue;
    const history = cell.tries?.filter(t => t.source === name) ?? [];
    if (history.some(attempted) || cell.source === name) continue;
    // One request can buy both channels. A bundled miss on the other
    // field must not be paid for again just because this field was skipped.
    if (fields.includes("phone") && fields.includes("email") &&
        (sibling.source === name || sibling.tries?.some(t => t.source === name && attempted(t)))) continue;
    if (history.some(t => t.note === NOT_CONNECTED) ||
        (!history.length && previous && !previous.includes(name))) eligible.push(name);
  }
  return eligible;
}

// One recent cell can predate provider snapshots. Only borrow proof from
// a real offer on the other cell for the very same bundled request. Do
// this before the quote, never inside the worker after approval.
export function pairBundledOffers(
  offer: SourceRetries,
  cells: { phone: Cell; email: Cell },
  legacy: Set<keyof SourceRetries>,
) {
  if (!recentMiss(cells.phone) || !recentMiss(cells.email) || cells.phone.simulated || cells.email.simulated) return;
  for (const field of legacy) {
    const other = field === "phone" ? "email" : "phone";
    for (const name of offer[other] ?? []) {
      if (!bundledSources.includes(name) || cells[field].source === name ||
          cells[field].tries?.some(t => t.source === name) || offer[field]?.includes(name)) continue;
      (offer[field] ??= []).push(name);
    }
  }
}

// Retain earlier evidence for future source changes without recording those
// attempts in this run's provider statistics a second time.
export function retainHistory(prior: Tries | undefined, current: Tries | undefined) {
  if (!prior?.length) return current;
  const replaced = new Set(current?.map(t => t.source));
  // A finished lookup has had its free searches, so their earlier limit is no longer open.
  return [...prior.filter(t => t.note !== FREE_LIMIT && !replaced.has(t.source)), ...(current ?? [])];
}
