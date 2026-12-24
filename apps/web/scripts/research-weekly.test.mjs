import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { issue, seal, replyKey, sealReply } from "./research-envelope.mjs";
import { researchRequest } from "./research-list.mjs";
import { runResearch } from "./research-runner.mjs";

const owner = { company: "Private company", sender: "owner@example.test" };
const weekly = { date: "2026-12-28", revision: 1 };
const scout = { prompt: "Rental homes", criteria: "Active", offer: "Painting" };
const brief = { title: "Weekly list", county: "North", weekly, scout };
const prospects = [{ Prospect: "Example LLC", Email: "info@example.test", Subject: "Painting", Body: "Hello\nthere", Fit: "Rental business", Source: "https://example.test" }];
const draft = { ...owner, ...brief, prospects };
const registration = { ...owner, sourceTitle: "Rental list", target: 25, active: true };
const receipt = { members: 1, drafts: 1, scheduled: 0 };

// No gh, network, dependencies on credentials or live backend.
function offline(invoke, notes = []) {
  return async envelope => {
    if (envelope) assert.ok(!envelope.includes(owner.sender));
    const result = "Research " + await runResearch("mock", envelope, invoke);
    notes.push(result);
    return result;
  };
}

test("a due or paused response crosses both public hops encrypted", async () => {
  for (const value of [
    { due: true, ...brief, target: 25, exclude: ["Private operator"], domains: ["example.test"], truncated: false },
    { due: false, reason: "Private reason" },
  ]) {
    const notes = [];
    const send = offline((name, input) => {
      assert.equal(name, "weeklyDue");
      assert.deepEqual(input, owner);
      return value;
    }, notes);
    assert.deepEqual(JSON.parse(await researchRequest(owner, "--weekly-due", send)), value);
    assert.equal(notes.length, 2);
    assert.ok(notes[1].startsWith("Research sealed "));
    assert.match(notes[1], /^Research sealed [A-Za-z0-9_-]+$/);
    const receipt = JSON.parse(Buffer.from(notes[1].slice("Research sealed ".length), "base64url").toString("utf8"));
    assert.deepEqual(Object.keys(receipt).sort(), ["ciphertext", "iv", "protected", "tag"]);
    assert.doesNotMatch(notes[1], /[.\r\n]/);
    assert.doesNotMatch(notes.join(" "), /Private|example\.test|Rental homes/);
  }
});

test("only the requesting client can open the bounded due result", async () => {
  const caller = await replyKey();
  assert.ok(!Object.hasOwn(caller.recipient, "d"));
  const sealed = await sealReply(caller.recipient, { due: false, reason: "a".repeat(22000) });
  assert.ok(sealed.length < 32000);
  await assert.rejects((await replyKey()).open(sealed));
  await assert.rejects(sealReply(caller.recipient, { long: "x".repeat(22528) }));
  await assert.rejects(researchRequest(owner, "--weekly-due",
    offline(() => ({ due: false, reason: "paused", privateField: "forbidden" }))));
});

test("a large history uses one bounded encrypted status receipt without a file download", async () => {
  const value = { due: true, ...brief, target: 25,
    exclude: Array.from({ length: 250 }, (_, i) => "Private operator " + i + "a".repeat(56)), truncated: true };
  const notes = [];
  const send = offline(() => value, notes);
  assert.deepEqual(JSON.parse(await researchRequest(owner, "--weekly-due", send)), value);
  assert.ok(notes[1].length < 43000);
  assert.doesNotMatch(notes[1], /Private operator|example|Rental homes|[.\r\n]/);
});

test("missing, partial or unexpected reply fields cannot confirm a run", async () => {
  const pair = await replyKey();
  const value = { due: false, reason: "outside window" };
  const receipt = await sealReply(pair.recipient, value);
  assert.deepEqual(await pair.open(receipt), value);
  for (const invalid of ["***", "", receipt.slice(0, -2), JSON.stringify(value),
    JSON.stringify({ ...JSON.parse(receipt), other: "field" })]) {
    await assert.rejects(pair.open(invalid));
  }
});

test("key and reply use the same notice framing, and a redacted field cannot confirm a check", async () => {
  const result = { due: false, reason: "outside window" };
  const send = offline(() => result);
  const channel = async envelope => {
    const notice = await send(envelope);
    assert.match(notice, /^Research (key|sealed) [A-Za-z0-9_-]+$/);
    return notice;
  };
  assert.deepEqual(JSON.parse(await researchRequest(owner, "--weekly-due", channel)), result);
  for (const broken of ["***", '{"protected":"***"}', "x".repeat(43001)]) {
    await assert.rejects(researchRequest(owner, "--weekly-due",
      env => env ? "Research sealed " + broken : channel(env)));
  }
});

