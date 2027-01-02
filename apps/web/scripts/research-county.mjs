// A county list (behind on taxes, probate and so on) sent to Ops → Sources, where it's checked against the roll and,
// in a second request, saved to the wholesale lists. A county's list is bigger than one sealed request, so it goes
// packed and in parts. Answers are counts and the app's own warnings, never a name or an address.
import { createHash } from "node:crypto";
import { brotliCompressSync } from "node:zlib";

export const PART_CHARS = 40000;
export const MAX_PARTS = 20;
const KINDS = ["tax_delinquent", "probate", "lis_pendens", "divorce", "eviction", "heirship", "tax_suit", "lien", "fire", "unsafe_building"];
const BUSY = ["waiting", "checking", "saving"];
const STATES = [...BUSY, "ready", "saved", "missing", "failed"];
const mcad = step => step === "mcadStart" || step === "mcadStatus" || step === "mcadRetry";

const exact = (value, keys, optional = []) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error();
  const has = Object.keys(value);
  if (keys.some(k => !has.includes(k)) || has.some(k => !keys.includes(k) && !optional.includes(k))) throw Error();
};
const count = n => Number.isSafeInteger(n) && n >= 0;
const checkId = id => { if (typeof id !== "string" || !/^[0-9a-f]{64}$/.test(id)) throw Error(); };
function checkList({ county, kind, source, name }) {
  if (!["Midland", "Ector"].includes(county) || !KINDS.includes(kind)) throw Error();
  if (source !== undefined && (source !== "cad" || kind !== "tax_delinquent" || county !== "Midland")) throw Error();
  if (typeof name !== "string" || !name.trim() || name.length > 120) throw Error();
}

/** The same list for the same county, kind and office is the same import, so sending it again adds nothing. */
export const countyImportId = ({ csv, county, kind, source }) =>
  createHash("sha256").update([county, kind, source ?? "", csv].join("\n")).digest("hex");

/** What the agent hands over: a list to check, a checked list to save, or a list to ask about. */
export function countySteps(raw) {
  if (raw && Object.hasOwn(raw, "csv")) {
    exact(raw, ["csv", "county", "kind", "name"], ["source"]);
    checkList(raw);
    if (typeof raw.csv !== "string" || !raw.csv.trim()) throw Error();
    const { csv, ...list } = raw;
    const packed = brotliCompressSync(csv).toString("base64");
    const of = Math.ceil(packed.length / PART_CHARS);
    if (of > MAX_PARTS) throw Error();
    const importId = countyImportId(raw);
    return Array.from({ length: of }, (_, part) =>
      ({ step: "part", importId, part, of, ...list, data: packed.slice(part * PART_CHARS, (part + 1) * PART_CHARS) }));
  }
  const step = { step: raw && Object.hasOwn(raw, "rows") ? "save" : "status", ...raw };
  validateCountyInput(step);
  return [step];
}

export function validateCountyInput(input) {
  if (mcad(input?.step)) return exact(input, ["step"]);
  checkId(input?.importId);
  if (input.step === "part") {
    exact(input, ["step", "importId", "part", "of", "county", "kind", "name", "data"], ["source"]);
    checkList(input);
    if (!count(input.part) || !count(input.of) || input.of < 1 || input.of > MAX_PARTS || input.part >= input.of) throw Error();
    if (typeof input.data !== "string" || input.data.length > PART_CHARS || !/^[A-Za-z0-9+/]+={0,2}$/.test(input.data)) throw Error();
  } else if (input.step === "save") {
    exact(input, ["step", "importId", "rows", "matched"]);
    if (!count(input.rows) || !count(input.matched) || !input.matched || input.matched > input.rows) throw Error();
  } else if (input.step === "status") exact(input, ["step", "importId"]);
  else throw Error();
}

export function validateCountyResult(input, result) {
  if (mcad(input.step)) {
    exact(result, ["state", "enabled"], ["nextAt", "lastChecked", "year", "fileDate", "read", "matched", "excluded", "owing", "held", "cleared", "warnings", "error"]);
    if (!["checking", "ready", "off", "failed", "saved", "set_aside"].includes(result.state) || typeof result.enabled !== "boolean") throw Error();
    for (const key of ["nextAt", "lastChecked", "fileDate", "error"])
      if (result[key] !== undefined && typeof result[key] !== "string") throw Error();
    for (const key of ["year", "read", "matched", "excluded", "owing", "held", "cleared"])
      if (result[key] !== undefined && !count(result[key])) throw Error();
    if (result.warnings !== undefined && (!Array.isArray(result.warnings) || result.warnings.some(w => typeof w !== "string"))) throw Error();
    return;
  }
  if (Object.hasOwn(result ?? {}, "received")) {
    exact(result, ["received"]);
    if (input.step !== "part" || !count(result.received) || result.received < 1 || result.received >= input.of) throw Error();
    return;
  }
  exact(result, ["state"], ["error", "check", "saved"]);
  if (!STATES.includes(result.state) || (result.error !== undefined && typeof result.error !== "string")) throw Error();
  if (result.check !== undefined) {
    exact(result.check, ["rows", "matched", "unclear", "warnings"]);
    const { rows, matched, unclear, warnings } = result.check;
    if (![rows, matched, unclear].every(count) || matched + unclear > rows || !Array.isArray(warnings) || warnings.some(w => typeof w !== "string")) throw Error();
  }
  if (result.saved !== undefined) {
    exact(result.saved, ["matched", "unclear", "notFound", "missing"]);
    if (!Object.values(result.saved).every(count)) throw Error();
  }
  if ((result.state === "ready" && !result.check) || (result.state === "saved" && !result.saved)) throw Error();
}

export const countyBusy = result => BUSY.includes(result.state);

/** The runner's side: one step, then it waits while the app reads or saves the list. */
export async function runCounty({ step, ...args }, invoke, wait) {
  if (mcad(step)) {
    exact(args, []);
    if (step === "mcadStart" || step === "mcadRetry") {
      const started = invoke(step === "mcadRetry" ? "mcadSync:agentRetry" : "mcadSync:agentStart", {});
      exact(started, ["ok"]);
      if (started.ok !== true) throw Error();
    }
  } else if (step === "part") {
    const { received } = invoke("recordFiles:agentPart", args);
    if (!count(received) || received > args.of) throw Error();
    if (received < args.of) return { received };
  } else if (step === "save" && invoke("recordFiles:agentSave", args)?.saving !== true) throw Error();
  const status = () => {
    if (!mcad(step)) return invoke("recordFiles:agentStatus", { importId: args.importId });
    const result = invoke("mcadSync:agentStatus", {});
    validateCountyResult({ step }, result);
    return result;
  };
  let result = status();
  for (let i = 0; i < 30 && countyBusy(result); i++) {
    await wait(4000);
    result = status();
  }
  return result;
}
