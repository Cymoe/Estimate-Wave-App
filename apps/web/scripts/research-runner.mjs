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
  console.log("::notice::Opening payload");
  const input = await unseal(key, process.env.ENVELOPE);
  console.log("::notice::Payload opened");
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
    if (result.status !== 0) {
      const classes = ["Missing research list", "Missing mailbox", "Check company", "Check duplicate", "Existing contact", "already uses", "Check prospect", "Check saved", "Too many", "bytes read", "more than one", "multiple", "unique", "timed out", "Invalid arguments", "Could not find", "Invalid JSON", "INVALID", "FORBIDDEN", "ConvexError", "Server Error", "Validation", "Error parsing"];
      const category = classes.find(c=>(result.stderr+result.stdout).toLowerCase().includes(c.toLowerCase())) || "unclassified";
      console.log("::notice::"+name+" "+category);
      if(name==="verifyResearchList" && category==="Missing research list") return null;
      throw Error();
    }
    console.log("::notice::"+name+" completed");
    return JSON.parse(result.stdout);
  }
  const previous = convex("verifyResearchList");
  const { state } = previous ? {state:"existing"} : convex("createResearchList");
  const { members, drafts, scheduled } = convex("verifyResearchList");
  if (
    !["created", "existing"].includes(state) ||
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
