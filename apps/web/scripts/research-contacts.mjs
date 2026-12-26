// Check the same bounded contact suggestions on both sides of the private channel.
function fields(value, required, optional = []) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
    required.some(k => !Object.hasOwn(value, k)) ||
    Object.keys(value).some(k => !required.includes(k) && !optional.includes(k))) throw Error();
}

function text(value, limit) {
  if (typeof value !== "string" || !value || value !== value.trim() ||
    value.length > limit || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)) throw Error();
}

const suggestion = edit => edit.name + ", " + edit.title;

export function validateContactInput(input) {
  fields(input, ["company", "apply", "edits"]);
  const { company, apply, edits } = input;
  if (company !== "Webb Leads" || typeof apply !== "boolean" ||
    !Array.isArray(edits) || edits.length < 1 || edits.length > 7) throw Error();
  const phones = new Set();
  for (const edit of edits) {
    fields(edit, ["business", "phone", "expectedRole", "name", "title"]);
    if (typeof edit.phone !== "string" || !/^[0-9]{10}$/.test(edit.phone) ||
      phones.has(edit.phone)) throw Error();
    phones.add(edit.phone);
    text(edit.business, 160);
    text(edit.expectedRole, 100);
    text(edit.name, 70);
    text(edit.title, 60);
    text(suggestion(edit), 120);
    if (!/^[\p{L}\p{M} .’'-]+$/u.test(edit.name) || !/\p{L} +\p{L}|\. +\p{L}/u.test(edit.name) ||
      !/^[\p{L}\p{M} ,&/-]+$/u.test(edit.title)) throw Error();
  }
}

export function validateContactReplyKey(replyTo) {
  fields(replyTo, ["kty", "crv", "x", "y"]);
}

export function validateContactWrite({ edits }, result) {
  fields(result, ["checked"]);
  if (result.checked !== edits.length) throw Error();
}

export function validateContactResult({ edits, apply }, result) {
  fields(result, ["rows"]);
  if (!Array.isArray(result.rows) || result.rows.length !== edits.length) throw Error();
  for (const [i, row] of result.rows.entries()) {
    fields(row, ["phone", "status"], ["ask"]);
    if (row.phone !== edits[i].phone || !["ready", "verified", "conflict"].includes(row.status) ||
      (apply && row.status !== "verified") ||
      (row.status === "verified" && row.ask !== suggestion(edits[i]))) throw Error();
    if (row.status !== "conflict" || Object.hasOwn(row, "ask")) text(row.ask, 120);
  }
}
