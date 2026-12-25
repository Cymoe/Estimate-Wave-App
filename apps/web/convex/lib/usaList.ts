// USASkips lists: what is sent, and how one person's row of the answer is read.
// The public page documents the request but not the finished rows, so a row is
// used only when it clearly carries the fields of a single trace. Anything else
// is kept privately for review and turns list mode off.
type Row = Record<string, unknown>;
const row = (x: unknown): x is Row => !!x && typeof x === "object" && !Array.isArray(x);
/** What we sent, which a row may repeat. It must never count as the person who was found. */
const SENT = ["id", "input", "first_name", "last_name", "street", "city", "state", "zip"];

/** One row as the reply a single trace would have given, or undefined when it can't be read. */
export function asTrace(entry: unknown): Row | undefined {
  if (!row(entry)) return;
  const value = row(entry.result) ? entry.result : entry;
  const body = Object.fromEntries(Object.entries(value).filter(([key]) => !SENT.includes(key)));
  const some = (x: unknown) => Array.isArray(x) && x.length > 0;
  const found = typeof value.found === "boolean" ? value.found
    : typeof value.hit === "boolean" ? value.hit
    : some(value.phones) || some(value.emails) ? true : undefined;
  if (found === undefined || value.error) return;
  if (found && (typeof value.name !== "string" || typeof value.current_address !== "string" ||
      !(some(value.phones) || some(value.emails)))) return;
  // Two cents a match, misses free. A stated charge is kept as it is.
  return { ...body, found, credits_charged: value.credits_charged ?? (found ? 1 : 0) };
}

/** The rows on one page of results, wherever the reply holds them. */
export function pageRows(reply: unknown): unknown[] | undefined {
  if (Array.isArray(reply)) return reply;
  if (!row(reply)) return;
  for (const key of ["results", "rows", "data"]) if (Array.isArray(reply[key])) return reply[key];
}

export type Answer = { ref: string; status: number; body: string };
/** Every person sent gets an answer. `readable` is false if any of them could not be read. */
export function readList(refs: string[], rows: unknown[]) {
  const byRef = new Map<string, unknown[]>();
  for (const r of rows) {
    const id = row(r) ? r.id ?? (row(r.input) ? r.input.id : undefined) : undefined;
    if (typeof id === "string") byRef.set(id, [...(byRef.get(id) ?? []), r]);
  }
  let readable = true;
  let hits = 0;
  const answers = refs.map((ref): Answer => {
    const mine = byRef.get(ref) ?? [];
    const body = mine.length === 1 ? asTrace(mine[0]) : undefined;
    if (!body) readable = false;
    if (body?.found) hits++;
    // Unread rows keep the older list shape, which is only ever held for review.
    return { ref, status: 200, body: JSON.stringify(body ?? { results: mine }) };
  });
  return { answers, readable, hits };
}
