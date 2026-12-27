// This is the entire input surface of both research endpoints. In particular,
// an agent cannot choose the account, list, source label or contact status.
import { containsImportKey, prepareSmartRow, SMART_CHUNK, type SmartRow } from "./smartImport";

export type AgentRow = Pick<SmartRow, "company" | "phone" | "person" | "title" | "website" |
  "email" | "emailKind" | "city" | "address" | "state" | "zip" | "research" | "notes"> & { sources: string[] };
const text = (maxLength: number, description?: string) => ({
  type: "string", minLength: 1, maxLength, ...(description ? { description } : {}),
});
const props = {
  company: text(160, "Business name, one office per row."),
  phone: text(40, "Published US office number. Required for the Calls queue."),
  website: text(300), city: text(80), address: text(200), state: text(50), zip: text(16),
  person: text(120, "Published decision maker's full name. Omit if unknown."),
  title: text(120, "Role of the named person."),
  email: text(254, "One published business address. Supply emailKind with it."),
  emailKind: { type: "string", enum: ["direct", "company"], description: "Use direct only for the named person's published work address." },
  research: text(4000, "Factual research for the rep."), notes: text(500, "Call notes or a suggested opener."),
  sources: { type: "array", items: { type: "string", pattern: "^https://", maxLength: 500 },
    minItems: 1, maxItems: 10, description: "Public HTTPS pages supporting the supplied details." },
};
const idPattern = "^[a-zA-Z0-9_-]{8,64}$";
export const agentInputSchema = {
  type: "object", required: ["batchId", "rows"], additionalProperties: false,
  properties: {
    batchId: { type: "string", pattern: idPattern, description: "New unique ID for each batch. Keep it and its rows unchanged on retries." },
    rows: { type: "array", minItems: 1, maxItems: SMART_CHUNK, items: {
      type: "object", properties: props, additionalProperties: false, required: ["company", "sources"],
      description: "Include at least one of phone, email or website. Omit unknown fields.",
    } },
  },
};

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// Unattended imports do not get a manual review. A routing suggestion
// belongs in notes, never in the person field that stops future lookups.
function looksNamed(name: string) {
  return /^[\p{L}\p{M} .’'-]+$/u.test(name) && /[\p{L}\p{M}.] +\p{L}/u.test(name) &&
    !/\b(owner|president|director|manager|chief|office|team|dept|department|founder|sales|operations|staff|ceo|cfo|unknown|unavailable|tbd|not listed|not found|not published|decision maker)\b/i.test(name);
}

function validRow(row: unknown): row is AgentRow {
  if (!object(row) || typeof row.company !== "string" || !Array.isArray(row.sources) ||
      !row.sources.length || row.sources.length > 10 ||
      !row.sources.every(s => typeof s === "string" && s.startsWith("https://") && s.length <= 500)) return false;
  for (const [key, value] of Object.entries(row)) {
    if (key === "sources") continue;
    if (!Object.prototype.hasOwnProperty.call(props, key) || typeof value !== "string" || !value.trim()) return false;
    const field = props[key as keyof typeof props];
    if ("maxLength" in field && value.length > field.maxLength) return false;
  }
  if (typeof row.person === "string" && !looksNamed(row.person)) return false;
  if (row.emailKind !== undefined && row.emailKind !== "direct" && row.emailKind !== "company") return false;
  if (!!row.email !== !!row.emailKind) return false;
  // Reuse the exact phone, email, person and source validation from Smart Import.
  return !prepareSmartRow({ ...row as AgentRow, trade: "other" }).issues.length;
}

export function parseAgentPayload(input: unknown): { batchId: string; rows: AgentRow[] } | null {
  if (!object(input) || Object.keys(input).length !== 2 ||
      typeof input.batchId !== "string" || !new RegExp(idPattern).test(input.batchId) || containsImportKey(input.batchId) ||
      !Array.isArray(input.rows) || !input.rows.length || input.rows.length > SMART_CHUNK ||
      !input.rows.every(validRow)) return null;
  return { batchId: input.batchId, rows: input.rows };
}
