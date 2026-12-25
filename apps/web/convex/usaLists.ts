// USASkips runs single traces one at a time for the whole account, so a big
// Find used to stand in one line. Everyone who needs it at the same moment now
// goes in as one list. Each person is still reserved, checked, archived and
// matched exactly as a single trace is.
//
// The finished rows aren't publicly documented, so the first list is at most
// five people. Until one comes back readable, the others wait. If one can't be
// read, lists turn themselves off for a day and single traces take over.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type ActionCtx, type MutationCtx, type QueryCtx } from "./_generated/server";
import { receiptFetch } from "./outreachReceipts";
import { usaBase } from "./lib/ageProviders";
import { TURN_MISSED } from "./lib/personalSources";
import { open, seal } from "./lib/secretBox";
import type { TraceInput } from "./lib/skipTrace";
import { pageRows, readList, type Answer } from "./lib/usaList";
import { gateUsaTrace, takeSlot } from "./usaTraceGate";

const MODE = "usaskips-list";
const TRIAL_ROWS = 5;
const MOST_ROWS = 500;
/** Kept under the account's 120 requests a minute while each list is checked every five seconds. */
const OPEN_LISTS = 4;
const GATHER_MS = 8_000;
const BEAT_MS = 5_000;
const OFF_MS = 24 * 3_600_000;
const GIVE_UP_MS = 60 * 60_000;
const CALL_MS = 25_000;
const LEASE_MS = 3 * 60_000;
/** A worker stops here, before the ten-minute watchdog. */
const LAST_WAIT_MS = 9 * 60_000;
const COLLECT_MS = 60_000;
/** A list USASkips refused outright: nothing was bought, so ask one at a time. */
const REFUSED = -1;

type Mode = "off" | "trial" | "on";
async function modeOf(ctx: QueryCtx): Promise<Mode> {
  if (process.env.OUTREACH_USASKIPS_LISTS === "off") return "off";
  const r = await ctx.db.query("sourcePace").withIndex("by_source", q => q.eq("source", MODE)).unique();
  return r?.reason === "on" ? "on" : r?.reason === "off" && r.nextAt > Date.now() ? "off" : "trial";
}
async function setMode(ctx: MutationCtx, reason: "on" | "off") {
  const r = await ctx.db.query("sourcePace").withIndex("by_source", q => q.eq("source", MODE)).unique();
  const next = { reason, nextAt: reason === "off" ? Date.now() + OFF_MS : 0 };
  if (r) await ctx.db.patch(r._id, next);
  else await ctx.db.insert("sourcePace", { source: MODE, ...next });
}
const waiting = (ctx: QueryCtx) => ctx.db.query("usaskipsRows").withIndex("by_state", q => q.eq("state", "waiting"));

type Route = { token: number } | { list: true } | { waitMs: number };
/** One person alone gets the quicker single trace. Company joins the list. */
export const route = internalMutation({
  args: {},
  handler: async (ctx): Promise<Route> => {
    const mode = await modeOf(ctx);
    const openList = await ctx.db.query("usaskipsLists").first();
    const inLine = await waiting(ctx).take(TRIAL_ROWS);
    if (mode === "off" || (!openList && !inLine.length)) {
      const slot = await takeSlot(ctx);
      if ("token" in slot || mode === "off") return slot;
    }
    if (mode === "trial" && (openList || inLine.length >= TRIAL_ROWS)) return { waitMs: 3_000 };
    return { list: true };
  },
});

const joinArgs = { queueId: v.id("outreachQueue"), contactId: v.id("outreachContacts"), box: v.string() };
export const join = internalMutation({
  args: joinArgs,
  handler: async (ctx, args): Promise<Id<"usaskipsRows">> => {
    const job = await ctx.db.get(args.queueId);
    if (!job?.budgetId || job.contactId !== args.contactId) throw Error("Lookup is no longer active.");
    if (!await waiting(ctx).first()) await ctx.scheduler.runAfter(GATHER_MS, internal.usaLists.gather, {});
    return await ctx.db.insert("usaskipsRows", { ...args, budgetId: job.budgetId, state: "waiting", left: false });
  },
});

/** The worker's look at its own row. `leave` hands a late answer to `collect`. */
export const take = internalMutation({
  args: { id: v.id("usaskipsRows"), leave: v.boolean() },
  handler: async (ctx, { id, leave }): Promise<{ status: number; box?: string } | null> => {
    const r = await ctx.db.get(id);
    if (!r) return { status: 504 };
    if (r.state === "answered") {
      await ctx.db.delete(id);
      return { status: r.status ?? 504, box: r.answer };
    }
    if (leave) await ctx.db.patch(id, { left: true });
    return null;
  },
});

