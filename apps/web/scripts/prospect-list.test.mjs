import test from "node:test";
import assert from "node:assert/strict";
import { issue, seal } from "./research-envelope.mjs";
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
  assert.equal(calls[0][1].importId, "owner-c892a7b22bb7f8777dc8a03d91e85306");
  assert(!seen.join().includes("Private Roofing"));
  assert(!seen.join().includes("4325550101"));
});

const person = { name: "Alex Example", title: "President", source: "https://air.example/team" };
const email = { address: "office@air.example", kind: "company", source: "https://air.example/contact" };
const contact = i => ({ business: "Example Air " + i, phone: String(4325550100 + i), person, email });
const contacts = Array.from({ length: 5 }, (_, i) => contact(i));
const daily = {
  company: "Webb Leads", contacts,
  csv: ["Company,Phone,Vertical,Email,Notes", ...contacts.map(c =>
    `${c.business},${c.phone},Commercial HVAC,${email.address},"Ask for ${person.name}, ${person.title}. “What happens next?”"`)].join("\n"),
};

test("daily contacts stay sealed and both operations receive the same exact batch on retry", async () => {
  const calls = [], seen = [];
  const run = list => researchRequest(list, "--prospects", channel((name, input) => {
    calls.push(input);
    return name === "prospects:loadList" ? { state: "created" } : { here: 5, rows: 5 };
  }, seen));
  assert.equal(await run(daily), "Research prospects created 5 of 5 verified");
  await run(daily);
  assert.deepEqual(calls, Array(4).fill({ ...daily, importId: calls[0].importId }));
  await run({ ...daily, contacts: contacts.map(c => ({ ...c, person: { ...person, source: "https://air.example/staff" } })) });
  assert.notEqual(calls[4].importId, calls[0].importId);
  assert.doesNotMatch(seen.join(" "), /Example Air|Alex Example|43255501|air\.example|President/);
});

test("both ends reject incomplete, unsourced or out-of-scope daily contacts before writing", async () => {
  const key = await issue("secret");
  let count = 0;
  const invoke = () => { count++; };
  const one = patch => ({ ...daily, contacts: [{ ...contact(1), ...patch }] });
  for (const bad of [
    { ...daily, company: "Another" }, { ...daily, contacts: [] }, { ...daily, contacts: [...contacts, contact(5)] },
    { ...daily, contacts: [contact(1), contact(1)] }, { ...daily, contacts: null },
    one({ email: undefined }), one({ person: undefined }), one({ extra: "x" }),
    one({ person: { ...person, source: "call-guide" } }), one({ email: { ...email, source: "http://air.example" } }),
  ]) {
    await assert.rejects(researchRequest(bad, "--prospects", invoke));
    await assert.rejects(runResearch("secret", await seal(key, { prospectList: { ...bad, importId: "owner-unknown" } }), invoke));
  }
  assert.equal(count, 0);
});

test("a daily list requires the entire expected count on both sides of the channel", async () => {
  for (const bad of [{ here: 4, rows: 5 }, { here: 4, rows: 4 }, { here: 5, rows: "5" }]) {
    await assert.rejects(researchRequest(daily, "--prospects",
      channel(name => name === "prospects:loadList" ? { state: "created" } : bad)));
  }
  await assert.rejects(researchRequest(daily, "--prospects", envelope =>
    envelope ? "Research prospects existing 1 of 5 verified" : channel(() => {})()));
});

test("a failed readback, extra fields and oversized lists are refused", async () => {
  const none = name => name === "prospects:loadList" ? { state: "created" } : { rows: 1, here: 0 };
  await assert.rejects(researchRequest(raw, "--prospects", channel(none)));
  await assert.rejects(researchRequest({ ...raw, sender: "x" }, "--prospects", channel(none)));
  await assert.rejects(researchRequest({ ...raw, csv: "x".repeat(44000) }, "--prospects", channel(none)));
});

test("a real estate account is made without its name showing anywhere public", async () => {
  const calls = [], seen = [];
  const make = ready => researchRequest({ company: "Private Land Co" }, "--real-estate-account", channel((name, input) => {
    calls.push([name, input]);
    return { state: "created", ready };
  }, seen));
  assert.equal(await make(true), "Research account created verified");
  assert.deepEqual(calls, [["marketplace:realEstateAccount", { company: "Private Land Co" }]]);
  assert(!seen.join().includes("Private Land"));
  await assert.rejects(make(false));
  await assert.rejects(researchRequest({ company: "X", ownerEmail: "a@b.example" }, "--real-estate-account", channel(() => ({ state: "created", ready: true }))));
});

test("a check of moved lists reads every page and seals its counts", async () => {
  const calls = [], seen = [];
  const counts = (owners, texts, next) => ({
    progress: { lists: 2, unfinished: 0, short: 0 }, seen: { owners, phones: 1, emails: 0, notes: 0 },
    missing: { lists: 0, owners: 0, warnings: 0, skips: 0, texts, deals: 0, optOuts: 0 }, next,
  });
  const pages = [counts(200, 0, { at: 0, cursor: "p2" }), counts(13, 1, { at: 1, cursor: null }), counts(4, 0, null)];
  const result = JSON.parse(await researchRequest({ company: "Private Land Co" }, "--list-move-check", channel((name, input) => {
    calls.push([name, input]);
    return pages[calls.length - 1];
  }, seen)));
  assert.deepEqual(calls.map(c => c[1]), [{ at: 0, cursor: null }, { at: 0, cursor: "p2" }, { at: 1, cursor: null }].map(p => ({ company: "Private Land Co", ...p })));
  assert(calls.every(c => c[0] === "moveLists:check"));
  assert.deepEqual([result.seen.owners, result.seen.phones, result.missing.texts, result.progress.lists], [217, 3, 1, 2]);
  assert(!seen.join().includes("Private Land"));
  await assert.rejects(researchRequest({ company: "X", apply: true }, "--list-move-check", channel(() => pages[2])));
});
