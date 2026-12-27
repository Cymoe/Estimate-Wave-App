// The owner client and the runner enforce the same bounded requests and replies.
import { fields, prospectList, text, web } from "./research-gaps.mjs";

function daily(input, keys) {
  fields(input, ["company", "date", ...keys]);
  const { company, date } = input;
  if (company !== "Webb Leads" || typeof date !== "string" || !/^\d{4}-\d\d-\d\d$/.test(date) ||
      new Date(date).toISOString().slice(0, 10) !== date) throw Error();
}

function count(value, max) {
  if (!Number.isSafeInteger(value) || value < 0 || value > max) throw Error();
}

function receipt(input, result, key) {
  fields(result, ["date", "remaining", "replenished", key]);
  if (result.date !== input.date) throw Error();
  count(result.remaining, 50);
  count(result.replenished, 5);
}

export function validateTodayInput(input) {
  daily(input, ["mode"]);
  if (!["morning", "afternoon"].includes(input.mode)) throw Error();
}

const limits = { city: 120, contactName: 160, contactTitle: 120, email: 254, notes: 500,
  blocked: 240, nextAction: 240, trade: 40 };
const optional = [...Object.keys(limits), "emailKind", "nextAt", "callbackAt", "outcome", "personSource", "emailSource", "website"];
const outcomes = ["callback", "interested", "not_interested", "wrong_number", "do_not_call", "voicemail", "no_answer"];

export function validateTodayResult(input, result) {
  receipt(input, result, "rows");
  if (!Array.isArray(result.rows) || result.rows.length > 5) throw Error();
  const seen = new Set();
  for (const row of result.rows) {
    fields(row, ["company", "phone", "attempts"], optional);
    text(row.company, 160);
    if (typeof row.phone !== "string" || !/^\d{10}$/.test(row.phone) || seen.has(row.phone)) throw Error();
    seen.add(row.phone);
    count(row.attempts, Number.MAX_SAFE_INTEGER);
    for (const [key, limit] of Object.entries(limits)) if (Object.hasOwn(row, key)) text(row[key], limit);
    if ("email" in row && !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(row.email)) throw Error();
    if ("emailKind" in row && !["company", "direct"].includes(row.emailKind)) throw Error();
    if ("outcome" in row && !outcomes.includes(row.outcome)) throw Error();
    for (const key of ["nextAt", "callbackAt"]) {
      if (Object.hasOwn(row, key) && (typeof row[key] !== "string" || new Date(row[key]).toISOString() !== row[key])) throw Error();
    }
    for (const key of ["personSource", "emailSource", "website"]) {
      if (Object.hasOwn(row, key)) web(row[key], true);
    }
  }
}

export function validateReplenishInput(input) {
  daily(input, ["csv", "contacts"]);
  const { company, csv, contacts } = input;
  prospectList({ company, csv, contacts });
  // The server cross-checks every CSV row against the sourced contacts and assigns the import ID.
  if (/\b\d{1,2}\s+·\s+.+?\.\s+Ask for /i.test(csv)) throw Error();
}

export function validateReplenishResult(input, result) {
  receipt(input, result, "added");
  if (result.added !== input.contacts.length || result.added > result.replenished || result.added > result.remaining) throw Error();
}

// GitHub truncates a check annotation at 4096 characters. Split only the
// already sealed Today response. Reassemble by position within a single
// verified job before passing it to the existing authenticated reply reader.
const partSize = 4000;
const maxPacket = 43000;
export function todayNotices(message) {
  if (/^key [A-Za-z0-9_-]+$/.test(message) && message.length <= partSize) return [message];
  const packet = /^sealed ([A-Za-z0-9_-]+)$/.exec(message)?.[1];
  if (!packet || packet.length > maxPacket) throw Error();
  if (packet.length <= partSize) return [message];
  const total = Math.ceil(packet.length / partSize);
  return Array.from({ length: total }, (_, i) =>
    `today ${i + 1}/${total} ${packet.length} ${packet.slice(i * partSize, (i + 1) * partSize)}`);
}

export function todayReceipt(notices) {
  if (notices.length === 1 && /^Research (?:key|sealed) [A-Za-z0-9_-]{1,4000}$/.test(notices[0]))
    return notices[0];
  if (notices.length < 2 || notices.length > Math.ceil(maxPacket / partSize)) throw Error();
  const parts = new Map();
  let length;
  for (const notice of notices) {
    const match = /^Research today ([1-9]\d?)\/([1-9]\d?) ([1-9]\d{3,4}) ([A-Za-z0-9_-]+)$/.exec(notice);
    if (!match) throw Error();
    const [, index, count, size, part] = match;
    const position = Number(index);
    length ??= Number(size);
    if (Number(size) !== length || length > maxPacket || Math.ceil(length / partSize) !== notices.length ||
      Number(count) !== notices.length || position > notices.length || parts.has(position) ||
      part.length !== Math.min(partSize, length - (position - 1) * partSize)) throw Error();
    parts.set(position, part);
  }
  return "Research sealed " + Array.from({ length: notices.length }, (_, i) => parts.get(i + 1)).join("");
}
