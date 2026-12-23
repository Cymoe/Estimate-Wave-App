import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { issue, sealReply, unseal } from "./research-envelope.mjs";
import { validateDue, validateWeekly } from "./research-weekly.mjs";

// Both public notices carry one opaque packet. Only pass an issued public
// challenge (with its wrapped key) or an already encrypted reply here.
function packet(sealed) {
  return Buffer.from(sealed, "utf8").toString("base64url");
}

// Enforce the same narrow evidence contract before sealing and after opening.
// Only the backend can return a positive verification or change a ranking.
export function validateScoutReview(input) {
  function fields(obj, required, optional = []) {
    if (!obj || typeof obj !== "object" || Array.isArray(obj) ||
        required.some(k => !Object.hasOwn(obj, k)) ||
        Object.keys(obj).some(k => !required.includes(k) && !optional.includes(k))) throw Error();
  }
  function text(value, max = 2000) {
    if (typeof value !== "string" || !value.trim() || value.length > max ||
        /[\r\n\0]/.test(value)) throw Error();
  }
  function email(value) {
    text(value, 254);
    if (!/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(value)) throw Error();
  }
  function source(value) {
    text(value, 1024);
    const url = new URL(value);
    if (!/^https?:\/\//i.test(value) || /[\s\\]/.test(value) || url.username || url.password || url.port ||
        !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(url.hostname) ||
        /\.(local|internal|localhost)$/.test(url.hostname)) throw Error();
  }
  fields(input, ["sender", "company", "title", "rows"]);
  email(input.sender);
  text(input.company);
  text(input.title, 100);
  if (!Array.isArray(input.rows) || !input.rows.length || input.rows.length > 100) throw Error();
  const recipients = new Set();
  for (const row of input.rows) {
    fields(row, ["name", "email"], ["phone", "alternate", "hold"]);
    text(row.name, 180);
    email(row.email);
    const recipient = row.email.toLowerCase();
    if (recipients.has(recipient)) throw Error();
    recipients.add(recipient);
    if (Object.hasOwn(row, "hold") && !["risk", "unsure", "invalid", "blocked"].includes(row.hold)) throw Error();
    if (Object.hasOwn(row, "phone")) {
      fields(row.phone, ["number", "source", "kind"]);
      const { number, kind } = row.phone;
      if (typeof number !== "string" || !/^\+1[2-9]\d{2}[2-9]\d{6}$/.test(number) ||
          !["office", "leasing", "work"].includes(kind)) throw Error();
      source(row.phone.source);
    }
    if (Object.hasOwn(row, "alternate")) {
      fields(row.alternate, ["email", "source"]);
      email(row.alternate.email);
      source(row.alternate.source);
    }
  }
  for (const { alternate } of input.rows) {
    if (!alternate) continue;
    const address = alternate.email.toLowerCase();
    if (recipients.has(address)) throw Error();
    recipients.add(address);
  }
}

export async function runResearch(key, envelope, invoke) {
  if (!envelope) return "key " + packet(JSON.stringify(await issue(key)));
  const request = await unseal(key, envelope);
  const { attach, weeklyMode, replyTo, reviewMode, ...input } = request;
  const convex = name => invoke(name, input);
  if (reviewMode !== undefined || Object.hasOwn(input, "rows")) {
    if (reviewMode !== "--scout-review" || attach !== undefined || weeklyMode !== undefined ||
        replyTo !== undefined || Buffer.byteLength(JSON.stringify(request)) > 44000) throw Error();
    validateScoutReview(input);
    const { state } = convex("requestScoutReview");
    if (state !== "started" && state !== "existing") throw Error();
    const { members, drafts, scheduled } = convex("verifyScoutReview");
    if (members !== input.rows.length || drafts !== members || scheduled !== 0) throw Error();
    return "review requested for " + members + " drafts, zero scheduled";
  }
  if (weeklyMode !== undefined) {
    if (attach !== undefined || (weeklyMode === "--weekly-due") !== (replyTo !== undefined))
      throw Error();
    validateWeekly(weeklyMode, input);
    if (weeklyMode === "--weekly-due") {
      const due = convex("weeklyDue");
      validateDue(due);
      return "sealed " + packet(await sealReply(replyTo, due));
    }
    if (weeklyMode === "--weekly-register") {
      if (convex("registerWeekly")?.registered !== true) throw Error();
      return "weekly registered";
    }
    if (weeklyMode === "--weekly-empty") {
      if (convex("emptyWeekly")?.empty !== true) throw Error();
      return "weekly empty verified, zero scheduled";
    }
  } else if (replyTo !== undefined || Object.hasOwn(input, "weekly")) throw Error();
  const weekly = weeklyMode === "--weekly-save";
  const editing = Object.hasOwn(input, "editCsv");
  const { state } = convex(weekly ? "createWeeklyResearchList" : attach === true ? "attachScout" : editing ? "editResearchDrafts" : "createResearchList");
  const { members, drafts, scheduled } = convex(weekly ? "verifyWeeklyResearchList" : "verifyResearchList");
  if (
    ![attach === true ? "attached" : editing ? "edited" : "created", "existing"].includes(state) ||
    !Number.isSafeInteger(members) ||
    members < 1 ||
    (weekly && members > 25) ||
    members !== drafts ||
    scheduled !== 0
  )
    throw Error();
  return state + " " + members + " drafts verified, zero scheduled";
}

async function run() {
  const key = process.env.CONVEX_DEPLOY_KEY?.replace(/%7c/gi, "|");
  if (!/^(dev|prod):basic-owl-573\|.+$/.test(key)) throw Error();
  return runResearch(key, process.env.ENVELOPE, (name, input) => {
    const result = spawnSync(
      "../../node_modules/.bin/convex",
      ["run", "emailOutreach:" + name, JSON.stringify(input)],
      {
        encoding: "utf8",
        timeout: 90000,
        env: { ...process.env, CONVEX_DEPLOY_KEY: key },
      },
    );
    // Never relay CLI output or validation errors to a public log.
    if (result.status !== 0) throw Error();
    return JSON.parse(result.stdout);
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) run()
  .then((message) => console.log("::notice::Research " + message))
  .catch(() => {
    console.error(
      "Research request failed. Check scope, duplicates and saved drafts before retrying.",
    );
    process.exitCode = 1;
  });