/** Whether an earlier turn for this owner still has someone on a list. */
export const outstanding = internalQuery({
  args: { contactId: v.id("outreachContacts") },
  handler: async (ctx, { contactId }): Promise<boolean> =>
    !!await ctx.db.query("usaskipsRows").withIndex("by_contact", q => q.eq("contactId", contactId)).first(),
});

export const gather = internalMutation({
  args: {},
  handler: async (ctx): Promise<void> => {
    const mode = await modeOf(ctx);
    if (!await waiting(ctx).first()) return;
    if (mode === "off") {
      for (const r of await waiting(ctx).take(MOST_ROWS)) await ctx.db.patch(r._id, { state: "answered", answeredAt: Date.now(), status: REFUSED });
      await ctx.scheduler.runAfter(COLLECT_MS, internal.usaLists.collect, {});
      return;
    }
    const lists = await ctx.db.query("usaskipsLists").take(OPEN_LISTS);
    if (lists.length < (mode === "trial" ? 1 : OPEN_LISTS)) {
      const rows = await waiting(ctx).take(mode === "trial" ? TRIAL_ROWS : MOST_ROWS);
      const id = await ctx.db.insert("usaskipsLists", { key: crypto.randomUUID(), busyUntil: 0, tries: 0 });
      for (const r of rows) await ctx.db.patch(r._id, { state: "sent", listId: id });
      await ctx.scheduler.runAfter(0, internal.usaLists.beat, { id });
    }
    // The rest go in the next one.
    if (await waiting(ctx).first()) await ctx.scheduler.runAfter(GATHER_MS, internal.usaLists.gather, {});
  },
});

/** Keeps a list moving even if one of its checks is killed. */
export const beat = internalMutation({
  args: { id: v.id("usaskipsLists") },
  handler: async (ctx, { id }): Promise<void> => {
    const l = await ctx.db.get(id);
    if (!l) return;
    if (l.busyUntil <= Date.now()) {
      await ctx.db.patch(id, { busyUntil: Date.now() + LEASE_MS });
      await ctx.scheduler.runAfter(0, internal.usaLists.step, { id });
    }
    await ctx.scheduler.runAfter(BEAT_MS, internal.usaLists.beat, { id });
  },
});

const rowsOf = (ctx: QueryCtx, id: Id<"usaskipsLists">) =>
  ctx.db.query("usaskipsRows").withIndex("by_list", q => q.eq("listId", id)).collect();
type Loaded = { list: Pick<Doc<"usaskipsLists">, "_creationTime" | "key" | "remote" | "tries">; rows: { id: Id<"usaskipsRows">; box: string }[] } | null;
export const load = internalQuery({
  args: { id: v.id("usaskipsLists") },
  handler: async (ctx, { id }): Promise<Loaded> => {
    const list = await ctx.db.get(id);
    return list && { list, rows: (await rowsOf(ctx, id)).map(r => ({ id: r._id, box: r.box })) };
  },
});

export const later = internalMutation({
  args: { id: v.id("usaskipsLists"), remote: v.optional(v.string()), waitMs: v.optional(v.number()), failed: v.optional(v.boolean()) },
  handler: async (ctx, { id, remote, waitMs = 0, failed }): Promise<void> => {
    const l = await ctx.db.get(id);
    if (l) await ctx.db.patch(id, { busyUntil: Date.now() + waitMs, ...(remote && { remote }), ...(failed && { tries: l.tries + 1 }) });
  },
});

/** Out of credit for this many. With other lists still open, their unused credits come back first. */
export const short = internalMutation({
  args: { id: v.id("usaskipsLists") },
  handler: async (ctx, { id }): Promise<void> => {
    const l = await ctx.db.get(id);
    if (!l) return;
    // Only an accepted list holds credits. Two that were both refused would wait on each other.
    const others = (await ctx.db.query("usaskipsLists").take(OPEN_LISTS)).some(o => o._id !== id && o.remote);
    const rows = await rowsOf(ctx, id);
    if (others) return void await ctx.db.patch(id, { busyUntil: Date.now() + 10_000 });
    if (rows.length > 1) {
      if (!await waiting(ctx).first()) await ctx.scheduler.runAfter(GATHER_MS, internal.usaLists.gather, {});
      for (const r of rows.slice(Math.ceil(rows.length / 2))) await ctx.db.patch(r._id, { state: "waiting", listId: undefined });
      // A different list needs a different key.
      await ctx.db.patch(id, { key: crypto.randomUUID(), busyUntil: 0 });
      return;
    }
    // Not even one: everyone in line gets the same free refusal a single trace gives.
    for (const r of [...rows, ...await waiting(ctx).take(MOST_ROWS)]) await ctx.db.patch(r._id, { state: "answered", answeredAt: Date.now(), status: 402, listId: undefined });
    await ctx.db.delete(id);
    await ctx.scheduler.runAfter(0, internal.usaLists.collect, {});
    await ctx.scheduler.runAfter(COLLECT_MS, internal.usaLists.collect, {});
  },
});

