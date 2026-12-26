import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { issue, seal, unseal, sealReply, replyKey } from "./research-envelope.mjs";
import { researchRequest } from "./research-list.mjs";
import { runResearch } from "./research-runner.mjs";

const mode = "--prospect-contacts";
const edits = [
  { business: "Example HVAC", phone: "4325550100", expectedRole: "Sales manager", name: "Alex Example", title: "President" },
  { business: "Example Air", phone: "4325550101", expectedRole: "Service director", name: "Taylor Sample", title: "Owner" },
];
const input = { company: "Webb Leads", apply: false, edits };
const save = { ...input, apply: true };
const args = { company: input.company, edits };
const rows = edits.map(e => ({ phone: e.phone, status: "verified", ask: e.name + ", " + e.title }));
const ready = { phone: edits[0].phone, status: "ready", ask: edits[0].expectedRole };
const conflict = { phone: edits[1].phone, status: "conflict" };
const check = "prospects:checkSuggestions";
const apply = "prospects:applySuggestions";

test("sealed checks never write, saves verify by readback, and public notices reveal no contact data", async () => {
  for (const [request, expected, result] of [
    [input, [[check, args]], { rows: [ready, conflict] }],
    [input, [[check, args]], { rows: [rows[0], { ...conflict, ask: "Other role" }] }],
    [save, [[apply, args], [check, args]], { rows }],
  ]) {
    const calls = [];
    const notices = [];
    const output = await researchRequest(request, mode, async envelope => {
      const response = "Research " + await runResearch("mock", envelope, (name, data) => {
        calls.push([name, data]);
        return name === apply ? { checked: edits.length } : result;
      });
      notices.push(envelope, response);
      return response;
    });
    assert.deepEqual(calls, expected);
    assert.deepEqual(JSON.parse(output), result);
    assert.match(notices.at(-1), /^Research sealed [A-Za-z0-9_-]+$/);
    assert.doesNotMatch(notices.join(" "), /Example|Taylor|43255501|Webb Leads|President|Sales manager/);
  }
});

test("invalid contact requests and mixed operations fail before any dispatch or backend call", async () => {
  const key = await issue("mock");
  const replyTo = (await replyKey()).recipient;
  let count = 0;
  const invoke = () => { count++; };
  const one = patch => ({ ...save, edits: [{ ...edits[0], ...patch }] });
  for (const bad of [
    { ...save, company: "Other" }, { ...save, apply: "true" }, { company: save.company, edits },
    { ...save, attach: false }, { ...save, edits: [] }, { ...save, edits: [edits[0], edits[0]] },
    { ...save, edits: Array.from({ length: 8 }, (_, i) => ({ ...edits[0], phone: String(4325550100 + i) })) },
    one({ extra: false }), one({ phone: 4325550100 }), one({ phone: "+14325550100" }),
    one({ title: " " }), one({ name: " Alex" }), one({ expectedRole: "Director\nSales" }),
    one({ title: "VP\u007fSales" }), one({ business: "A\u2028B" }), one({ name: null }),
    one({ business: "A".repeat(161) }), one({ expectedRole: "A".repeat(101) }),
    one({ name: "A " + "A".repeat(69) }), one({ title: "A".repeat(61) }),
    one({ name: "A " + "A".repeat(68), title: "B".repeat(49) }),
    one({ name: "Owner" }), one({ title: "VP. Private instructions" }), one({ business: "X\u202eY" }),
  ]) {
    await assert.rejects(researchRequest(bad, mode, invoke));
    await assert.rejects(runResearch("mock", await seal(key, { prospectContacts: bad, replyTo }), invoke));
  }
  for (const more of [
    {}, { replyTo: {} }, { replyTo: { ...replyTo, x: "invalid" } }, { replyTo: { ...replyTo, other: true } },
    { replyTo, attach: false }, { replyTo, weeklyMode: "--weekly-due" }, { replyTo, prospectList: {} },
    { replyTo, prospectActivity: {} }, { replyTo, other: true },
  ]) {
    await assert.rejects(runResearch("mock", await seal(key, { prospectContacts: save, ...more }), invoke));
  }
  assert.equal(count, 0);
});

test("no incomplete acknowledgement, unexpected fields or mismatched readback can confirm a save", async () => {
  const key = await issue("mock");
  const replyTo = (await replyKey()).recipient;
  const request = await seal(key, { prospectContacts: save, replyTo });
  for (const bad of [null, {}, { checked: 1 }, { checked: "2" }, { checked: 2, extra: true }]) {
    await assert.rejects(runResearch("mock", request, name => name === apply ? bad : { rows }));
  }
  const first = patch => ({ rows: [{ ...rows[0], ...patch }, rows[1]] });
  for (const bad of [
    { rows: [ready, rows[1]] }, { rows: [rows[0], conflict] }, { rows: [...rows].reverse() },
    { rows: [rows[0]] }, { rows, other: false }, first({ note: "private" }), first({ ask: edits[0].name }),
    first({ ask: rows[1].ask }), first({ status: "unknown" }),
  ]) {
    await assert.rejects(runResearch("mock", request, name => name === apply ? { checked: 2 } : bad));
  }
});

test("a check rejects missing or malformed suggestions, and the client independently verifies sealed results", async () => {
  const key = await issue("mock");
  const replyTo = (await replyKey()).recipient;
  const request = await seal(key, { prospectContacts: input, replyTo });
  for (const ask of [undefined, null, " ", "x".repeat(121), "Sales\rManager"]) {
    const bad = { rows: [{ ...ready, ask }, conflict] };
    await assert.rejects(runResearch("mock", request, () => bad));
  }
  const packet = value => Buffer.from(value).toString("base64url");
  await assert.rejects(researchRequest(save, mode, async envelope => {
    if (!envelope) return "Research key " + packet(JSON.stringify(key));
    const sealed = await unseal("mock", envelope);
    return "Research sealed " + packet(await sealReply(sealed.replyTo, { rows: [ready, conflict] }));
  }));
});

test("contact updates cannot use public pipes", () => {
  const run = spawnSync(process.execPath, [fileURLToPath(new URL("./research-list.mjs", import.meta.url)), mode],
    { input: JSON.stringify(save), encoding: "utf8", env: { PATH: "" } });
  assert.equal(run.status, 1);
  assert.equal(run.stdout, "");
  assert.doesNotMatch(run.stderr, /43255501|Webb Leads|Example/);
});
