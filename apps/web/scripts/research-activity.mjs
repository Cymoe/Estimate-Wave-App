// A read-only, narrowly scoped check for the owner's daily sales calls.
// Validate the same contracts before and after crossing the private channel.
function fields(value, required, optional = []) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
    required.some(k => !Object.hasOwn(value, k)) ||
    Object.keys(value).some(k => !required.includes(k) && !optional.includes(k))) throw Error();
}

const phone = value => typeof value === "string" && /^[0-9]{10}$/.test(value);
const company = value => typeof value === "string" && value.trim().length > 0 && value.length <= 160;
const timestamp = value => typeof value === "string" && new Date(value).toISOString() === value;
const finalStates = ["callback", "interested", "not_interested", "wrong_number", "do_not_call"];
const statuses = [...finalStates, "absent", "blocked", "to_call"];
const outcomes = [...finalStates, "voicemail", "no_answer"];

export function validateActivityInput(input) {
  fields(input, ["company", "phones"]);
  const { phones } = input;
  if (input.company !== "Webb Leads" || !Array.isArray(phones) || phones.length > 10 ||
    !phones.every(phone) || new Set(phones).size !== phones.length) throw Error();
}

export function validateActivityResult({ phones }, result) {
  fields(result, ["date", "rows", "callbacks"]);
  const { date, rows, callbacks } = result;
  if (typeof date !== "string" || !/^\d{4}-\d\d-\d\d$/.test(date) ||
    new Date(date).toISOString().slice(0, 10) !== date ||
    !Array.isArray(rows) || rows.length !== phones.length ||
    !Array.isArray(callbacks) || callbacks.length > 5) throw Error();
  for (const [i, row] of rows.entries()) {
    fields(row, ["phone", "status", "attempts"], ["company", "outcome", "callbackAt", "outreachBrief"]);
    if (row.phone !== phones[i] || !statuses.includes(row.status) ||
      !Number.isSafeInteger(row.attempts) || row.attempts < 0 ||
      (row.attempts > 0 ? !outcomes.includes(row.outcome) : "outcome" in row) ||
      (row.status === "absent" && (row.attempts || "company" in row)) ||
      ("company" in row && !company(row.company)) ||
      ("outreachBrief" in row && (row.outreachBrief !== true || !company(row.company))) ||
      (row.status === "callback" ? !timestamp(row.callbackAt) : "callbackAt" in row)) throw Error();
  }
  for (const cb of callbacks) {
    fields(cb, ["phone", "company", "callbackAt"]);
    if (!phone(cb.phone) || !company(cb.company) || !timestamp(cb.callbackAt)) throw Error();
  }
  if (new Set(callbacks.map(c => c.phone)).size !== callbacks.length) throw Error();
}
