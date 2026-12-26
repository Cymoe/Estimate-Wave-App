// Where each source stands on the path a lookup takes (contactWaterfall.ts). Shared by the counts and the Data sources page.
import { contactOrder, contactSource } from "./fieldPlan";

export type FlowField = "phone" | "email" | "person";
export type FlowStage = "records" | "free" | "paid" | "checks";

const RECORDS = ["roll", "district", "permits", "tx-comptroller", "saved-contact"];
const FREE = ["linked", "exa", "treg", "leadocean"];
const PEOPLE = ["opensosdata", "cobalt"];
const PHONE_CHECKS = ["trestle", "twilio", "tracerfy-dnc"];
const EMAIL_CHECKS = ["emailvalidation", "bouncelayer", "reoon", "zerobounce-free", "treg-verify", "zerobounce", "trestle"];

/** Where a source stands on the path for this field; undefined for one today's lookups never ask. */
export function stageOf(source: string, field: FlowField): FlowStage | undefined {
  if (RECORDS.includes(source)) return "records";
  if (FREE.includes(source)) return "free";
  if (field === "person") return PEOPLE.includes(source) ? "paid" : undefined;
  if ((field === "phone" ? PHONE_CHECKS : EMAIL_CHECKS).includes(source)) return "checks";
  return contactSource(source) ? "paid" : undefined;
}

/** Its turn within the stage. Only the paid ones are asked strictly one after another. */
export function turnOf(source: string): number {
  const order: readonly string[] = [...RECORDS, ...FREE, ...PEOPLE, ...contactOrder.map((s) => s.id), ...PHONE_CHECKS, ...EMAIL_CHECKS];
  return order.indexOf(source);
}
