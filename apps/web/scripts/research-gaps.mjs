// Check both directions of the private roster and contact update channel.
import { createHash } from "node:crypto";

export function fields(value, required, optional = []) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
    required.some(k => !Object.hasOwn(value, k)) ||
    Object.keys(value).some(k => !required.includes(k) && !optional.includes(k))) throw Error();
}

export function text(value, limit) {
  if (typeof value !== "string" || !value || value !== value.trim() ||
    value.length > limit || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)) throw Error();
}

export function web(value, source) {
  text(value, source ? 400 : 500);
  if (!/^https?:\/\/[^/]/i.test(value) || /[\s\\]/u.test(value) || !URL.canParse(value)) throw Error();
  const url = new URL(value);
  if ((source && url.protocol !== "https:") || url.username || url.password) throw Error();
}

function businessPhone(row, seen) {
  text(row.business, 160);
  if (typeof row.phone !== "string" || !/^[0-9]{10}$/.test(row.phone) || seen.has(row.phone)) throw Error();
  seen.add(row.phone);
}

export function validateGapInput(input) {
  const roster = Object.hasOwn(input, "offset");
  fields(input, roster ? ["company", "trade", "offset"] : ["company", "trade", "apply", "edits"]);
  if (input.company !== "Webb Leads" || !["commercial hvac", "roofing"].includes(input.trade)) throw Error();
  if (roster) {
    if (!Number.isSafeInteger(input.offset) || input.offset < 0 || input.offset > 500) throw Error();
    return;
  }
  const { apply, edits } = input;
  if (typeof apply !== "boolean" || !Array.isArray(edits) || !edits.length || edits.length > 10) throw Error();
  const seen = new Set();
  for (const edit of edits) {
    fields(edit, ["business", "phone"], ["person", "email"]);
    businessPhone(edit, seen);
    if (!Object.hasOwn(edit, "person") && !Object.hasOwn(edit, "email")) throw Error();
    if (Object.hasOwn(edit, "person")) {
      fields(edit.person, ["name", "title", "source"]);
      const { name, title, source } = edit.person;
      text(name, 70);
      text(title, 60);
      if (!/^[\p{L}\p{M} .’'-]+$/u.test(name) || !/\p{L} +\p{L}|\. +\p{L}/u.test(name) ||
        !/^[\p{L}\p{M} ,&/-]+$/u.test(title)) throw Error();
      if (source === "call-guide") {
        if (input.trade !== "commercial hvac" || Object.hasOwn(edit, "email")) throw Error();
      } else web(source, true);
    }
    if (Object.hasOwn(edit, "email")) {
      fields(edit.email, ["address", "kind", "source"]);
      const { address, kind, source } = edit.email;
      text(address, 254);
      if (!["direct", "company"].includes(kind) || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(address) ||
        /(^\.|\.\.|\.@|@\.|\.$)/.test(address)) throw Error();
      web(source, true);
    }
  }
}

/** A daily list requires both sourced fields on every new business. Keep legacy import IDs stable. */
export function prospectList(input) {
  fields(input, ["company", "csv"], ["contacts"]);
  const { company, csv, contacts } = input;
  if (!company?.trim() || !csv?.trim()) throw Error();
  const identity = [company, csv];
  if (Object.hasOwn(input, "contacts")) {
    validateGapInput({ company, trade: "commercial hvac", apply: true, edits: contacts });
    if (contacts.length > 5 || contacts.some(c => !c.person || !c.email)) throw Error();
    identity.push(contacts);
  }
  const importId = "owner-" + createHash("sha256").update(JSON.stringify(identity)).digest("hex").slice(0, 32);
  return { ...input, importId };
}

export function validateGapResult(input, result) {
  if (Object.hasOwn(input, "offset")) {
    fields(result, ["rows", "next", "skipped"]);
    const { rows, next, skipped } = result;
    if (!Array.isArray(rows) || !Number.isSafeInteger(skipped) || skipped < 0 || rows.length + skipped > 20 ||
      (next !== null && (next !== input.offset + 20 || next > 500))) throw Error();
    const seen = new Set();
    for (const row of rows) {
      fields(row, ["business", "phone", "missingName", "missingEmail"], ["city", "website"]);
      businessPhone(row, seen);
      if (typeof row.missingName !== "boolean" || typeof row.missingEmail !== "boolean") throw Error();
      if (Object.hasOwn(row, "city")) text(row.city, 120);
      if (Object.hasOwn(row, "website")) web(row.website, false);
    }
    return;
  }
  fields(result, ["rows"]);
  if (!Array.isArray(result.rows) || result.rows.length !== input.edits.length) throw Error();
  for (const [i, row] of result.rows.entries()) {
    fields(row, ["phone", "status"]);
    if (row.phone !== input.edits[i].phone || !["ready", "verified", "conflict"].includes(row.status) ||
        (input.apply && row.status !== "verified")) throw Error();
  }
}
