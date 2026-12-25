// Skipmatch: one person by name with a mailing and a rental address, asked last and only for the platform's owner.
// Ten cents of prepaid credit when it finds someone, nothing when it doesn't. https://skipmatch.com/docs/api
import { parseCsv } from "./ads";
import { sha256 } from "./oauth";
import type { TraceInput } from "./skipTrace";

const base = "https://skipmatch.com/api/v1";
/** The most one search may cost, in cents. A higher price is refused and nothing is bought. */
export const SKIPMATCH_CENTS = 10;
export const skipmatchKey = (env: Record<string, string | undefined>) => env.SKIPMATCH_API_KEY?.trim() || undefined;

export type Address = { address: string; city: string; state: string; zip?: string };
export type SkipmatchPerson = { first: string; last: string; mailing?: Address; property?: Address };
/** What a search came to, with the rows of its file read into one record. */
export type SkipmatchAnswer = {
  found: boolean; charged_cents: number; match_type: string; name_check: string;
  phones: { number: string; type?: string }[]; emails: string[];
};

const clean = (at?: { address?: string; city?: string; state?: string; zip?: string }): Address | undefined =>
  at?.address?.trim() && at.city?.trim() && at.state?.trim()
    ? { address: at.address.trim(), city: at.city.trim(), state: at.state.trim().toUpperCase(), ...(at.zip && { zip: at.zip.slice(0, 5) }) } : undefined;
export const skipmatchPerson = (
  who: { first: string; last: string; generation?: string } | undefined, home: TraceInput["mailing"] | undefined, property: TraceInput["property"],
): SkipmatchPerson | undefined => {
  if (!who || who.generation || who.first.length < 2 || who.last.length < 2) return;
  const mailing = clean(home), at = clean(property);
  return mailing || at ? { first: who.first, last: who.last, ...(mailing && { mailing }), ...(at && { property: at }) } : undefined;
};

const record = ({ first, last, mailing, property }: SkipmatchPerson) => ({
  FirstName: first, LastName: last,
  ...(mailing && { MailingAddress: mailing.address, MailingCity: mailing.city, MailingState: mailing.state, ...(mailing.zip && { MailingZip: mailing.zip }) }),
  ...(property && { PropertyAddress: property.address, PropertyCity: property.city, PropertyState: property.state, ...(property.zip && { PropertyZip: property.zip }) }),
});

function read(csv: string): Omit<SkipmatchAnswer, "charged_cents"> | undefined {
  const [header, ...rows] = parseCsv(csv.replace(/^\uFEFF/, "")).filter(r => r.some(cell => cell.trim()));
  if (!header || rows.length !== 1) return;
  const at = new Map(header.map((h, i) => [h.toLowerCase().replace(/[^a-z0-9]/g, ""), i]));
  const cell = (name: string) => rows[0][at.get(name) ?? -1]?.trim() ?? "";
  const flag = cell("hitflag").toUpperCase();
  if (flag !== "HIT" && flag !== "MISS") return;
  // Best first. Each number still costs a Do Not Call check, so the tail is left.
  const phones = [1, 2, 3, 4, 5].flatMap(n => cell("phone" + n) ? [{ number: cell("phone" + n), type: cell(`phone${n}type`) || undefined }] : []);
  const emails = [cell("email1"), cell("email2"), cell("email3"), ...cell("moreemails").split("|")].map(e => e.trim()).filter(Boolean).slice(0, 6);
  return { found: flag === "HIT", match_type: cell("matchtype"), name_check: cell("ownernamecheck"), phones, emails };
}

/** Its word that the phones and emails are this person's, not someone else's at the address. */
export const skipmatchSure = (a: Pick<SkipmatchAnswer, "match_type" | "name_check">) => /^name match$/i.test(a.match_type) && !a.name_check;
export const isSkipmatchAnswer = (x: Record<string, unknown>): x is SkipmatchAnswer =>
  typeof x.found === "boolean" && Number.isSafeInteger(x.charged_cents) && typeof x.match_type === "string" &&
  typeof x.name_check === "string" && Array.isArray(x.phones) && Array.isArray(x.emails);

