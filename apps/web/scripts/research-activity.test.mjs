import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { issue, seal, replyKey } from "./research-envelope.mjs";
import { researchRequest } from "./research-list.mjs";
import { runResearch } from "./research-runner.mjs";

const mode = "--prospect-activity";
const input = { company: "Webb Leads", phones: ["4325550100", "4325550101"] };
const date = "2026-10-01";
const rows = [
  { company: "Example HVAC", phone: input.phones[0], status: "to_call", attempts: 1, outcome: "voicemail", outreachBrief: true },
  { phone: input.phones[1], status: "absent", attempts: 0 },
];
const callbacks = [{ phone: "4325550123", company: "Example Chillers", callbackAt: date + "T18:00:00.000Z" }];
const receipt = { date, rows, callbacks };

test("a daily check uses only the fixed read operation and leaves no company or activity details in public notices", async () => {
  const seen = [];
  const calls = [];
  const result = await researchRequest(input, mode, async envelope => {
    const response = "Research " + await runResearch("mock", envelope, (name, args) => {
      calls.push([name, args]);
      return receipt;
    });
    seen.push(envelope, response);
    return response;
  });
  assert.deepEqual(calls, [["prospects:dailyActivity", input]]);
  assert.deepEqual(JSON.parse(result), receipt);
  assert.doesNotMatch(seen.join(" "), /Example|43255501|Webb Leads|voicemail/);
  assert.match(seen.at(-1), /^Research sealed [A-Za-z0-9_-]+$/);
});

test("reject foreign companies, extra fields, mixed modes, noncanonical or duplicate phones before any operation", async () => {
  let calls = 0;
  const invoke = () => { calls++; };
  const key = await issue("mock");
  const replyTo = (await replyKey()).recipient;
  for (const bad of [
    { ...input, company: "Different" }, { ...input, extra: true }, { ...input, phones: ["+14325550100"] },
    { ...input, phones: Array(2).fill(input.phones[0]) },
    { ...input, phones: Array.from({ length: 11 }, (_, i) => String(4325550100 + i)) },
  ]) {
    await assert.rejects(researchRequest(bad, mode, invoke));
    await assert.rejects(runResearch("mock", await seal(key, { prospectActivity: bad, replyTo }), invoke));
  }
  for (const extra of [{}, { replyTo, attach: false }, { replyTo, weeklyMode: "--weekly-due" }, { replyTo, prospectList: input }]) {
    await assert.rejects(runResearch("mock", await seal(key, { prospectActivity: input, ...extra }), invoke));
  }
  assert.equal(calls, 0);
});

test("a partial or out-of-order result, unexpected field or invalid count cannot masquerade as a check-in", async () => {
  for (const bad of [
    { ...receipt, date: "2026-02-31" }, { ...receipt, rows: [rows[0]] }, { ...receipt, rows: [...rows].reverse() },
    { ...receipt, rows: [{ ...rows[0], attempts: 0 }, rows[1]] },
    { ...receipt, rows: [rows[0], { ...rows[1], note: "private" }] },
    { ...receipt, rows: [{ ...rows[0], outreachBrief: "private" }, rows[1]] },
    { ...receipt, rows: [rows[0], { ...rows[1], outreachBrief: true }] },
    { ...receipt, callbacks: [{ ...callbacks[0], detail: "private" }] },
  ]) {
    await assert.rejects(researchRequest(input, mode, async e => "Research " + await runResearch("mock", e, () => bad)));
  }
});

test("refuse activity on an unprotected pipe", () => {
  const run = spawnSync(process.execPath, [fileURLToPath(new URL("./research-list.mjs", import.meta.url)), mode],
    { input: JSON.stringify(input), encoding: "utf8", env: { PATH: "" } });
  assert.equal(run.status, 1);
  assert.equal(run.stdout, "");
  assert.doesNotMatch(run.stderr, /43255501|Webb Leads/);
});
