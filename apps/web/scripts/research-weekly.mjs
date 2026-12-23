// Both ends check the four weekly contracts. Never pass a caller-supplied
// function name, unrelated field or unvalidated response to the agent.
function fields(row, required, optional = []) {
  if (
    !row || typeof row !== "object" || Array.isArray(row) ||
    required.some(k => !Object.hasOwn(row, k)) ||
    Object.keys(row).some(k => !required.includes(k) && !optional.includes(k))
  ) throw Error();
}

function text(value, limit = 2000) {
  if (typeof value !== "string" || !value.trim() || value.length > limit) throw Error();
}

function count(n) {
  if (!Number.isInteger(n) || n < 1 || n > 25) throw Error();
}

function week({ date, revision }) {
  if (
    typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    new Date(date).toISOString().slice(0, 10) !== date ||
    !Number.isSafeInteger(revision) || revision < 1
  ) throw Error();
}

function search({ title, county, scout }) {
  text(title, 100);
  text(county, 60);
  fields(scout, ["prompt", "criteria", "offer"]);
  for (const value of Object.values(scout)) text(value);
}

export function validateWeekly(mode, input, raw = false) {
  const owner = ["company", "sender"];
  text(input.company);
  text(input.sender);
  if (mode === "--weekly-register") {
    fields(input, [...owner, "sourceTitle", "target", "active"]);
    text(input.sourceTitle, 100);
    count(input.target);
    if (typeof input.active !== "boolean") throw Error();
  } else if (mode === "--weekly-due") {
    fields(input, owner);
  } else {
    fields(input.weekly, ["date", "revision"]);
    week(input.weekly);
    if (mode === "--weekly-empty") {
      fields(input, [...owner, "weekly"]);
    } else if (mode === "--weekly-save") {
      const fromRows = raw && Object.hasOwn(input, "prospects");
      fields(input, [...owner, "weekly", "title", "county", "scout", fromRows ? "prospects" : "csv"]);
      search(input);
      if (fromRows) {
        if (!Array.isArray(input.prospects)) throw Error();
        count(input.prospects.length);
        for (const row of input.prospects) {
          fields(row, ["Prospect", "Email", "Subject", "Body", "Fit", "Source"]);
          for (const value of Object.values(row)) text(value, 4000);
        }
      } else text(input.csv, 44000);
    } else throw Error();
  }
}

export function validateDue(result) {
  if (result.due === false) {
    fields(result, ["due", "reason"]);
    text(result.reason);
    return;
  }
  fields(result, ["due", "title", "county", "scout", "target", "weekly", "exclude"], ["truncated", "domains"]);
  if (result.due !== true || ("truncated" in result && typeof result.truncated !== "boolean")) throw Error();
  search(result);
  count(result.target);
  fields(result.weekly, ["date", "revision"]);
  week(result.weekly);
  for (const list of [result.exclude, result.domains ?? []]) {
    if (!Array.isArray(list)) throw Error();
    for (const item of list) text(item);
  }
}
