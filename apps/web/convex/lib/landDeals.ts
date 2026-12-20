import type { Infer } from "convex/values";
import type { landDealInput, landDealEvent } from "../schema";

export type LandDealInput = Infer<typeof landDealInput>;
export type LandDealStage = LandDealInput["stage"];
export type LandComp = LandDealInput["comps"][number];
export type LandDeal = LandDealInput & {
  version: number;
  updatedAt: string;
  history: Infer<typeof landDealEvent>[];
};
export type LandDealSummary = Pick<LandDeal, "stage" | "askingCents" | "offerCents" | "followUp" | "updatedAt"> & {
  id: string;
  contactId: string;
  parcelId: string;
  cadId: string;
  acres?: number;
  tractAcres?: number;
  address: string;
  owner: string;
};

export const LAND_STAGE_LABELS: Record<LandDealStage, string> = {
  new: "New", contacted: "Contacted", interested: "Interested", negotiating: "Negotiating",
  offered: "Offer sent", contract: "Under contract", passed: "Passed",
};
export const MAX_COMPS = 20;
export const MAX_ACRES = 10_000_000;
export const MAX_CENTS = Number.MAX_SAFE_INTEGER;

// Reject dates which JavaScript rolls into the next month, such as 2026-02-30.
function validDay(day: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const parsed = new Date(day + "T00:00:00Z");
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day;
}

export function compError(comp: LandComp): string | undefined {
  if (!comp.address.trim() || comp.address.length > 250) return "Enter the address or parcel ID in 250 characters or less.";
  if (!comp.source.trim() || comp.source.length > 500) return "Enter the source of the closed sale in 500 characters or less.";
  if (!Number.isFinite(comp.acres) || comp.acres <= 0 || comp.acres > MAX_ACRES) return "Enter a positive acreage up to 10,000,000.";
  if (!Number.isSafeInteger(comp.priceCents) || comp.priceCents <= 0) return "Enter a positive sale price in dollars and cents.";
  if (!validDay(comp.soldOn) || comp.soldOn > new Date().toISOString().slice(0, 10)) return "Enter a valid sale date today or earlier.";
}

export function salesError(comps: LandComp[]): string | undefined {
  if (comps.length > MAX_COMPS) return `Use up to ${MAX_COMPS} comparable sales.`;
  const seen = new Set<string>();
  for (const [index, sale] of comps.entries()) {
    const error = compError(sale);
    if (error) return `Sale ${index + 1} — ${error}`;
    const key = sale.address.trim().toLowerCase().replace(/\s+/g, " ") + "|" + sale.soldOn;
    if (seen.has(key)) return `Check sale ${index + 1}. That location and closing date are already included.`;
    seen.add(key);
  }
}

export function dealError(input: LandDealInput, note?: string): string | undefined {
  for (const amount of [input.askingCents, input.offerCents, input.resaleCents, input.costsCents, input.profitCents]) {
    if (amount !== undefined && (!Number.isSafeInteger(amount) || amount < 0)) return "Enter nonnegative amounts in dollars and cents.";
  }
  if (input.followUp !== undefined && !validDay(input.followUp)) return "Choose a valid follow-up date.";
  if ((input.notes?.length ?? 0) > 4000) return "Keep deal notes within 4,000 characters.";
  if ((note?.length ?? 0) > 1000) return "Keep this update within 1,000 characters.";
  return salesError(input.comps);
}
