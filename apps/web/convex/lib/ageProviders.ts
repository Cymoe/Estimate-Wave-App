import { parseCsv } from "./ads";
import { validBand, type AgeBand } from "./ownerAge";
import { norm, street, searchIdentity } from "./ownerSearch";
import { splitName } from "./skipTrace";

type Owner = Parameters<typeof searchIdentity>[0];
type Env = Record<string, string | undefined>;
export const usaBase = "https://usaskips.com/api/public/v1";
export function settings(org: string, env: Env) {
  const scoped = env.OUTREACH_AGE_ORG_ID === org && env.OUTREACH_FREE_DISCOVERY !== "off";
  const key = scoped && env.OUTREACH_USASKIPS_TRIAL_ONLY === "true" && env.OUTREACH_USASKIPS_TRIAL_KEY?.trim();
  const signed = scoped && env.OUTREACH_LEADPOST_FREE_RESULTS_URL;
  let lead: string | undefined;
  if (signed && URL.canParse(signed)) {
    const u = new URL(signed);
    if (
      u.protocol === "https:" &&
      !u.username &&
      !u.password &&
      !u.port &&
      (u.hostname.endsWith(".r2.cloudflarestorage.com") || u.hostname.endsWith(".s3.amazonaws.com")) &&
      u.searchParams.has("X-Amz-Signature")
    )
      lead = u.href;
  }
  return { lead, usa: key && /^usk_[\w-]+$/.test(key) ? key : undefined };
}
export function addressOf(c: Owner) {
  const who = searchIdentity(c);
  if (!who?.zip || /&|\b(?:AND|ETUX|ETVIR|JR|SR|II|III|IV)\b/i.test(c.name)) return;
  const { first, last } = splitName(c.name, c.kinds?.includes("realtor") ? "person" : "roll");
  return {
    first_name: first!,
    last_name: last!,
    street: c.mailing.address!.trim(),
    city: c.mailing.city!.trim(),
    state: who.state.toUpperCase(),
    zip: who.zip,
  };
}
type Address = NonNullable<ReturnType<typeof addressOf>>;
export const matchKey = (r: Address) =>
  JSON.stringify([norm(r.first_name), norm(r.last_name), street(r.street), norm(r.city), norm(r.state), r.zip]);
export function readBand(raw: string, asOf: number, source: string) {
  const m = /^(\d{2,3})(?:\s*(?:[-–]|to)\s*(\d{2,3})|(\+))?$/.exec(raw.trim());
  if (!m) return;
  const band = { min: +m[1], max: m[3] ? 115 : +(m[2] || m[1]), asOf, source };
  return validBand(band) ? band : undefined;
}
// One private, already-produced age export. Never call a LeadPost order endpoint.
// A date supplied by the feed operator is required if the result has no as-of column.
export function leadResults(csv: string, asOf: number) {
  const [header, ...rows] = parseCsv(csv.replace(/^\uFEFF/, "")).filter((r) => r.some((v) => v.trim()));
  if (!header || !rows.length || rows.length > 5000) throw Error("Invalid age feed");
  const cols = header.map((s) => s.toLowerCase().replace(/[^a-z0-9]/g, ""));
  function col(names: string[], required = true) {
    const found = cols.flatMap((k, i) => (names.includes(k) ? [i] : []));
    if (found.length > 1 || (!found.length && required)) throw Error("Ambiguous age feed");
    return found[0] ?? -1;
  }
  const f = col(["firstname", "first"]),
    l = col(["lastname", "last"]),
    a = col(["street", "address", "mailingaddress", "address1"]),
    c = col(["city", "mailingcity"]),
    s = col(["state", "mailingstate"]),
    z = col(["zip", "zipcode", "mailingzip"]),
    g = col(["agerange", "age", "leadpostagerange"]),
    y = col(["asofyear", "ageasofyear"], false);
  if (y < 0 && !validBand({ min: 20, max: 20, asOf, source: "LeadPost" })) throw Error("Missing reference year");
  const map = new Map<string, AgeBand | null>();
  for (const row of rows) {
    if (row.length !== cols.length) throw Error("Malformed age feed");
    const zip = row[z].trim().match(/^(\d{5})(?:-?\d{4})?$/)?.[1];
    if (!zip) continue;
    const k = matchKey({ first_name: row[f], last_name: row[l], street: row[a], city: row[c], state: row[s], zip });
    const b = readBand(row[g], y < 0 ? asOf : Number(row[y]), "LeadPost");
    map.set(k, map.has(k) ? null : (b ?? null));
  }
  return map;
}
export async function loadLead(url: string, asOf: number) {
  const res = await fetch(url, {
    method: "GET",
    redirect: "error",
    credentials: "omit",
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok || res.redirected || !res.body) throw Error("Unavailable");
  const reader = res.body.getReader(),
    decoder = new TextDecoder();
  let size = 0,
    csv = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if ((size += value.length) > 2_000_000) throw Error("Large feed");
      csv += decoder.decode(value, { stream: true });
    }
    return leadResults(csv + decoder.decode(), asOf);
  } finally {
    await reader.cancel();
  }
}
export async function usaCall(key: string, path: string, job?: { ref: string; rows: (Address & { id: string })[] }) {
  const res = await fetch(usaBase + path, {
    method: job ? "POST" : "GET",
    redirect: "error",
    credentials: "omit",
    signal: AbortSignal.timeout(15000),
    headers: {
      Authorization: "Bearer " + key,
      ...(job ? { "Content-Type": "application/json", "Idempotency-Key": job.ref } : {}),
    },
    body: job ? JSON.stringify({ name: "Individual age check", rows: job.rows }) : undefined,
  });
  if (!res.ok || res.redirected || Number(res.headers.get("Content-Length")) > 1_000_000)
    throw Error("Provider unavailable");
  return await res.json();
}
// Requires an isolated, never-funded trial account attested by the operator.
// A balance alone cannot establish provenance. Refuse plan, mixed or depleted balances.
export function untouchedTrial(b: Record<string, unknown>) {
  const totals = [b.credits, b.balance, b.credits_remaining, b.total_credits].filter((v) => v !== undefined);
  return (
    (b.free_credits === 25 || b.trial_credits === 25) &&
    totals.length > 0 &&
    totals.every((v) => v === 25) &&
    [b.monthly_credits, b.plan_credits, b.purchased_credits, b.paid_credits].every(
      (v) => v === undefined || v === 0,
    ) &&
    [b.free_credits, b.trial_credits].every((v) => v === undefined || v === 25) &&
    (!b.plan || b.plan === "free" || b.plan === "trial") &&
    !b.auto_recharge &&
    !b.payment_method &&
    !b.trial_used
  );
}
export function usaResult(row: Record<string, unknown>, c: Owner, asOf: number) {
  const a = addressOf(c);
  if (!a || row.found === false || typeof row.name !== "string" || typeof row.current_address !== "string") return;
  if (
    norm(row.name) !== norm(a.first_name + " " + a.last_name) ||
    street(row.current_address) !== street([a.street, a.city, a.state, a.zip].join(" "))
  )
    return;
  if (typeof row.age !== "number" && typeof row.age !== "string") return;
  return readBand(String(row.age), asOf, "USASkips");
}
