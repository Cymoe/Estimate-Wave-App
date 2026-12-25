import { expect, test, vi } from "vitest";
import { TREG_ALL, readLimit, tregTurns } from "./lib/tregLimits";

const url = (route: string) => `https://treg.to/call/${route}:free`;
const slow = (code: string, seconds?: number) => () => Response.json({ code, ...(seconds !== undefined && { retry_after_s: seconds }) }, { status: 429 });

function turns(reply: (route: string) => Response, startedAt = Date.now(), known: Record<string, number> = {}) {
  const asked: string[] = [];
  const waits: number[] = [];
  const pause = vi.fn(async () => {});
  const { send, limited } = tregTurns(async u => {
    const route = /call\/([a-z.-]+)/.exec(String(u))![1];
    asked.push(route);
    return reply(route);
  }, { startedAt, turn: async () => 0, paused: async () => known, pause, sleep: async ms => { waits.push(ms); } });
  return { ask: async (route: string) => (await send(url(route), {})).status, asked, waits, pause, limited };
}

test("a busy tool is asked again at most twice, then only this lookup goes on without it", async () => {
  const { ask, asked, waits, pause, limited } = turns(slow("share_busy", 2));
  expect(await ask("treg.people.search")).toBe(429);
  expect(asked).toHaveLength(3);
  expect(waits.every(ms => ms >= 2_000 && ms <= 2_500)).toBe(true);
  expect(await ask("treg.people.search")).toBe(429);
  expect(asked).toHaveLength(3);
  expect(limited()).toBe(true);
  expect((pause.mock.calls as unknown[][])[0][2]).toBeLessThanOrEqual(Date.now());
});

test("one tool used up leaves the others running, and a team limit stops them all", async () => {
  const one = turns(r => r === "treg.people.search" ? slow("trial_allowance_reached", 3_600)() : Response.json({}));
  expect(await one.ask("treg.people.search")).toBe(429);
  expect(await one.ask("treg.companies.search")).toBe(200);
  expect(one.waits).toEqual([]);
  const team = turns(slow("member_spend_cap_reached", 3_600));
  await team.ask("treg.people.search");
  await team.ask("treg.companies.search");
  expect(team.asked).toHaveLength(1);
  expect((team.pause.mock.calls as unknown[][])[0][0]).toBe(TREG_ALL);
});

test("a tool another lookup found used up is not asked, and a website finder alone is not a missed turn", async () => {
  const { ask, asked, limited } = turns(() => Response.json({}), Date.now(), { "treg:hunter.domain-finder": Date.now() + 60_000 });
  expect(await ask("hunter.domain-finder")).toBe(429);
  expect(asked).toEqual([]);
  expect(limited()).toBe(false);
});

test("a lookup that has run long does not wait again", async () => {
  const { ask, asked, waits } = turns(slow("share_busy", 5), Date.now() - 118_000);
  await ask("treg.people.search");
  expect(asked).toHaveLength(1);
  expect(waits).toEqual([]);
});

test("the wait is read from the header, the reply or the reset time, and unknown reasons are never kept", async () => {
  const now = Date.parse("2026-12-25T20:00:00Z");
  expect(await readLimit(new Response("", { status: 429, headers: { "Retry-After": "4" } }), now)).toEqual({ reason: "unknown", team: false, waitMs: 4_000 });
  expect(await readLimit(Response.json({ code: "trial_allowance_reached", resets_at: "2026-12-26T00:00:00Z" }), now)).toMatchObject({ reason: "trial_allowance_reached", waitMs: 4 * 3_600_000 });
  expect(await readLimit(Response.json({ message: "Dana Reyes" }), now)).toEqual({ reason: "unknown", team: false });
});
