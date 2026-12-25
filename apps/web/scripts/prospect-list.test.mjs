import test from "node:test";
import assert from "node:assert/strict";
import { researchRequest } from "./research-list.mjs";
import { runResearch } from "./research-runner.mjs";

const raw = { company: "Webb Leads", csv: "Company,Phone\nPrivate Roofing,4325550101" };
/** Both ends of the public channel, keeping everything that crosses it. */
const channel = (invoke, seen = []) => async (envelope = "") => {
  const notice = "Research " + (await runResearch("secret", envelope, invoke));
  seen.push(envelope, notice);
  return notice;
};

test("a call list crosses sealed, goes only to Prospects and is read back", async () => {
  const calls = [], seen = [];
  const invoke = (name, input) => {
    calls.push([name, input]);
    return name === "prospects:loadList" ? { state: "created" } : { rows: 1, here: 1 };
  };
  assert.equal(await researchRequest(raw, "--prospects", channel(invoke, seen)), "Research prospects created 1 of 1 verified");
  assert.deepEqual(calls.map(c => c[0]), ["prospects:loadList", "prospects:verifyList"]);
  assert.equal(calls[0][1].csv, raw.csv);
  assert(!seen.join().includes("Private Roofing"));
  assert(!seen.join().includes("4325550101"));
});

test("a failed readback, extra fields and oversized lists are refused", async () => {
  const none = name => name === "prospects:loadList" ? { state: "created" } : { rows: 1, here: 0 };
  await assert.rejects(researchRequest(raw, "--prospects", channel(none)));
  await assert.rejects(researchRequest({ ...raw, sender: "x" }, "--prospects", channel(none)));
  await assert.rejects(researchRequest({ ...raw, csv: "x".repeat(44000) }, "--prospects", channel(none)));
});
