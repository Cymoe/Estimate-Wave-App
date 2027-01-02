import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { issue, seal, replyKey } from "./research-envelope.mjs";
import { researchRequest } from "./research-list.mjs";
import { runResearch } from "./research-runner.mjs";
import { setInboxPin, validateInboxResult } from "./research-inbox.mjs";

const scope = { company: "Sample Office", listId: "v".repeat(32) };
const input = { ...scope, apply: true };
const org = "j".repeat(32);
const status = { organizationId: org, enabled: false, threads: 4, drafts: 3 };
const mode = "--inbox-review";

async function request(raw, read, write = assert.fail) {
  return JSON.parse(await researchRequest(raw, mode, async envelope => {
    const output = await runResearch("mock", envelope, (name, args) => {
      assert.equal(name, "inbox:reviewSetup");
      assert.deepEqual(args, scope);
      return read();
    }, { pinInbox: write, wait: async () => {} });
    for (const value of [scope.company, scope.listId, org]) {
      assert.equal((envelope || "").includes(value) || output.includes(value), false);
    }
    return "Research " + output;
  }));
}

test("check-only and existing pins never write and receipts exclude organization IDs", async () => {
  for (const enabled of [true, false]) {
    const result = await request({ ...input, apply: enabled }, () => ({ ...status, enabled }));
    assert.deepEqual(result, { enabled, threads: 4, drafts: 3, verified: true });
  }
});

test("refusals return only sealed reasons and invalid results cannot set a pin", async () => {
  for (const blocked of ["account", "list", "line", "scope", "row", "creator", "otherPin", "empty"]) {
    assert.deepEqual(await request(input, () => ({ blocked })), { blocked });
  }
  for (const bad of [
    { blocked: "private" }, { blocked: "scope", extra: true }, { ...status, enabled: 1 },
    { ...status, drafts: -1 }, { ...status, threads: 0 }, { ...status, organizationId: org + "\nOTHER=yes" },
    { ...status, extra: "private" },
  ]) await assert.rejects(request(input, () => bad));
  assert.throws(() => validateInboxResult(input, { ...status, verified: true }));
});

test("one write then read back the same scope, even if the first read is stale", async () => {
  const writes = [];
  let reads = 0;
  const result = await request(input, () => ({ ...status, enabled: ++reads === 3 }), id => writes.push(id));
  assert.deepEqual(writes, [org]);
  assert.equal(reads, 3);
  assert.deepEqual(result, { enabled: true, threads: 4, drafts: 3, verified: true });
});

test("unconfirmed write, changed pin or blocked verification never reports success or retries a write", async () => {
  for (const next of [status, { ...status, enabled: true, organizationId: "k".repeat(32) }, { blocked: "line" }, null]) {
    let writes = 0;
    await assert.rejects(request(input, () => writes ? next : status, () => {
      writes++;
      if (!next) throw Error();
    }));
    assert.equal(writes, 1);
  }
});

test("reject invalid inputs, extra modes and missing return keys before reading or writing", async () => {
  const key = await issue("mock");
  const replyTo = (await replyKey()).recipient;
  let calls = 0;
  const touch = () => calls++;
  for (const bad of [scope, { ...input, organizationId: org }, { ...input, apply: "true" },
    { ...input, company: " " }, { ...input, listId: "invalid" }]) {
    await assert.rejects(researchRequest(bad, mode, touch));
    await assert.rejects(runResearch("mock", await seal(key, { inboxReview: bad, replyTo }), touch));
  }
  for (const extra of [{}, { replyTo, attach: false }, { replyTo, weeklyMode: "test" }, { replyTo, other: true }]) {
    await assert.rejects(runResearch("mock", await seal(key, { inboxReview: input, ...extra }), touch));
  }
  assert.equal(calls, 0);
});

test("the private pin file is the sole update and is removed on both CLI success and failure", () => {
  for (const status of [0, 1]) {
    let file;
    const apply = () => setInboxPin(org, "mock", (_, args, options) => {
      file = args[3];
      assert.deepEqual(args, ["env", "set", "--from-file", file]);
      assert.equal(options.stdio, "ignore");
      assert.equal(statSync(dirname(file)).mode & 0o777, 0o700);
      assert.equal(statSync(file).mode & 0o777, 0o600);
      assert.equal(readFileSync(file, "utf8"), "OUTREACH_INBOX_ORG_ID=" + org + "\n");
      return { status };
    });
    if (status) assert.throws(apply);
    else apply();
    assert.equal(existsSync(dirname(file)), false);
  }
});