const answerArgs = v.object({ id: v.id("usaskipsRows"), status: v.number(), box: v.optional(v.string()) });
export const settle = internalMutation({
  args: { id: v.id("usaskipsLists"), answers: v.array(answerArgs), mode: v.optional(v.union(v.literal("on"), v.literal("off"))) },
  handler: async (ctx, { id, answers, mode }): Promise<void> => {
    if (!await ctx.db.get(id)) return;
    for (const a of answers) {
      const r = await ctx.db.get(a.id);
      if (r?.state === "sent" && r.listId === id) await ctx.db.patch(a.id, { state: "answered", answeredAt: Date.now(), status: a.status, answer: a.box, listId: undefined });
    }
    if (mode) await setMode(ctx, mode);
    await ctx.db.delete(id);
    await ctx.scheduler.runAfter(0, internal.usaLists.collect, {});
    await ctx.scheduler.runAfter(COLLECT_MS, internal.usaLists.collect, {});
  },
});

type Saved = { input: TraceInput; person: Record<string, string> };
const saved = async (box: string): Promise<Saved> => JSON.parse(await open(box));

/** One check of one list: send it, look at it, or read it. The same key makes a repeat safe. */
export const step = internalAction({
  args: { id: v.id("usaskipsLists") },
  handler: async (ctx, { id }): Promise<void> => {
    const now: Loaded =
      await ctx.runQuery(internal.usaLists.load, { id });
    if (!now) return;
    const { list, rows } = now;
    const all = (status: number, mode?: "off") => ctx.runMutation(internal.usaLists.settle, { id, answers: rows.map(r => ({ id: r.id, status })), ...(mode && { mode }) });
    const again = (args: { remote?: string; waitMs?: number; failed?: boolean } = {}) => ctx.runMutation(internal.usaLists.later, { id, ...args });
    const key = process.env.USASKIPS_API_KEY?.trim();
    if (!key || !rows.length) return void await all(401);
    if (Date.now() - list._creationTime > GIVE_UP_MS) return void await all(504);
    const call = (path: string, init: RequestInit = {}) => fetch(usaBase + path, {
      ...init, credentials: "omit", redirect: "error", signal: AbortSignal.timeout(CALL_MS),
      headers: { Authorization: "Bearer " + key, ...init.headers },
    });
    const pause = (res: Response) => Math.min(120, Math.max(5, Number(res.headers.get("Retry-After")) || 15)) * 1000;
    try {
      if (!list.remote) {
        const people = await Promise.all(rows.map(async r => ({ id: r.id as string, ...(await saved(r.box)).person })));
        const res = await call("/jobs", {
          method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": list.key },
          body: JSON.stringify({ name: "Webb Leads " + list.key.slice(0, 8), rows: people }),
        });
        if (res.status === 429) return void await again({ waitMs: pause(res) });
        if (res.status === 402) return void await ctx.runMutation(internal.usaLists.short, { id });
        if (res.status === 401 || res.status === 403) return void await all(res.status);
        // Refused as a list: nothing was bought. These people go one at a time.
        if (res.status >= 400 && res.status < 500) return void await all(REFUSED, "off");
        if (!res.ok) throw Error();
        const ack = await res.json();
        if (typeof ack?.job_id !== "string" || !/^[-\w]{1,80}$/.test(ack.job_id)) return void await all(502, "off");
        return void await again({ remote: ack.job_id });
      }
      const path = "/jobs/" + list.remote;
      const res = await call(path);
      if (res.status === 429) return void await again({ waitMs: pause(res) });
      if (!res.ok) throw Error();
      const state = String((await res.json())?.status ?? "").toLowerCase();
      if (/pend|process|queue|run/.test(state)) return void await again();
      if (/fail|cancel|error/.test(state)) return void await all(502);
      const found: unknown[] = [];
      for (let page = 1; found.length < rows.length && page <= 5; page++) {
        const reply = await call(`${path}/results?page=${page}&size=1000`);
        if (reply.status === 429 || reply.status === 409) return void await again({ waitMs: pause(reply) });
        if (!reply.ok) throw Error();
        const some = pageRows(await reply.json());
        if (!some?.length) break;
        found.push(...some);
      }
      const { answers, readable, hits } = readList(rows.map(r => r.id), found);
      if (!readable) console.warn("USASkips list could not be read. Lists are off for a day.");
      await ctx.runMutation(internal.usaLists.settle, {
        id, answers: await Promise.all(answers.map(async (a: Answer) => ({ id: a.ref as Id<"usaskipsRows">, status: a.status, box: await seal(a.body) }))),
        ...(!readable ? { mode: "off" as const } : hits ? { mode: "on" as const } : {}),
      });
    } catch {
      // A dropped connection may hide a list that was accepted. The same key finds it.
      if (!list.remote && list.tries >= 10) return void await all(504);
      await again({ waitMs: 10_000, failed: true });
    }
  },
});

