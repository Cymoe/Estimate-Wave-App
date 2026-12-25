// Treg answers 429 both for "ask again in a few seconds" and for "used up today".
// Only the second is a limit. https://treg.to/calling.md
import { timedFetch } from "./skipTrace";

/** The longest a lookup stands still for one free call. */
export const TREG_WAIT_MS = 20_000;
const RETRIES = 2;
/** No more waiting once a lookup has run this long. Convex stops an action at ten minutes. */
const WAIT_BUDGET_MS = 2 * 60_000;
const DAY = 86_400_000;

// These stop every tool on the account. The others are about one tool or provider.
const teamWide = ["org_rate_limit", "org_concurrency_limit", "team_backpressure", "member_spend_cap_reached", "suppression_refusal_limit"];
const codes = [...teamWide, "share_busy", "provider_rate_limited", "trial_allowance_reached"];

export type TregLimit = { reason: string; waitMs?: number; team: boolean };

/** What a 429 asks for. The reply itself is never kept. */
export async function readLimit(response: Response, now = Date.now()): Promise<TregLimit> {
  const text = (await response.clone().text().catch(() => "")).slice(0, 20_000);
  const reason = codes.find(code => text.includes(code)) ?? "unknown";
  const header = response.headers.get("Retry-After")?.trim();
  const seconds = header && /^\d+(\.\d+)?$/.test(header) ? Number(header) : Number(/"retry_after_s"\s*:\s*"?(\d+(?:\.\d+)?)/.exec(text)?.[1] ?? NaN);
  const until = Date.parse((header && !/^[\d.]+$/.test(header) ? header : undefined) ?? /"resets_at"\s*:\s*"([^"]{1,40})"/.exec(text)?.[1] ?? "");
  const waitMs = Number.isFinite(seconds) ? seconds * 1000 : Number.isFinite(until) ? until - now : undefined;
  return { reason, team: teamWide.includes(reason), ...(waitMs !== undefined && { waitMs: Math.min(DAY, Math.max(0, waitMs)) }) };
}

export const TREG_ALL = "treg:*";
type Options = {
  startedAt: number;
  /** The next free moment in the line every lookup shares. */
  turn: () => Promise<number>;
  /** Tools other lookups found used up, by name, with when they open again. */
  paused: () => Promise<Record<string, number>>;
  pause: (source: string, reason: string, until: number) => Promise<unknown>;
  sleep?: (ms: number) => Promise<unknown>;
};

/** Gives each free tool its full turn. `limited` is true once a tool that answers for a field had to be skipped. */
export function tregTurns(request: typeof fetch, { startedAt, turn, paused, pause, sleep = ms => new Promise(done => setTimeout(done, ms)) }: Options) {
  const closed = new Map<string, number>();
  let known: Promise<void> | undefined;
  let limited = false;
  const skipped = (route: string) => {
    // The website finders stand in for one another, so one of them missing its turn leaves nothing unasked.
    if (route.startsWith("treg.")) limited = true;
    return new Response(null, { status: 429 });
  };
  const send: typeof fetch = async (url, init) => {
    const route = /\/call\/([a-z0-9.-]+):free(?:\?|$)/.exec(String(url))?.[1] ?? "";
    const source = "treg:" + route;
    const isClosed = () => [source, TREG_ALL].some(s => (closed.get(s) ?? 0) > Date.now());
    await (known ??= paused().then(rows => { for (const [s, until] of Object.entries(rows)) closed.set(s, until); }).catch(() => {}));
    // Each attempt has its own clock, so a wait does not use up the call's time.
    const call = timedFetch(request, route === "forager.companies.autocomplete" ? 18_000 : 8_000);
    for (let attempt = 0; ; attempt++) {
      if (isClosed()) return skipped(route);
      const wait = await turn();
      if (wait > 0) await sleep(wait);
      const response = await call(url, init);
      if (response.status !== 429) return response;
      const limit = await readLimit(response);
      const ms = limit.waitMs ?? 3_000;
      if (ms <= TREG_WAIT_MS && attempt < RETRIES && Date.now() + ms - startedAt < WAIT_BUDGET_MS) {
        await sleep(ms + Math.random() * 500);
        continue;
      }
      // Busy rather than used up: only this lookup goes on without it.
      const short = ms <= TREG_WAIT_MS;
      const name = limit.team ? TREG_ALL : source;
      closed.set(name, short ? Infinity : Date.now() + ms);
      await pause(name, limit.reason, short ? Date.now() : Date.now() + ms).catch(() => {});
      return skipped(route);
    }
  };
  return { send, limited: () => limited };
}
