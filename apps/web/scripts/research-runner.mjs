import { spawnSync } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { issue, sealReply, unseal, validateReplyFile } from "./research-envelope.mjs";
import { validateDue, validateWeekly } from "./research-weekly.mjs";

export async function runResearch(key, envelope, invoke) {
  if (!envelope)
    return (
      "key " +
      Buffer.from(JSON.stringify(await issue(key))).toString("base64url")
    );
  const { attach, weeklyMode, replyTo, ...input } = await unseal(key, envelope);
  const convex = name => invoke(name, input);
  if (weeklyMode !== undefined) {
    if (attach !== undefined || (weeklyMode === "--weekly-due") !== (replyTo !== undefined))
      throw Error();
    validateWeekly(weeklyMode, input);
    if (weeklyMode === "--weekly-due") {
      const due = convex("weeklyDue");
      validateDue(due);
      return "sealed " + await sealReply(replyTo, due);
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

// Actions notices are for status only. The caller retrieves the encrypted
// reply from the same verified workflow run, never from a public log.
export function publishResult(message, env = process.env) {
  if (!message.startsWith("sealed ")) return message;
  const token = validateReplyFile(message.slice("sealed ".length));
  writeFileSync(join(env.RUNNER_TEMP, "research-reply.jwe"), token, { flag: "wx", mode: 0o600 });
  appendFileSync(env.GITHUB_OUTPUT, "reply=true\n");
  return "reply ready";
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
  .then((message) => console.log("::notice::Research " + publishResult(message)))
  .catch(() => {
    console.error(
      "Research request failed. Check scope, duplicates and saved drafts before retrying.",
    );
    process.exitCode = 1;
  });