type Late = Doc<"usaskipsRows"> & { late: boolean };
export const uncollected = internalQuery({
  args: {},
  handler: async (ctx): Promise<Late[]> => (await ctx.db.query("usaskipsRows").withIndex("by_state", q => q.eq("state", "answered")).take(200))
    .map(r => ({ ...r, late: r.left || (r.answeredAt ?? 0) < Date.now() - COLLECT_MS })),
});
export const drop = internalMutation({
  args: { id: v.id("usaskipsRows") },
  handler: async (ctx, { id }): Promise<void> => { if (await ctx.db.get(id)) await ctx.db.delete(id); },
});

/** Answers whose worker had to stop: saved like any other reply, so the owner's next turn uses them without buying again. */
export const collect = internalAction({
  args: {},
  handler: async (ctx): Promise<void> => {
    const rows: Late[] = await ctx.runQuery(internal.usaLists.uncollected, {});
    for (const r of rows) {
      if (!r.late) continue;
      try {
        const { input } = await saved(r.box);
        if (r.status && r.status > 0) {
          const reply = new Response(r.answer ? await open(r.answer) : "{}", { status: r.status });
          await receiptFetch(ctx, r.queueId, r.contactId, "usaskips", input, async () => reply, {}, r.budgetId)(usaBase + "/jobs");
        }
      } catch { /* A doubtful reply is archived for review before it throws. */ }
      await ctx.runMutation(internal.usaLists.drop, { id: r._id });
    }
    if (rows.some(r => !r.late)) await ctx.scheduler.runAfter(COLLECT_MS, internal.usaLists.collect, {});
  },
});

const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/** Waits for an owner's earlier list. False when this worker ran out of time first. */
export async function listFinished(ctx: Pick<ActionCtx, "runQuery">, contactId: Id<"outreachContacts">, startedAt: number) {
  while (await ctx.runQuery(internal.usaLists.outstanding, { contactId })) {
    if (Date.now() >= startedAt + 6 * 60_000) return false;
    await pause(3_000);
  }
  return true;
}

type Join = { queueId: Id<"outreachQueue">; contactId: Id<"outreachContacts">; input: TraceInput };
/**
 * The paid transport for USASkips. `paid` reserves the money and archives the
 * reply around whichever way this person is asked, so nothing is reserved while
 * a worker is only standing in line.
 */
export function usaLookup(ctx: ActionCtx, job: Join, paid: (send?: typeof fetch) => typeof fetch, startedAt: number, current: () => Promise<boolean>): typeof fetch {
  const { input, ...ids } = job;
  const viaList: typeof fetch = async (url, init) => {
    const id = await ctx.runMutation(internal.usaLists.join, { ...ids, box: await seal(JSON.stringify({ input, person: JSON.parse(String(init?.body)) })) });
    for (;;) {
      const leave = Date.now() >= startedAt + LAST_WAIT_MS;
      const reply = await ctx.runMutation(internal.usaLists.take, { id, leave });
      if (reply?.status === REFUSED) return await gateUsaTrace(ctx, fetch, startedAt, current)(url, init);
      if (reply) return new Response(reply.box ? await open(reply.box) : "{}", { status: reply.status });
      // The owner goes back in line. The answer is saved for that turn.
      if (leave) throw Error(TURN_MISSED);
      await pause(3_000);
    }
  };
  return async (url, init) => {
    // Time for a list to come back, or for one slow single trace.
    const deadline = startedAt + 6.75 * 60_000;
    while (Date.now() < deadline) {
      const way: Route = await ctx.runMutation(internal.usaLists.route, {});
      if ("token" in way) return await gateUsaTrace(ctx, paid(), startedAt, current, way)(url, init);
      if ("list" in way) {
        if (!await current()) throw Error("Lookup is no longer active.");
        return await paid(viaList)(url, init);
      }
      await pause(Math.max(1, Math.min(way.waitMs, 5_000, deadline - Date.now())));
    }
    throw Error(TURN_MISSED);
  };
}