type Options = {
  key: string;
  /** Skipmatch allows 60 requests a minute for one key, shared by every lookup. */
  turn: () => Promise<number>;
  deadline: number;
  send?: typeof fetch;
  wait?: (ms: number) => Promise<void>;
};
/**
 * One search from start to finish as a single request: order, wait, download. It takes the person as its body and answers
 * with the finished record. The order's key comes from the person, so asking again returns the same order and is never a
 * second purchase. A 4xx means nothing was ordered. A 504 means the order is still open and the next Find reads it.
 */
export function skipmatchFetch({ key, turn, deadline, send = fetch, wait = ms => new Promise(r => setTimeout(r, ms)) }: Options): typeof fetch {
  return async (_, init) => {
    const person = JSON.parse(String(init?.body)) as SkipmatchPerson;
    const open = () => Response.json({ error: "still open" }, { status: 504 });
    const call = async (path: string, extra: RequestInit = {}): Promise<Response> => {
      for (let tries = 0; ; tries++) {
        await wait(await turn());
        const res = await send(base + path, { ...extra, credentials: "omit", redirect: "error", signal: AbortSignal.timeout(20_000),
          headers: { Authorization: "Bearer " + key, ...extra.headers } }).catch(() => undefined);
        // The order's key makes a repeat safe.
        if (res && res.status !== 429 && res.status < 500) return res;
        const pause = Math.min(60, Math.max(3, Number(res?.headers.get("Retry-After")) || 0)) * 1000;
        if (tries >= 3 || Date.now() + pause > deadline) return open();
        await wait(pause);
      }
    };
    const order = async (who: SkipmatchPerson) => {
      const body = JSON.stringify({ record: record(who), max_charge_cents: SKIPMATCH_CENTS });
      return call("/searches", { method: "POST", body, headers: { "Content-Type": "application/json", "Idempotency-Key": "webbleads-" + await sha256(body) } });
    };
    let placed = await order(person);
    // The roll has no ZIP for a rental. Should that be refused, the mailing address goes alone.
    if (placed.status === 400 && person.mailing?.zip && person.property) placed = await order({ ...person, property: undefined });
    if (!placed.ok) return Response.json({ error: "not ordered" }, { status: placed.status });
    try {
      const { order_id: id } = await placed.json() as { order_id?: unknown };
      if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) return open();
      for (let pause = 5_000; ; pause = Math.min(20_000, pause + 5_000)) {
        if (Date.now() + pause > deadline) return open();
        await wait(pause);
        const res = await call("/orders/" + id);
        if (!res.ok) return open();
        const now = await res.json() as { status?: unknown; captured_cents?: unknown };
        if (now.status === "failed" || now.status === "refunded") return Response.json({ error: "order failed" }, { status: 502 });
        if (now.status !== "delivered") continue;
        const link = await call(`/orders/${id}/download`);
        const { url } = link.ok ? await link.json() as { url?: unknown } : { url: undefined };
        const file = typeof url === "string" && URL.canParse(url) ? new URL(url) : undefined;
        if (!file || file.protocol !== "https:" || file.username || file.port || !file.hostname.includes(".") || /^[\d.]+$/.test(file.hostname)) return open();
        // The signed link is the permission, so the key is not sent.
        const res2 = await send(file.href, { credentials: "omit", redirect: "error", signal: AbortSignal.timeout(20_000) });
        const answer = res2.ok && Number(res2.headers.get("content-length")) < 1_000_000 ? read(await res2.text()) : undefined;
        const cents = now.captured_cents;
        if (!answer || typeof cents !== "number" || !Number.isSafeInteger(cents) || cents < 0) return open();
        return Response.json({ ...answer, charged_cents: cents } satisfies SkipmatchAnswer);
      }
    } catch {
      return open();
    }
  };
}
