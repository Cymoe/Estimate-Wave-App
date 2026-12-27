import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { issue, seal, unseal, sealReply, replyKey } from "./research-envelope.mjs";
import { researchRequest } from "./research-list.mjs";
import { runResearch } from "./research-runner.mjs";

const mode = "--prospect-gaps";
const scope = { company: "Webb Leads", trade: "roofing" };
const roster = { ...scope, offset: 0 };
const person = { name: "Alex Example", title: "President", source: "https://example.test/team" };
const email = { address: "office@example.test", kind: "company", source: "https://example.test/contact" };
const business = i => ({ business: "Example Air " + i, phone: String(4325550100 + i) });
const edits = [
  { ...business(0), person },
  { ...business(1), email },
  { ...business(2), person, email: { ...email, address: "alex@example.test", kind: "direct" } },
];
const args = { ...scope, edits };
const preview = { ...args, apply: false };
const save = { ...args, apply: true };
const verified = { rows: edits.map(e => ({ phone: e.phone, status: "verified" })) };
const mixed = { rows: edits.map((e, i) => ({ phone: e.phone, status: ["ready", "verified", "conflict"][i] })) };
const row = { ...business(0), missingName: true, missingEmail: false };
const page = { rows: [{ ...row, city: "Midland", website: "http://example.test" }], next: null, skipped: 1 };
const read = "prospects:contactRoster";
const check = "prospects:checkContactGaps";
const apply = "prospects:applyContactGaps";
const guide = { ...args, trade: "commercial hvac",
  edits: edits.map(e => ({ business: e.business, phone: e.phone, person: { ...person, source: "call-guide" } })) };

test("sealed roster, dry run and verified save each call only the expected operations", async () => {
  const first = { rows: Array.from({ length: 19 }, (_, i) => ({ ...row, ...business(i) })), next: 20, skipped: 1 };
  const last = { ...roster, offset: 500, trade: "commercial hvac" };
  const ten = { ...args, edits: Array.from({ length: 10 }, (_, i) => ({ ...business(i), email })) };
  for (const [input, expected, result] of [
    [roster, [[read, roster]], first],
    [last, [[read, last]], page],
    [roster, [[read, roster]], { rows: [], skipped: 0, next: null }],
    [preview, [[check, args]], mixed],
    [save, [[apply, args], [check, args]], verified],
    [{ ...guide, apply: false }, [[check, guide]], mixed],
    [{ ...guide, apply: true }, [[apply, guide], [check, guide]], verified],
    [{ ...ten, apply: false }, [[check, ten]], { rows: ten.edits.map(e => ({ phone: e.phone, status: "ready" })) }],
  ]) {
    const calls = [];
    const notices = [];
    const output = await researchRequest(input, mode, async envelope => {
      const notice = "Research " + await runResearch("mock", envelope, (name, data) => {
        calls.push([name, data]);
        return name === apply ? { checked: edits.length } : result;
      });
      notices.push(envelope, notice);
      return notice;
    });
    assert.deepEqual(calls, expected);
    assert.deepEqual(JSON.parse(output), result);
    assert.match(notices.at(-1), /^Research sealed [A-Za-z0-9_-]+$/);
    assert.doesNotMatch(notices.join(" "), /Example Air|Alex Example|43255501|Webb Leads|President|example\.test|Midland/);
  }
});

