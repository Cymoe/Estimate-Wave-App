// Run locally as the authenticated repository owner. Read private input from
// stdin only. Never place plaintext in git, a dispatch field, or a log.
import { fstatSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { replyKey, seal } from "./research-envelope.mjs";
import { validateActivityInput, validateActivityResult } from "./research-activity.mjs";
import { validateContactInput, validateContactResult } from "./research-contacts.mjs";
import { prospectList, validateGapInput, validateGapResult } from "./research-gaps.mjs";
import { todayReceipt, validateTodayInput, validateTodayResult, validateReplenishInput, validateReplenishResult } from "./research-today.mjs";
import { countyBusy, countySteps, validateCountyInput, validateCountyResult } from "./research-county.mjs";
import { validateMovesInput, validateMovesResult } from "./research-moves.mjs";
import { validateInboxInput, validateInboxResult } from "./research-inbox.mjs";
import { validateDue, validateWeekly } from "./research-weekly.mjs";

const repo = "Cymoe/Estimate-Wave-App";
const workflow = "actions/workflows/research-list.yml";
function api(path, body) {
  const result = execFileSync(
    "gh",
    ["api", "repos/" + repo + "/" + path, ...(body ? ["--input", "-"] : [])],
    {
      input: body && JSON.stringify(body),
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  return result.trim() ? JSON.parse(result) : null;
}
async function dispatch(envelope = "", expectedSha, today = false) {
  if (expectedSha && api("git/ref/heads/main").object.sha !== expectedSha)
    throw Error();
  const request = randomUUID();
  api(workflow + "/dispatches", { ref: "main", inputs: { request, envelope } });
  for (let i = 0; i < 110; i++) {
    await sleep(5000);
    const run = api(
      workflow + "/runs?branch=main&event=workflow_dispatch&per_page=30",
    ).workflow_runs.find(
      (r) =>
        r.display_title === "Research list " + request &&
        r.actor.login === "Cymoe",
    );
    if (!run || run.status !== "completed") continue;
    if (run.conclusion !== "success" || run.run_attempt !== 1 ||
        (expectedSha && run.head_sha !== expectedSha)) throw Error();
    const job = api("actions/runs/" + run.id + "/jobs").jobs.find(
      (j) => j.name === "research" && j.conclusion === "success",
    );
    if (!job) throw Error();
    const notes = api("check-runs/" + job.id + "/annotations").filter(
      (a) =>
        a.annotation_level === "notice" && a.message.startsWith("Research "),
    );
    if (today) return todayReceipt(notes.map(note => note.message));
    if (notes.length !== 1) throw Error();
    return notes[0].message;
  }
  throw Error();
}
function listInput(raw, mode) {
  const { sender, company, title, county, prospects, csv, edits } = raw;
  const editing = mode === "--edit-drafts";
  const attach = mode === "--attach-scout";
  const weekly = mode === "--weekly-save";
  const scout = attach || mode === "--scout" || weekly;
  if ((mode !== undefined && !editing && !scout) ||
      weekly !== Object.hasOwn(raw, "weekly") ||
      scout !== Object.hasOwn(raw, "scout") ||
      (!attach && editing !== Object.hasOwn(raw, "edits"))) throw Error();
  if (scout && ["prompt", "criteria", "offer"].some(k =>
    !raw.scout[k]?.trim() || raw.scout[k].length > 2000)) throw Error();
  const columns = ["Prospect", "Email", "Subject", "Body", "Fit", "Source"];
  const quote = (value) =>
    '"' + String(value ?? "").replaceAll('"', '""') + '"';
  const input = {
    ...(scout ? { scout: raw.scout } : {}),
    ...(attach ? { attach: true } : {}),
    ...(weekly ? { weekly: raw.weekly } : {}),
    sender,
    company,
    title,
    county,
    csv: prospects
      ? [
          columns.join(","),
          ...prospects.map((row) =>
            columns.map((field) => quote(row[field])).join(","),
          ),
        ].join("\n")
      : csv,
  };

  if (editing || (attach && Object.hasOwn(raw, "edits"))) {
    if (!Array.isArray(edits) || !edits.length || edits.length > 100) throw Error();
    const fields = columns.slice(0, 4);
    input.editCsv = [
      fields.join(","),
      ...edits.map(row => {
        if (Object.keys(row).length !== fields.length || fields.some(k => !row[k]?.trim())) throw Error();
        return fields.map(k => quote(row[k])).join(",");
      }),
    ].join("\n");
  }
  for (const field of ["title", "sender", "company", "county", "csv"])
    if (!input[field]?.trim()) throw Error();
  return input;
}

// Match the runner's single-line packet format. Reject incomplete notices
// before attempting to parse or authenticate a response.
function readPacket(notice, prefix) {
  if (!notice.startsWith(prefix)) throw Error();
  const packet = notice.slice(prefix.length);
  if (packet.length > 43000 || !/^[A-Za-z0-9_-]+$/.test(packet)) throw Error();
  const bytes = Buffer.from(packet, "base64url");
  if (bytes.toString("base64url") !== packet) throw Error();
  return bytes.toString("utf8");
}

const privateProspectModes = new Map([
  ["--inbox-review", ["inboxReview", validateInboxInput, validateInboxResult]],
  ["--prospect-today", ["prospectToday", validateTodayInput, validateTodayResult]],
  ["--replenish-hvac", ["replenishHvac", validateReplenishInput, validateReplenishResult]],
  ["--prospect-activity", ["prospectActivity", validateActivityInput, validateActivityResult]],
  ["--prospect-contacts", ["prospectContacts", validateContactInput, validateContactResult]],
  ["--list-move-check", ["listMoveCheck", validateMovesInput, validateMovesResult]],
  ["--prospect-gaps", ["prospectGaps", validateGapInput, validateGapResult]],
]);

/** One sealed request, and its sealed answer. */
async function privateRequest([field, checkInput, checkResult], raw, send) {
  checkInput(raw);
  const reply = await replyKey();
  const input = { [field]: raw, replyTo: reply.recipient };
  if (Buffer.byteLength(JSON.stringify(input)) > 44000) throw Error();
  const key = JSON.parse(readPacket(await send(), "Research key "));
  const sealed = await send(await seal(key, input));
  const result = await reply.open(readPacket(sealed, "Research sealed "));
  checkResult(raw, result);
  return result;
}

/** Sends a county list part by part, then waits for what the app made of it. */
async function countyRequest(raw, send) {
  const mode = ["countyList", validateCountyInput, validateCountyResult];
  const steps = countySteps(raw);
  const { importId } = steps[0];
  let result;
  for (const step of steps) {
    result = await privateRequest(mode, step, send);
    // The app has the whole list already, from an earlier try.
    if (result.state) break;
  }
  // A slow start only needs a readback. Never repeat the activation.
  const status = importId ? { step: "status", importId } : { step: "mcadStatus" };
  for (let i = 0; i < 5 && countyBusy(result); i++) result = await privateRequest(mode, status, send);
  if (!result.state) throw Error();
  return JSON.stringify(importId ? { importId, ...result } : result);
}

export async function researchRequest(raw, mode, send) {
  if (privateProspectModes.has(mode)) return JSON.stringify(await privateRequest(privateProspectModes.get(mode), raw, send));
  if (mode === "--county-list") return countyRequest(raw, send);
  if (mode === "--prospects") {
    const input = { prospectList: prospectList(raw) };
    if (Buffer.byteLength(JSON.stringify(input)) > 44000) throw Error();
    const key = JSON.parse(readPacket(await send(), "Research key "));
    const result = await send(await seal(key, input));
    const receipt = /^Research prospects (?:created|existing) (\d+) of (\d+) verified$/.exec(result);
    if (!receipt || (raw.contacts && (receipt[1] !== String(raw.contacts.length) || receipt[2] !== receipt[1]))) throw Error();
    return result;
  }
  if (mode === "--real-estate-account") {
    const company = raw.company?.trim();
    if (!company || company.length > 100 || Object.keys(raw).length !== 1) throw Error();
    const key = JSON.parse(readPacket(await send(), "Research key "));
    const result = await send(await seal(key, { realEstateAccount: { company } }));
    if (!/^Research account (created|existing) verified$/.test(result)) throw Error();
    return result;
  }
  const weekly = mode?.startsWith("--weekly-");
  if (weekly) validateWeekly(mode, raw, true);
  const reply = mode === "--weekly-due" ? await replyKey() : null;
  const input = weekly ? {
    ...(mode === "--weekly-save" ? listInput(raw, mode) : raw),
    weeklyMode: mode,
    ...(reply && { replyTo: reply.recipient }),
  } : listInput(raw, mode);
  if (Buffer.byteLength(JSON.stringify(input)) > 44000) throw Error();
  const note = await send();
  const key = JSON.parse(readPacket(note, "Research key "));
  const result = await send(await seal(key, input));
  if (reply) {
    const due = await reply.open(readPacket(result, "Research sealed "));
    validateDue(due);
    return JSON.stringify(due);
  }
  if (mode === "--weekly-register") {
    if (result !== "Research weekly registered") throw Error();
    return result;
  }
  if (mode === "--weekly-empty") {
    if (result !== "Research weekly empty verified, zero scheduled") throw Error();
    return result;
  }
  if (weekly && !/^Research (created|existing) ([1-9]|1\d|2[0-5]) drafts verified, zero scheduled$/.test(result))
    throw Error();
  if (
    !/^Research (created|edited|attached|existing) \d+ drafts verified, zero scheduled$/.test(
      result,
    )
  )
    throw Error();
  return result;
}

function privateFile(fd) {
  const file = fstatSync(fd);
  if (!file.isFile() || (file.mode & 0o077) || file.uid !== process.getuid() ||
      file.nlink !== 1 || (fd === 1 && file.size !== 0)) throw Error();
}

// Only use an unmodified client matching the owner workflow on main.
function trustedDispatch(mode) {
  const git = (...args) => execFileSync("git", args, {
    cwd: new URL(".", import.meta.url), encoding: "utf8", stdio: "pipe",
  }).trim();
  if (git("status", "--porcelain", "--", "research*.mjs")) throw Error();
  const head = git("rev-parse", "HEAD");
  if (!/^[0-9a-f]{40}$/.test(head)) throw Error();
  return envelope => dispatch(envelope, head, mode === "--prospect-today");
}

async function main() {
  const mode = process.argv[2];
  if (process.argv.length > 3) throw Error();
  const privateOutput = mode === "--weekly-due" || mode === "--county-list" || privateProspectModes.has(mode);
  const restricted = mode?.startsWith("--weekly-") || mode === "--real-estate-account" || privateOutput;
  if (restricted) privateFile(0);
  if (privateOutput) privateFile(1);
  const raw = JSON.parse(readFileSync(0, "utf8"));
  const daily = mode === "--prospects" && Object.hasOwn(raw, "contacts");
  if (daily) privateFile(0);
  const result = await researchRequest(raw, mode, restricted || daily ? trustedDispatch(mode) : dispatch);
  if (privateOutput) privateFile(1);
  writeFileSync(1, result + "\n");
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(() => {
  console.error(
    "Research request unconfirmed. Check the owner workflow and Outreach before retrying the identical request.",
  );
  process.exitCode = 1;
});
