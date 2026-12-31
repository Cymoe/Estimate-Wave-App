// A read-only check that lists moved to a real estate account arrived whole. Counts only, never a name or number.
const exact = (value, keys) => {
  if (!value || typeof value !== "object" || Object.keys(value).sort().join() !== [...keys].sort().join()) throw Error();
};
const groups = {
  progress: ["lists", "unfinished", "short"],
  seen: ["owners", "phones", "emails", "notes"],
  missing: ["lists", "owners", "warnings", "skips", "texts", "deals", "optOuts"],
};

export function validateMovesInput(input) {
  exact(input, ["company"]);
  if (typeof input.company !== "string" || !input.company.trim() || input.company.length > 100) throw Error();
}

export function validateMovesResult(_, result) {
  exact(result, Object.keys(groups));
  for (const [name, keys] of Object.entries(groups)) {
    exact(result[name], keys);
    if (keys.some(k => !Number.isSafeInteger(result[name][k]) || result[name][k] < 0)) throw Error();
  }
}

/** Reads every page and adds them up. */
export function checkMoves({ company }, invoke) {
  let next = { at: 0, cursor: null }, total;
  for (let page = 0; next; page++) {
    if (page >= 400) throw Error();
    const { next: after, ...counts } = invoke("moveLists:check", { company, ...next });
    validateMovesResult(null, counts);
    if (total) for (const name of ["seen", "missing"]) for (const k of groups[name]) counts[name][k] += total[name][k];
    total = counts;
    next = after;
  }
  return total;
}
