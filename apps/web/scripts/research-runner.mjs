import { spawnSync } from "node:child_process";
import { issue, unseal } from "./research-envelope.mjs";

async function run() {
  const key = process.env.CONVEX_DEPLOY_KEY?.replace(/%7c/gi, "|");
  if (!/^(dev|prod):basic-owl-573\|.+$/.test(key)) throw Error();
  if (!process.env.ENVELOPE)
    return (
      "key " +
      Buffer.from(JSON.stringify(await issue(key))).toString("base64url")
    );
  const { attach, ...input } = await unseal(key, process.env.ENVELOPE);
  function convex(name) {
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
  }
  const editing = Object.hasOwn(input, "editCsv");
  const { state } = convex(attach === true ? "attachScout" : editing ? "editResearchDrafts" : "createResearchList");
  const { members, drafts, scheduled } = convex("verifyResearchList");
  if (
    ![attach === true ? "attached" : editing ? "edited" : "created", "existing"].includes(state) ||
    !Number.isSafeInteger(members) ||
    members < 1 ||
    members !== drafts ||
    scheduled !== 0
  )
    throw Error();
  return state + " " + members + " drafts verified, zero scheduled";
}
run()
  .then((message) => console.log("::notice::Research " + message))
  .catch(() => {
    console.error(
      "Research request failed. Check scope, duplicates and saved drafts before retrying.",
    );
    process.exitCode = 1;
  });
