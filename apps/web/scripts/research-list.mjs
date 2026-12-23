// Run locally as the authenticated repository owner. Read private input from
// stdin only. Never place plaintext in git, a dispatch field, or a log.
import { fstatSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { replyKey, seal, validateReplyFile } from "./research-envelope.mjs";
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
export function downloadReply(runId, execute = execFileSync) {
  if (!Number.isSafeInteger(runId) || runId < 1) throw Error();
  const dir = mkdtempSync(join(tmpdir(), "scout-reply-"));
  try {
    execute("gh", ["run", "download", String(runId), "--repo", repo, "--name", "research-reply", "--dir", dir],
      { stdio: "pipe", timeout: 60000 });
    const files = readdirSync(dir);
    if (files.length !== 1 || files[0] !== "research-reply.jwe") throw Error();
    const path = join(dir, files[0]);
    const file = lstatSync(path);
    if (!file.isFile() || file.nlink !== 1 || file.size > 32000) throw Error();
    return validateReplyFile(readFileSync(path, "utf8"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function dispatch(envelope = "", expectedSha, mode) {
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
    if (notes.length !== 1) throw Error();
    if (envelope && mode === "--weekly-due") {
      if (!expectedSha || notes[0].message !== "Research reply ready") throw Error();
      return "Research sealed " + downloadReply(run.id);
    }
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

export async function researchRequest(raw, mode, send) {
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
  if (!note.startsWith("Research key ")) throw Error();
  const key = JSON.parse(Buffer.from(note.slice(13), "base64url").toString());
  const result = await send(await seal(key, input));
  if (reply) {
    const prefix = "Research sealed ";
    if (!result.startsWith(prefix)) throw Error();
    const due = await reply.open(result.slice(prefix.length));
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
function weeklyDispatch(mode) {
  const git = (...args) => execFileSync("git", args, {
    cwd: new URL(".", import.meta.url), encoding: "utf8", stdio: "pipe",
  }).trim();
  if (git("status", "--porcelain", "--", "research*.mjs")) throw Error();
  const head = git("rev-parse", "HEAD");
  if (!/^[0-9a-f]{40}$/.test(head)) throw Error();
  return envelope => dispatch(envelope, head, mode);
}

async function main() {
  const mode = process.argv[2];
  if (process.argv.length > 3) throw Error();
  const weekly = mode?.startsWith("--weekly-");
  if (weekly) privateFile(0);
  if (mode === "--weekly-due") privateFile(1);
  const result = await researchRequest(JSON.parse(readFileSync(0, "utf8")), mode, weekly ? weeklyDispatch(mode) : dispatch);
  if (mode === "--weekly-due") privateFile(1);
  writeFileSync(1, result + "\n");
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(() => {
  console.error(
    "Research request unconfirmed. Check the owner workflow and Outreach before retrying the identical request.",
  );
  process.exitCode = 1;
});
