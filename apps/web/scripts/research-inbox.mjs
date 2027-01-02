import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function exact(value, keys) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).length !== keys.length || keys.some(k => !Object.hasOwn(value, k))) throw Error();
}

function validId(value) {
  return typeof value === "string" && /^[a-z0-9]{32}$/.test(value);
}

export function validateInboxInput(input) {
  exact(input, ["company", "listId", "apply"]);
  const { company, listId, apply } = input;
  if (typeof company !== "string" || !company || company.length > 100 || company !== company.trim() ||
      /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(company) || !validId(listId) || typeof apply !== "boolean") throw Error();
}

function blocked(result) {
  if (!result || !Object.hasOwn(result, "blocked")) return false;
  exact(result, ["blocked"]);
  if (!["account", "list", "line", "scope", "row", "creator", "otherPin", "empty"].includes(result.blocked)) throw Error();
  return true;
}

function checkCounts({ enabled, threads, drafts }) {
  if (typeof enabled !== "boolean" || !Number.isSafeInteger(threads) || threads < 1 ||
      !Number.isSafeInteger(drafts) || drafts < 0) throw Error();
}

export function validateInboxResult({ apply }, result) {
  if (blocked(result)) return;
  exact(result, ["enabled", "threads", "drafts", "verified"]);
  checkCounts(result);
  if (result.verified !== true || (apply && !result.enabled)) throw Error();
}

// This one private file contains just the validated pin. The CLI's bulk setter
// refuses a conflicting value by default. Never relay its output, even on failure.
export function setInboxPin(id, key, spawn) {
  if (!validId(id)) throw Error();
  const dir = mkdtempSync(join(tmpdir(), "inbox-pin-"));
  try {
    const path = join(dir, "pin.env");
    writeFileSync(path, "OUTREACH_INBOX_ORG_ID=" + id + "\n", { flag: "wx", mode: 0o600 });
    const result = spawn("../../node_modules/.bin/convex", ["env", "set", "--from-file", path], {
      stdio: "ignore", timeout: 90000, env: { ...process.env, CONVEX_DEPLOY_KEY: key },
    });
    if (result.status !== 0) throw Error();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function reviewInbox(input, invoke, pin, wait) {
  validateInboxInput(input);
  const { company, listId, apply } = input;
  async function check() {
    const result = await invoke("inbox:reviewSetup", { company, listId });
    if (!blocked(result)) {
      exact(result, ["organizationId", "enabled", "threads", "drafts"]);
      if (!validId(result.organizationId)) throw Error();
      checkCounts(result);
    }
    return result;
  }
  let current = await check();
  if (current.blocked) return current;
  if (apply && !current.enabled) {
    const id = current.organizationId;
    await pin(id);
    // A changed tenant or failed check after a write is an unconfirmed change.
    for (const delay of [0, 1000, 3000, 6000]) {
      if (delay) await wait(delay);
      current = await check();
      if (current.organizationId !== id) throw Error();
      if (current.enabled) break;
    }
  }
  const { enabled, threads, drafts } = current;
  const receipt = { enabled, threads, drafts, verified: true };
  validateInboxResult(input, receipt);
  return receipt;
}
