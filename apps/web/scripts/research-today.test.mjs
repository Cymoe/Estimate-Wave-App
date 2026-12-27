import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { issue, replyKey, seal, sealReply, unseal } from "./research-envelope.mjs";
import { researchRequest } from "./research-list.mjs";
import { runResearch } from "./research-runner.mjs";
import { todayNotices, todayReceipt } from "./research-today.mjs";

const day = { company: "Webb Leads", date: "2028-02-29" };
const morning = { ...day, mode: "morning" };
const office = { company: "Example Air", phone: "4325550100", attempts: 0 };
const source = "https://example.test/team";
const person = { name: "Alex Example", title: "President", source };
const email = { address: "office@example.test", kind: "company", source };
const notes = "Ask for Alex Example, President. “Who handles estimates?”";
const contact = { business: office.company, phone: office.phone, person, email };
const csv = 'Company,Phone,Vertical,Email,Notes\nExample Air,4325550100,commercial hvac,office@example.test,"' + notes + '"';
const refill = { ...day, csv, contacts: [contact] };
const base = { date: day.date, remaining: 50, replenished: 1 };
const added = { ...base, added: 1 };
const brief = { ...base, rows: [{ ...office, notes, city: "Midland", trade: "commercial hvac",
  contactName: person.name, contactTitle: person.title, email: email.address, emailKind: "company", website: "https://example.test",
  personSource: source, emailSource: source, nextAction: "Review proposal", nextAt: day.date + "T14:30:00.000Z" }] };
const activity = { ...base, rows: [
  { ...office, attempts: 1, outcome: "callback", callbackAt: day.date + "T18:00:00.000Z" },
  { ...office, company: "Restricted office", phone: "4325550101", blocked: "Do not call" },
] };
const today = "--prospect-today";
const replenish = "--replenish-hvac";
const sensitive = /Webb Leads|Example Air|Alex Example|example\.test|43255501|Midland|Review proposal/;

test("five long morning and afternoon rows survive reordered GitHub notices, and damaged replies fail closed", async () => {
  const rows = ["Midland", "Odessa", "Dallas", "Austin", "Houston"].map((city, i) => ({
    ...brief.rows[0], city, company: "Example Air Commercial Services of " + city, phone: String(4325550100 + i),
    email: "sales" + i + "@example.test", personSource: source + "/commercial-maintenance-director",
    emailSource: "https://example.test/contact/commercial-service/" + city,
    notes: notes + " This office handles replacement estimates, maintenance contracts and multi-site commercial work in " +
      city + ". Ask how they track approvals when several buildings need equipment repairs at once. https://example.test/service/" + city,
    nextAction: "Review proposal with the service manager and confirm the building owner's maintenance renewal date.",
  }));
  const notices = async (envelope, result) => {
    const output = await runResearch("mock", envelope, () => result, { splitToday: true });
    if (envelope) assert.ok(Array.isArray(output) && output.length > 1);
    else assert.deepEqual(todayNotices(output), [output]);
    return [].concat(output).map(part => "Research " + part);
  };
  for (const mode of ["morning", "afternoon"]) {
    const result = { ...base, rows: mode === "morning" ? rows : rows.map(r => ({ ...r, attempts: 1, outcome: "voicemail" })) };
    const run = change => researchRequest({ ...day, mode }, today, async envelope => {
      const parts = await notices(envelope, result);
      for (const part of parts) {
        assert.ok(Buffer.byteLength(part) < 4096);
        assert.doesNotMatch(part, sensitive);
      }
      if (!envelope) return todayReceipt(parts);
      assert.ok(Buffer.byteLength(parts.join("")) > 4096);
      return todayReceipt(await change(parts, envelope));
    });
    assert.deepEqual(JSON.parse(await run(parts => parts.reverse())), result);
    await assert.rejects(run(parts => parts.slice(1)));
    await assert.rejects(run(parts => [...parts, parts[0]]));
    await assert.rejects(run(parts => [parts[0].slice(0, -1), ...parts.slice(1)]));
    await assert.rejects(run(parts => [parts[0].slice(0, -1) + (parts[0].endsWith("A") ? "B" : "A"), ...parts.slice(1)]));
    await assert.rejects(run(async (parts, envelope) => {
      const other = await notices(envelope, result);
      return [other[0], ...parts.slice(1)];
    }));
  }
});