test("registration and no-results acknowledgments are checked", async () => {
  for (const [mode, input, expected, result] of [
    ["--weekly-register", registration, "registerWeekly", { registered: true }],
    ["--weekly-empty", { ...owner, weekly }, "emptyWeekly", { empty: true }],
  ]) {
    const reply = await researchRequest(input, mode, offline((name, body) => {
      assert.equal(name, expected);
      assert.deepEqual(body, input);
      return result;
    }));
    assert.match(reply, /^Research weekly (registered|empty verified, zero scheduled)$/);
    await assert.rejects(researchRequest(input, mode, offline(() => ({}))));
  }
});

test("weekly save and exact retry both require verified unscheduled draft counts", async () => {
  for (const state of ["created", "existing"]) {
    const calls = [];
    const send = offline((name, input) => {
      calls.push(name);
      const { csv, ...other } = input;
      assert.match(csv, /"Hello\nthere"/);
      assert.deepEqual(other, { ...owner, ...brief });
      return calls.length === 1 ? { state } : receipt;
    });
    assert.equal(await researchRequest(draft, "--weekly-save", send),
      "Research " + state + " 1 drafts verified, zero scheduled");
    assert.deepEqual(calls, ["createWeeklyResearchList", "verifyWeeklyResearchList"]);
  }
  for (const changed of [{ scheduled: 1 }, { drafts: 2 }, { drafts: 26, members: 26 }]) {
    await assert.rejects(researchRequest(draft, "--weekly-save",
      offline(name => name.startsWith("create") ? { state: "created" } : { ...receipt, ...changed })));
  }
});

test("reject unknown modes, mixed operations, unrequested fields and invalid sizes", async () => {
  let calls = 0;
  const noCalls = () => { calls++; throw Error(); };
  for (const [mode, input] of [
    ["--weekly-save", { ...draft, edits: [] }],
    ["--weekly-save", { ...draft, weekly: { ...weekly, revision: 0 } }],
    ["--weekly-save", { ...draft, prospects: Array(26).fill(prospects[0]) }],
    ["--weekly-save", { ...draft, prospects: Array(25).fill({ ...prospects[0], Body: "x".repeat(3000) }) }],
    ["--weekly-due", { ...owner, replyTo: {} }],
    ["--weekly-register", { ...registration, target: 26 }],
    ["--weekly-other", owner],
    ["--scout", draft],
  ]) await assert.rejects(researchRequest(input, mode, noCalls));
  for (const mixed of [
    { weeklyMode: "--weekly-save", ...draft, attach: true },
    { weeklyMode: "--weekly-due", ...owner },
    { weeklyMode: "--weekly-empty", ...owner, weekly, editCsv: "unexpected" },
    { weeklyMode: "other", ...owner, weekly },
    { ...owner, weekly },
  ]) {
    const sealed = await seal(await issue("mock"), mixed);
    await assert.rejects(runResearch("mock", sealed, noCalls));
  }
  assert.equal(calls, 0);
});

test("previously supported single list and attachment modes remain compatible", async () => {
  const base = { ...owner, prospects, county: brief.county, title: brief.title };
  const edits = [{ Prospect: "Example LLC", Email: "info@example.test", Subject: "Update", Body: "Edited" }];
  for (const [mode, input, expected, state] of [
    [undefined, base, "createResearchList", "created"],
    ["--scout", { ...base, scout }, "createResearchList", "created"],
    ["--edit-drafts", { ...base, edits }, "editResearchDrafts", "edited"],
    ["--attach-scout", { ...base, scout, edits }, "attachScout", "attached"],
  ]) {
    const calls = [];
    const send = offline(name => {
      calls.push(name);
      return calls.length === 1 ? { state } : receipt;
    });
    await researchRequest(input, mode, send);
    assert.deepEqual(calls, [expected, "verifyResearchList"]);
  }
});

test("weekly due refuses pipes and never prints private data on failure", () => {
  const result = spawnSync(process.execPath,
    [fileURLToPath(new URL("./research-list.mjs", import.meta.url)), "--weekly-due"],
    { env: { PATH: "" }, input: JSON.stringify(owner), encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /^Research request unconfirmed/);
  assert.doesNotMatch(result.stderr, /Private|owner@example/);
});
