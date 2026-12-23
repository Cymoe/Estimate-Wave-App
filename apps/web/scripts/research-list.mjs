// Run locally as the authenticated repository owner. Read private input from
// stdin only. Never place plaintext in git, a dispatch field, or a log.
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { seal } from "./research-envelope.mjs";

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
async function dispatch(envelope = "") {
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
    if (run.conclusion !== "success" || run.run_attempt !== 1) throw Error();
    const job = api("actions/runs/" + run.id + "/jobs").jobs.find(
      (j) => j.name === "research" && j.conclusion === "success",
    );
    if (!job) throw Error();
    const notes = api("check-runs/" + job.id + "/annotations").filter(
      (a) =>
        a.annotation_level === "notice" && a.message.startsWith("Research "),
    );
    if (notes.length !== 1) throw Error();
    return notes[0].message;
  }
  throw Error();
}
async function main() {
  const raw = JSON.parse(
    readFileSync(0, "utf8"),
  );
  const { sender, company, title, county, prospects, csv, edits } = raw;
  const editing = process.argv[2] === "--edit-drafts";
  const attach = process.argv[2] === "--attach-scout";
  const scout = attach || process.argv[2] === "--scout";
  if (process.argv.length !== (editing || scout ? 3 : 2) ||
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
  if (Buffer.byteLength(JSON.stringify(input)) > 44000) throw Error();
  const note = await dispatch();
  if (!note.startsWith("Research key ")) throw Error();
  const key = JSON.parse(Buffer.from(note.slice(13), "base64url").toString());
  const result = await dispatch(await seal(key, input));
  if (
    !/^Research (created|edited|attached|existing) \d+ drafts verified, zero scheduled$/.test(
      result,
    )
  )
    throw Error();
  console.log(result);
}
main().catch(() => {
  console.error(
    "Research request unconfirmed. Check the owner workflow and Outreach before retrying the identical request.",
  );
  process.exitCode = 1;
});