test("each daily mode invokes only its scoped operation and returns a private receipt", async () => {
  for (const [mode, input, name, result] of [
    [today, morning, "webbSales:dailyBrief", brief],
    [today, { ...day, mode: "afternoon" }, "webbSales:dailyCheck", activity],
    [today, morning, "webbSales:dailyBrief", { ...base, remaining: 0, replenished: 0, rows: [] }],
    [replenish, refill, "prospects:replenishHvac", added],
  ]) {
    const calls = [];
    const output = await researchRequest(input, mode, async envelope => {
      const notice = "Research " + await runResearch("mock", envelope, (...args) => { calls.push(args); return result; });
      assert.doesNotMatch([envelope, notice].join(" "), sensitive);
      if (envelope) assert.match(notice, /^Research sealed [A-Za-z0-9_-]+$/);
      return notice;
    });
    assert.deepEqual(calls, [[name, mode === today ? day : refill]]);
    assert.deepEqual(JSON.parse(output), result);
  }
});

test("mixed operations, missing return keys or malformed inputs never reach the backend", async () => {
  const key = await issue("mock");
  const replyTo = (await replyKey()).recipient;
  let calls = 0;
  const invoke = () => { calls++; };
  for (const [mode, field, valid, invalid] of [
    [today, "prospectToday", morning, [{ mode: "evening" }, { mode: undefined }, { phones: [] }]],
    [replenish, "replenishHvac", refill, [
      { csv: "" }, { csv: csv.replace("Ask for", "01 · 2028-02-29. Ask for") }, { contacts: undefined },
      { contacts: [] }, { contacts: [contact, contact] }, { contacts: [{ ...contact, person: undefined }] },
      { contacts: [{ ...contact, email: { ...email, source: "http://example.test" } }] },
      { contacts: Array.from({ length: 6 }, (_, i) => ({ ...contact, phone: String(4325550100 + i) })) },
      { importId: "other" }, { trade: "roofing" },
    ]],
  ]) {
    for (const patch of [...invalid, { date: "2026-02-29" }, { date: 1 }, { date: "2028-02-29T12:30Z" },
      { company: "Other" }, { apply: true }]) {
      const bad = { ...valid, ...patch };
      await assert.rejects(researchRequest(bad, mode, invoke));
      await assert.rejects(runResearch("mock", await seal(key, { [field]: bad, replyTo }), invoke));
    }
    for (const extra of [{}, { replyTo: { ...replyTo, x: "" } }, { replyTo, attach: false },
      { replyTo, weeklyMode: "--weekly-due" }, { replyTo, prospectList: {} }, { replyTo, prospectGaps: {} },
      { replyTo, prospectToday: morning, replenishHvac: refill }]) {
      await assert.rejects(runResearch("mock", await seal(key, { [field]: valid, ...extra }), invoke));
    }
  }
  assert.equal(calls, 0);
});

test("both ends reject mismatched dates, excess rows, malformed details and partial replenishments", async () => {
  const key = await issue("mock");
  const replyTo = (await replyKey()).recipient;
  const packet = value => Buffer.from(value).toString("base64url");
  const badRows = [{ phone: "redirect" }, { attempts: -1 }, { attempts: 0.2 }, { outcome: "unknown" },
    { callbackAt: "yesterday" }, { nextAt: false }, { email: "not-an-email" }, { notes: "x".repeat(501) },
    { emailKind: "personal" }, { emailSource: "http://example.test" }, { personSource: "javascript:bad" },
    { website: "http://example.test" }, { internal: 1 },
  ].map(patch => ({ rows: [{ ...office, ...patch }] }));
  for (const [mode, input, field, result, invalid] of [
    [today, morning, "prospectToday", brief, [...badRows, { rows: [office, office] },
      { rows: Array.from({ length: 6 }, (_, i) => ({ ...office, phone: String(4325550100 + i) })) }]],
    [replenish, refill, "replenishHvac", added, [{ added: 0 }, { added: 2 }, { replenished: 0 }, { remaining: 0 }]],
  ]) {
    const request = await seal(key, { [field]: input, replyTo });
    for (const patch of [...invalid, { date: "2028-03-01" }, { remaining: 51 }, { replenished: 6 },
      { remaining: -1 }, { remaining: "1" }, { debug: "private" }]) {
      const bad = { ...result, ...patch };
      await assert.rejects(runResearch("mock", request, () => bad));
      await assert.rejects(researchRequest(input, mode, async envelope => {
        if (!envelope) return "Research key " + packet(JSON.stringify(key));
        const body = await unseal("mock", envelope);
        return "Research sealed " + packet(await sealReply(body.replyTo, bad));
      }));
    }
  }
});

test("daily owner commands refuse public pipes and print no details", () => {
  for (const [mode, input] of [[today, morning], [replenish, refill]]) {
    const run = spawnSync(process.execPath, [fileURLToPath(new URL("./research-list.mjs", import.meta.url)), mode],
      { input: JSON.stringify(input), encoding: "utf8", env: { PATH: "" } });
    assert.equal(run.status, 1);
    assert.equal(run.stdout, "");
    assert.doesNotMatch(run.stderr, sensitive);
  }
});