test("malformed edits, mixed modes and missing or unusable reply keys never reach the backend", async () => {
  const key = await issue("mock");
  const replyTo = (await replyKey()).recipient;
  let sends = 0;
  const invoke = () => { sends++; };
  const one = patch => ({ ...save, edits: [{ ...business(0), ...patch }] });
  for (const bad of [
    { ...roster, offset: -1 }, { ...roster, offset: 501 }, { ...roster, offset: "0" }, { ...roster, offset: 0.5 },
    { ...roster, company: "Other" }, { ...roster, trade: "HVAC" }, { ...roster, apply: false }, { ...roster, edits },
    { ...save, company: "Other" }, { ...save, trade: "solar" }, { ...save, offset: 0 }, args, { ...save, apply: 1 },
    { ...save, edits: guide.edits },
    { ...guide, apply: true, edits: [{ ...guide.edits[0], email }] },
    { ...guide, apply: true, edits: [{ ...business(0), email: { ...email, source: "call-guide" } }] },
    { ...save, edits: [] }, { ...save, edits: [edits[0], edits[0]] },
    { ...save, edits: Array.from({ length: 11 }, (_, i) => ({ ...business(i), person })) },
    one({}), one({ person: null }), one({ email, phone: 4325550100 }), one({ email, phone: "43255x0100" }),
    one({ person, business: " " }), one({ person, business: "x".repeat(161) }), one({ person, note: "extra" }),
    ...[{ name: "Owner" }, { name: "A " + "b".repeat(69) }, { title: "x".repeat(61) }, { title: "VP\nSales" },
      { source: "http://example.test" }, { source: "https://user@example.test" }, { extra: false },
    ].map(patch => one({ person: { ...person, ...patch } })),
    ...[{ address: "missing@" }, { address: "a@test..co" }, { address: "a".repeat(250) + "@test.co" }, { kind: "free" }, { approved: true },
      { source: "https://example.test/a b" }, { source: "https://example.test/" + "x".repeat(400) }, { source: "javascript:x" },
    ].map(patch => one({ email: { ...email, ...patch } })),
  ]) {
    await assert.rejects(researchRequest(bad, mode, invoke));
    await assert.rejects(runResearch("mock", await seal(key, { prospectGaps: bad, replyTo }), invoke));
  }
  for (const more of [
    {}, { replyTo: {} }, { replyTo: { ...replyTo, x: "invalid" } }, { replyTo: { ...replyTo, extra: true } },
    { replyTo, attach: false }, { replyTo, weeklyMode: "--weekly-due" }, { replyTo, prospectList: {} },
    { replyTo, prospectActivity: {} }, { replyTo, prospectContacts: {} }, { replyTo, extra: true },
  ]) {
    await assert.rejects(runResearch("mock", await seal(key, { prospectGaps: save, ...more }), invoke));
  }
  assert.equal(sends, 0);
});

test("both ends reject bogus roster data, unrequested details and invalid page boundaries", async () => {
  const key = await issue("mock");
  const replyTo = (await replyKey()).recipient;
  const request = await seal(key, { prospectGaps: roster, replyTo });
  const packet = value => Buffer.from(value).toString("base64url");
  const invalid = patch => ({ ...page, rows: [{ ...row, ...patch }] });
  for (const bad of [
    { ...page, next: 0 }, { ...page, next: 21 }, { ...page, skipped: -1 }, { ...page, skipped: 20 },
    { ...page, rows: [row, row] }, { rows: [row], skipped: 0 }, { ...page, note: "extra" },
    { ...page, rows: Array.from({ length: 21 }, (_, i) => ({ ...row, ...business(i) })) },
    invalid({ phone: "wrong" }), invalid({ email: email.address }), invalid({ name: person.name }),
    invalid({ missingEmail: "no" }), invalid({ missingName: null }), invalid({ website: "file:///path" }),
    invalid({ city: "x".repeat(121) }), invalid({ website: "https://example.test/" + "x".repeat(500) }),
  ]) {
    await assert.rejects(runResearch("mock", request, () => bad));
    await assert.rejects(researchRequest(roster, mode, async envelope => {
      if (!envelope) return "Research key " + packet(JSON.stringify(key));
      const sealed = await unseal("mock", envelope);
      return "Research sealed " + packet(await sealReply(sealed.replyTo, bad));
    }));
  }
});

test("writes require exact acknowledgement and a full ordered verified readback", async () => {
  const key = await issue("mock");
  const replyTo = (await replyKey()).recipient;
  const request = await seal(key, { prospectGaps: save, replyTo });
  for (const bad of [null, {}, { checked: 1 }, { checked: "3" }, { checked: 3, extra: true }]) {
    await assert.rejects(runResearch("mock", request, name => name === apply ? bad : verified));
  }
  for (const bad of [
    mixed, { rows: verified.rows.slice(1) }, { rows: [...verified.rows].reverse() },
    { rows: verified.rows.map(row => ({ ...row, note: "extra" })) }, { ...verified, extra: true },
  ]) {
    await assert.rejects(runResearch("mock", request, name => name === apply ? { checked: 3 } : bad));
  }
});

test("neither roster nor contact edits may use public pipes", () => {
  for (const input of [roster, save]) {
    const run = spawnSync(process.execPath, [fileURLToPath(new URL("./research-list.mjs", import.meta.url)), mode],
      { input: JSON.stringify(input), encoding: "utf8", env: { PATH: "" } });
    assert.equal(run.status, 1);
    assert.equal(run.stdout, "");
    assert.doesNotMatch(run.stderr, /43255501|Webb Leads|Example|example\.test/);
  }
});
