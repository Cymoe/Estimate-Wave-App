import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import type { ActionCtx } from "./_generated/server";
import { USA_TRACE_TIMEOUT_MS } from "./lib/personalSources";
import { setup } from "./test.setup";
import { gateUsaTrace } from "./usaTraceGate";

const gate = internal.usaTraceGate;
const current = async () => true;
const url = "https://fixture.invalid/trace";
const ctx = (t: ReturnType<typeof setup>) => ({ runMutation: t.mutation.bind(t) }) as unknown as ActionCtx;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

test("simultaneous workers get one lease, and a stale release cannot unlock a replacement", async () => {
  const t = setup();
  const starts = await Promise.all(Array.from({ length: 8 }, () => t.mutation(gate.acquire, {})));
  const tokens = starts.flatMap(s => "token" in s ? [s.token] : []);
  expect(tokens).toHaveLength(1);
  expect(tokens[0]).toBeGreaterThan(Date.now() + USA_TRACE_TIMEOUT_MS);
  vi.setSystemTime(tokens[0] + 1);
  const replacement = await t.mutation(gate.acquire, {});
  expect(replacement).toHaveProperty("token");
  await t.mutation(gate.release, { token: tokens[0] });
  expect(await t.mutation(gate.acquire, {})).toHaveProperty("waitMs");
  expect(await t.run(c => c.db.query("sourcePace").collect())).toHaveLength(1);
});

test("120-second responses complete once before the next worker starts", async () => {
  const t = setup();
  const start = Date.now();
  const times: number[] = [];
  const send = vi.fn<typeof fetch>(async () => {
    times.push(Date.now() - start);
    if (times.length === 1) await new Promise<void>(resolve => setTimeout(resolve, 120_000));
    return Response.json({ ok: true });
  });
  const trace = gateUsaTrace(ctx(t), send, start, current);
  const result = Promise.all([trace(url), trace(url)]);
  await vi.advanceTimersByTimeAsync(121_999);
  expect(times).toEqual([0]);
  await vi.advanceTimersByTimeAsync(6_000);
  expect((await result).map(r => r.status)).toEqual([200, 200]);
  expect(times).toHaveLength(2);
  expect(times[1]).toBeGreaterThanOrEqual(122_000);
});

test("an aborted transport is never sent again and its slot becomes available", async () => {
  const t = setup();
  const send = vi.fn<typeof fetch>(async (_, init) => new Promise<Response>((_, reject) => {
    init!.signal!.addEventListener("abort", () => reject(new Error("aborted")));
  }));
  const trace = gateUsaTrace(ctx(t), send, Date.now(), current);
  const done = expect(trace(url)).rejects.toThrow(/No answer after/);
  await vi.advanceTimersByTimeAsync(USA_TRACE_TIMEOUT_MS);
  await done;
  expect(send).toHaveBeenCalledTimes(1);
  expect(await t.mutation(gate.acquire, {})).toEqual({ waitMs: 2_000 });
  vi.advanceTimersByTime(2_000);
  expect(await t.mutation(gate.acquire, {})).toHaveProperty("token");
});

test("waiting cannot exhaust the time needed for a full trace or trigger a reservation", async () => {
  const t = setup();
  await t.mutation(gate.acquire, {});
  const send = vi.fn<typeof fetch>();
  const start = Date.now() - (10 * 60_000 - 60_000 - USA_TRACE_TIMEOUT_MS - 800);
  const done = expect(gateUsaTrace(ctx(t), send, start, current)(url)).rejects.toThrow(/Too little time/);
  await vi.advanceTimersByTimeAsync(800);
  await done;
  expect(send).not.toHaveBeenCalled();
});

test("a cancelled lookup cannot spend when its turn comes", async () => {
  const t = setup();
  const acquired = await t.mutation(gate.acquire, {});
  if (!("token" in acquired)) throw Error("Expected first slot");
  await t.mutation(gate.release, acquired);
  let active = true;
  const send = vi.fn<typeof fetch>();
  const trace = gateUsaTrace(ctx(t), send, Date.now(), async () => active);
  const done = expect(trace(url)).rejects.toThrow(/no longer active/);
  await vi.advanceTimersByTimeAsync(1_500);
  active = false;
  await vi.advanceTimersByTimeAsync(500);
  await done;
  expect(send).not.toHaveBeenCalled();
});

test("a slow eligibility check cannot start a request that would outlive its lease", async () => {
  const t = setup();
  const send = vi.fn<typeof fetch>();
  const trace = gateUsaTrace(ctx(t), send, Date.now(), async () => {
    vi.advanceTimersByTime(16_000);
    return true;
  });
  await expect(trace(url)).rejects.toThrow(/Too little time/);
  expect(send).not.toHaveBeenCalled();
});

test("a failed release cannot erase a paid response or cause another submission", async () => {
  const runMutation = vi.fn()
    .mockResolvedValueOnce({ token: Date.now() + USA_TRACE_TIMEOUT_MS + 15_000 })
    .mockRejectedValueOnce(Error("cleanup unavailable"));
  const send = vi.fn<typeof fetch>(async () => Response.json({ found: false }));
  const trace = gateUsaTrace({ runMutation }, send, Date.now(), current);
  expect(await (await trace(url)).json()).toEqual({ found: false });
  expect(runMutation).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenCalledTimes(1);
});
