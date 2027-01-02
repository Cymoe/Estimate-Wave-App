import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { brotliDecompressSync } from "node:zlib";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { countyImportId, countySteps, MAX_PARTS } from "./research-county.mjs";
import { researchRequest } from "./research-list.mjs";
import { runResearch } from "./research-runner.mjs";

const mode = "--county-list";
// Random owners, so it doesn't pack down to one part.
const csv = "Account,Owner,Property Address,Total Owed\n" + Array.from({ length: 3000 }, (_, i) => `R${i},PRIVATE ${randomBytes(12).toString("hex")},${i} SECRET ST,100`).join("\n");
const list = { csv, county: "Midland", kind: "tax_delinquent", source: "cad", name: "houses.csv" };
const check = { rows: 3000, matched: 2900, unclear: 10, warnings: [] };
const importId = countyImportId(list);

function app(statuses, started = { ok: true }) {
  const parts = new Map(), calls = [], seen = [];
  const invoke = (name, args) => {
    calls.push(name);
    if (name.startsWith("mcadSync:")) {
      assert.deepEqual(args, {});
      if (name === "mcadSync:agentStart" || name === "mcadSync:agentRetry") return started;
    }
    if (name === "recordFiles:agentPart") { parts.set(args.part, args.data); return { received: parts.size }; }
    if (name === "recordFiles:agentSave") { calls.push(args); return { saving: true }; }
    return statuses.length > 1 ? statuses.shift() : statuses[0];
  };
  const send = async envelope => {
    const response = "Research " + await runResearch("mock", envelope, invoke, { wait: async () => {} });
    seen.push(envelope ?? "", response);
    return response;
  };
  return { parts, calls, seen, send };
}

test("MCAD starts once and a slow sealed reply only polls the status, without importing or saving", async () => {
  const ready = {
    state: "ready", enabled: true, nextAt: "2027-04-01T12:12:00.000Z", lastChecked: "2027-01-01T15:00:00.000Z",
    year: 2025, fileDate: "2026-12-01", read: 10, matched: 8, excluded: 2, owing: 12, held: 3, cleared: 4, warnings: ["Review this file"],
  };
  const a = app([...Array(40).fill({ state: "checking", enabled: true }), ready]);
  assert.deepEqual(JSON.parse(await researchRequest({ step: "mcadStart" }, mode, a.send)), ready);
  assert.deepEqual(a.calls, ["mcadSync:agentStart", ...Array(41).fill("mcadSync:agentStatus")]);
  assert.doesNotMatch(a.seen.join(" "), /mcadStart|mcadStatus|Review this file|2027-04-01/);
});

test("MCAD status is read-only even when off or waiting for a retry", async () => {
  for (const state of ["off", "failed", "saved", "set_aside"]) {
    const expected = { state, enabled: state !== "off", ...(state === "failed" && { error: "Download failed" }) };
    const a = app([expected]);
    assert.deepEqual(JSON.parse(await researchRequest({ step: "mcadStatus" }, mode, a.send)), expected);
    assert.deepEqual(a.calls, ["mcadSync:agentStatus"]);
  }
});

test("MCAD rejects extra arguments, unexpected receipts and private result fields", async () => {
  const a = app([]);
  for (const input of [{ step: "mcadStart", importId }, { step: "mcadStatus", name: "x" }, { step: "mcadStart", enabled: false }, { step: "mcadSave" }])
    await assert.rejects(researchRequest(input, mode, a.send));
  assert.deepEqual(a.seen, []);
  const off = { state: "off", enabled: false };
  for (const started of [{ ok: false }, { ok: true, owner: "x" }])
    await assert.rejects(researchRequest({ step: "mcadStart" }, mode, app([off], started).send));
  for (const invalid of [{ importId }, { state: "saving" }, { enabled: 0 }, { read: -1 }, { cleared: -1 }, { owing: "x" }, { warnings: [{}] }, { fileDate: 2027 }, { owner: "x" }])
    await assert.rejects(researchRequest({ step: "mcadStatus" }, mode, app([{ ...off, ...invalid }]).send));
});

test("a big list goes in sealed parts that come back together whole, and only counts return", async () => {
  const a = app([{ state: "waiting" }, { state: "checking" }, { state: "ready", check }]);
  const result = JSON.parse(await researchRequest(list, mode, a.send));
  assert.deepEqual(result, { importId, state: "ready", check });
  assert(a.parts.size > 1);
  assert.equal(brotliDecompressSync(Buffer.from([...a.parts.values()].join(""), "base64")).toString(), csv);
  assert(!a.calls.includes("recordFiles:agentSave"));
  assert.doesNotMatch(a.seen.join(" "), /PRIVATE|SECRET|houses|Midland/);
});

test("saving names the counts that were looked at, and a slow save is asked about again", async () => {
  const saved = { matched: 2900, unclear: 10, notFound: 90, missing: 0 };
  const a = app([...Array(40).fill({ state: "saving", check }), { state: "saved", check, saved }]);
  const result = JSON.parse(await researchRequest({ importId, rows: 3000, matched: 2900 }, mode, a.send));
  assert.deepEqual(result.saved, saved);
  assert.deepEqual(a.calls.filter(c => typeof c === "object"), [{ importId, rows: 3000, matched: 2900 }]);
});

test("bad input never leaves, and a bad answer is never believed", async () => {
  let sent = 0;
  const none = () => { sent++; };
  for (const bad of [
    null, {}, { ...list, csv: " " }, { ...list, county: "Travis" }, { ...list, kind: "foreclosure" }, { ...list, county: "Ector" },
    { ...list, source: "x" }, { ...list, name: "" }, { ...list, extra: 1 }, { importId: "x" }, { importId, rows: 1 },
    { importId, rows: 1, matched: 2 }, { importId, rows: 1, matched: 0 }, { importId, rows: 1, matched: 1, name: "x" },
  ]) await assert.rejects(researchRequest(bad, mode, none));
  assert.equal(sent, 0);
  assert.throws(() => countySteps({ ...list, csv: randomBytes(MAX_PARTS * 60000).toString("hex") }));
  for (const bad of [{ state: "ready" }, { state: "saved", check }, { state: "other" }, { state: "ready", check: { ...check, owner: "X" } }, { state: "ready", check: { ...check, matched: 3001 } }])
    await assert.rejects(researchRequest({ importId }, mode, app([bad]).send));
});

test("the request and its answer stay in private files", () => {
  const run = spawnSync(process.execPath, [fileURLToPath(new URL("./research-list.mjs", import.meta.url)), mode], { input: JSON.stringify({ importId }), encoding: "utf8" });
  assert.equal(run.status, 1);
  assert.equal(run.stdout, "");
});

test("the sealed retry can recheck only the stored archive and cannot point at another file", async () => {
  const reply = { state: "ready", matched: 1, enabled: true };
  const a = app([reply]);
  await assert.rejects(researchRequest({ step: "mcadRetry", importId }, mode, a.send));
  assert.deepEqual(JSON.parse(await researchRequest({ step: "mcadRetry" }, mode, a.send)), reply);
  assert.deepEqual(a.calls, ["mcadSync:agentRetry", "mcadSync:agentStatus"]);
});

test("every kind of list the app keeps can be sent", () => {
  for (const kind of ["tax_delinquent", "probate", "lis_pendens", "divorce", "eviction", "heirship", "tax_suit", "lien", "fire", "unsafe_building"])
    assert.equal(countySteps({ csv, county: "Midland", kind, name: "list.csv" })[0].kind, kind);
});
