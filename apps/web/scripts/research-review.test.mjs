import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { issue, seal } from "./research-envelope.mjs";
import { researchRequest } from "./research-list.mjs";
import { runResearch } from "./research-runner.mjs";

const mode = "--scout-review";
const source = "https://business.example.test/contact";
const phone = { number: "+14325550100", source, kind: "leasing" };
const alternate = { email: "manager@example.test", source };
const row = { name: "Private property", email: "leasing@example.test", phone, alternate, hold: "unsure" };
const input = { sender: "sender@example.test", company: "Private owner", title: "Review", rows: [row] };
const readback = { members: 1, drafts: 1, scheduled: 0 };

function offline(invoke) {
  return async envelope => {
    if (envelope) assert.doesNotMatch(envelope, /Private|example\.test|14325550100/);
    const notice = "Research " + await runResearch("mock", envelope, invoke);
    assert.doesNotMatch(notice, /Private|example\.test|14325550100/);
    return notice;
  };
}

test("review dispatch and retry use only the two review functions with unmodified evidence", async () => {
  for (const state of ["started", "existing"]) {
    const calls = [];
    const send = offline((name, data) => {
      calls.push(name);
      assert.deepEqual(data, input);
      return calls.length === 1 ? { state } : readback;
    });
    assert.equal(await researchRequest(input, mode, send), "Research review requested for 1 drafts, zero scheduled");
    assert.deepEqual(calls, ["requestScoutReview", "verifyScoutReview"]);
  }
});

test("both ends reject invalid review evidence, mixed operations and caller-asserted verification", async () => {
  let calls = 0;
  const denied = () => { calls++; throw Error(); };
  const replace = change => ({ ...input, rows: [{ ...row, ...change }] });
  const key = await issue("mock");
  for (const bad of [
    { ...input, rows: [] }, { ...input, rows: Array(101).fill(row) },
    { ...input, rows: Array.from({ length: 100 }, (_, i) => ({ name: "屋".repeat(180), email: i + "@example.test" })) },
    { ...input, edits: [] }, { ...input, weeklyMode: "--weekly-save" },
    { ...input, replyTo: {} }, { ...input, attach: false }, { ...input, csv: "other" },
    { ...input, rows: [row, { name: "Duplicate", email: "MANAGER@example.test" }] },
    { ...input, title: "" }, { ...input, sender: "invalid" },
    replace({ name: " " }), replace({ email: "bad address@example.test" }),
    replace({ hold: "valid" }), replace({ verified: true }), replace({ rank: 1 }),
    replace({ personal: "never" }), replace({ phone: { ...phone, kind: "personal" } }),
    replace({ phone: { ...phone, number: "+123" } }),
    replace({ phone: { ...phone, source: "file:///tmp/example" } }),
    replace({ phone: { ...phone, source: "https://private.internal" } }),
    replace({ phone: { ...phone, private: false } }),
    replace({ alternate: { email: alternate.email } }),
    replace({ alternate: { ...alternate, source: "https://user:password@example.test" } }),
    replace({ alternate: { ...alternate, verified: true } }),
  ]) {
    await assert.rejects(researchRequest(bad, mode, denied));
    await assert.rejects(runResearch("mock", await seal(key, { ...bad, reviewMode: mode }), denied));
  }
  await assert.rejects(runResearch("mock", await seal(key, input), denied));
  await assert.rejects(runResearch("mock", await seal(key, { ...input, reviewMode: "other" }), denied));
  await assert.rejects(researchRequest(input, "--scout", denied));
  assert.equal(calls, 0);
});

test("readback must match the request and show no scheduled drafts", async () => {
  for (const receipt of [{ members: 2, drafts: 2 }, { members: "1" }, { drafts: 0 }, { scheduled: 1 }, { scheduled: null }]) {
    await assert.rejects(researchRequest(input, mode, offline(name =>
      name === "requestScoutReview" ? { state: "started" } : { ...readback, ...receipt })));
  }
  await assert.rejects(researchRequest(input, mode, offline(() => ({ state: "created" }))));
  const send = offline(() => { throw Error(); });
  for (const bad of ["Research existing 1 drafts verified, zero scheduled",
    "Research review requested for 2 drafts, zero scheduled",
    "Research review requested for 1 drafts, zero scheduled\nextra"]) {
    await assert.rejects(researchRequest(input, mode, env => env ? bad : send()));
  }
});

test("a review accepts 100 bare recipient rows without phone or alternate data", async () => {
  const rows = Array.from({ length: 100 }, (_, i) => ({ name: "Property " + i, email: i + "@example.test" }));
  const send = offline(name => name === "requestScoutReview"
    ? { state: "started" } : { members: 100, drafts: 100, scheduled: 0 });
  assert.equal(await researchRequest({ ...input, rows }, mode, send),
    "Research review requested for 100 drafts, zero scheduled");
});

test("review CLI fails closed on piped input and discloses no data", () => {
  const result = spawnSync(process.execPath,
    [fileURLToPath(new URL("./research-list.mjs", import.meta.url)), mode],
    { env: { PATH: "" }, input: JSON.stringify(input), encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /^Research request unconfirmed/);
  assert.doesNotMatch(result.stderr, /Private|example\.test|14325550100/);
});
