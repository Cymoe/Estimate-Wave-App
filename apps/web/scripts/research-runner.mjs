import { spawnSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { issue, sealReply, unseal } from "./research-envelope.mjs";
import { validateActivityInput, validateActivityResult } from "./research-activity.mjs";
import { validateContactInput, validateContactReplyKey, validateContactResult, validateContactWrite } from "./research-contacts.mjs";
import { prospectList, validateGapInput, validateGapResult } from "./research-gaps.mjs";
import { todayNotices, validateTodayInput, validateTodayResult, validateReplenishInput, validateReplenishResult } from "./research-today.mjs";
import { runCounty, validateCountyInput, validateCountyResult } from "./research-county.mjs";
import { checkMoves, validateMovesInput, validateMovesResult } from "./research-moves.mjs";
import { reviewInbox, setInboxPin, validateInboxInput } from "./research-inbox.mjs";
import { validateDue, validateWeekly } from "./research-weekly.mjs";

// Both public notices carry one opaque packet. Only pass an issued public
// challenge (with its wrapped key) or an already encrypted reply here.
function packet(sealed) {
  return Buffer.from(sealed, "utf8").toString("base64url");
}

export async function runResearch(key, envelope, invoke, { splitToday = false, wait = sleep, pinInbox } = {}) {
  if (!envelope) return "key " + packet(JSON.stringify(await issue(key)));
  const { attach, weeklyMode, replyTo, ...input } = await unseal(key, envelope);
  const convex = name => invoke(name, input);
  if (Object.hasOwn(input, "inboxReview")) {
    if (Object.keys(input).length !== 1 || attach !== undefined || weeklyMode !== undefined) throw Error();
    validateInboxInput(input.inboxReview);
    validateContactReplyKey(replyTo);
    await sealReply(replyTo, {}); // Require a working private receipt before any change.
    const result = await reviewInbox(input.inboxReview, invoke, pinInbox, wait);
    return "sealed " + packet(await sealReply(replyTo, result));
  }
  if (Object.hasOwn(input, "prospectToday") || Object.hasOwn(input, "replenishHvac")) {
    if (Object.keys(input).length !== 1 || attach !== undefined || weeklyMode !== undefined) throw Error();
    const replenish = Object.hasOwn(input, "replenishHvac");
    const request = replenish ? input.replenishHvac : input.prospectToday;
    if (replenish) validateReplenishInput(request);
    else validateTodayInput(request);
    validateContactReplyKey(replyTo);
    await sealReply(replyTo, {}); // Ensure a usable return channel before either mutation.
    const { company, date, mode } = request;
    const result = replenish
      ? invoke("prospects:replenishHvac", request)
      : invoke(mode === "morning" ? "webbSales:dailyBrief" : "webbSales:dailyCheck", { company, date });
    if (replenish) validateReplenishResult(request, result);
    else validateTodayResult(request, result);
    const message = "sealed " + packet(await sealReply(replyTo, result));
    return !replenish && splitToday ? todayNotices(message) : message;
  }
  if (Object.hasOwn(input, "prospectContacts") || Object.hasOwn(input, "prospectGaps")) {
    if (Object.keys(input).length !== 1 || attach !== undefined || weeklyMode !== undefined) throw Error();
    const gaps = Object.hasOwn(input, "prospectGaps");
    const request = gaps ? input.prospectGaps : input.prospectContacts;
    const checkInput = gaps ? validateGapInput : validateContactInput;
    const checkResult = gaps ? validateGapResult : validateContactResult;
    checkInput(request);
    validateContactReplyKey(replyTo);
    // Confirm the return key works before a request can change any records.
    await sealReply(replyTo, {});
    const { apply, ...args } = request;
    if (apply) validateContactWrite(request, invoke(gaps ? "prospects:applyContactGaps" : "prospects:applySuggestions", args));
    const result = gaps && Object.hasOwn(args, "offset")
      ? invoke("prospects:contactRoster", args)
      : invoke(gaps ? "prospects:checkContactGaps" : "prospects:checkSuggestions", args);
    checkResult(request, result);
    return "sealed " + packet(await sealReply(replyTo, result));
  }
  if (Object.hasOwn(input, "prospectActivity")) {
    if (Object.keys(input).length !== 1 || attach !== undefined || weeklyMode !== undefined || !replyTo) throw Error();
    validateActivityInput(input.prospectActivity);
    const result = invoke("prospects:dailyActivity", input.prospectActivity);
    validateActivityResult(input.prospectActivity, result);
    return "sealed " + packet(await sealReply(replyTo, result));
  }
  if (Object.hasOwn(input, "listMoveCheck")) {
    if (Object.keys(input).length !== 1 || attach !== undefined || weeklyMode !== undefined) throw Error();
    validateMovesInput(input.listMoveCheck);
    validateContactReplyKey(replyTo);
    const result = checkMoves(input.listMoveCheck, invoke);
    validateMovesResult(null, result);
    return "sealed " + packet(await sealReply(replyTo, result));
  }
  if (Object.hasOwn(input, "countyList")) {
    if (Object.keys(input).length !== 1 || attach !== undefined || weeklyMode !== undefined) throw Error();
    validateCountyInput(input.countyList);
    validateContactReplyKey(replyTo);
    await sealReply(replyTo, {}); // Ensure a usable return channel before anything is kept.
    const result = await runCounty(input.countyList, invoke, wait);
    validateCountyResult(input.countyList, result);
    return "sealed " + packet(await sealReply(replyTo, result));
  }
  if (Object.hasOwn(input, "realEstateAccount")) {
    if (Object.keys(input).length !== 1 || attach !== undefined || weeklyMode !== undefined || replyTo !== undefined) throw Error();
    const { state, ready } = invoke("marketplace:realEstateAccount", input.realEstateAccount);
    if (!["created", "existing"].includes(state) || ready !== true) throw Error();
    return `account ${state} verified`;
  }
  if (Object.hasOwn(input, "prospectList")) {
    if (Object.keys(input).length !== 1 || attach !== undefined || weeklyMode !== undefined || replyTo !== undefined) throw Error();
    const { importId, ...raw } = input.prospectList;
    const list = prospectList(raw);
    if (list.importId !== importId) throw Error();
    const { state } = invoke("prospects:loadList", list);
    const { rows, here } = invoke("prospects:verifyList", list);
    if (!["created", "existing"].includes(state) || !Number.isSafeInteger(here) || here < 1 || here > rows) throw Error();
    if (list.contacts && (rows !== list.contacts.length || here !== rows)) throw Error();
    return `prospects ${state} ${here} of ${rows} verified`;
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

async function readInboxSetup(key, input) {
  const { ConvexHttpClient } = await import("convex/browser");
  const { makeFunctionReference } = await import("convex/server");
  const client = new ConvexHttpClient("https://basic-owl-573.convex.cloud", { logger: false });
  client.setAdminAuth(key);
  return client.query(makeFunctionReference("inbox:reviewSetup"), input);
}

async function run() {
  const key = process.env.CONVEX_DEPLOY_KEY?.replace(/%7c/gi, "|");
  if (!/^(dev|prod):basic-owl-573\|.+$/.test(key)) throw Error();
  return runResearch(key, process.env.ENVELOPE, (name, input) => {
    // Use the same SDK as convex run so neither the company nor the list goes in argv.
    if (name === "inbox:reviewSetup") return readInboxSetup(key, input);
    const result = spawnSync(
      "../../node_modules/.bin/convex",
      ["run", name.includes(":") ? name : "emailOutreach:" + name, JSON.stringify(input)],
      {
        encoding: "utf8",
        timeout: 90000,
        env: { ...process.env, CONVEX_DEPLOY_KEY: key },
      },
    );
    // Never relay CLI output or validation errors to a public log.
    if (result.status !== 0) throw Error();
    return JSON.parse(result.stdout);
  }, { splitToday: true, pinInbox: id => setInboxPin(id, key, spawnSync) });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) run()
  .then((output) => {
    for (const message of [output].flat()) console.log("::notice::Research " + message);
  })
  .catch(() => {
    console.error(
      "Research request failed. Check scope, duplicates and saved drafts before retrying.",
    );
    process.exitCode = 1;
  });
