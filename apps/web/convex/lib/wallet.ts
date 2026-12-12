import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { fail, nowIso } from "./access";
import { refreshStandingFor } from "./standing";
import { unlockIfFunded } from "./tools";
import {
  type Auction,
  type Pricing,
  priceAt,
  pricingFor as pricingFrom,
} from "./auction";

type TransactionType = Doc<"walletTransactions">["type"];

export const DEFAULT_LEAD_PRICE_CENTS = 20000;

/**
 * What a typical lead costs a company, for "about N leads": halfway between
 * start and floor, averaged over its trades. The wallet and the payment page
 * both use this, so they agree.
 */
export function typicalLeadCents(pricings: Array<{ startCents: number; floorCents: number }>): number {
  if (pricings.length === 0) return DEFAULT_LEAD_PRICE_CENTS;
  return Math.round(pricings.reduce((sum, p) => sum + (p.startCents + p.floorCents) / 2, 0) / pricings.length);
}

/** "$5,000.00": the same shape the screens use, so a server message reads like the page. */
export const dollars = (cents: number) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** A trade's price row: its own, else the "default" row, else nothing. */
export async function leadPriceRow(
  ctx: QueryCtx | MutationCtx,
  jobType: string | undefined,
): Promise<Doc<"leadPrices"> | null> {
  for (const key of [jobType, "default"]) {
    if (!key) continue;
    const row = await ctx.db
      .query("leadPrices")
      .withIndex("by_job_type", (q) => q.eq("jobType", key))
      .unique();
    if (row) return row;
  }
  return null;
}

/** The drop schedule a lead for this trade is listed with. */
export async function pricingFor(
  ctx: QueryCtx | MutationCtx,
  jobType: string | undefined,
): Promise<Pricing> {
  const row = await leadPriceRow(ctx, jobType);
  return pricingFrom(row ?? { priceCents: DEFAULT_LEAD_PRICE_CENTS });
}

/** The schedule a lead is on: the one it was listed with, else its trade's today. */
export async function auctionFor(
  ctx: QueryCtx | MutationCtx,
  lead: Doc<"marketplaceLeads">,
): Promise<Auction> {
  if (lead.auction) return lead.auction;
  return { ...(await pricingFor(ctx, lead.jobType)), listedAt: lead.createdAt };
}

/** What a lead costs right now. */
export async function leadPriceCents(
  ctx: QueryCtx | MutationCtx,
  lead: Doc<"marketplaceLeads">,
): Promise<number> {
  return priceAt(await auctionFor(ctx, lead), Date.now()).priceCents;
}

/**
 * Records one change to a company's balance and updates the running total
 * in the same transaction. A charge that would take the balance below zero
 * is refused.
 */
export async function postTransaction(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  entry: {
    type: TransactionType;
    amountCents: number;
    createdBy: Id<"users">;
    marketplaceLeadId?: Id<"marketplaceLeads">;
    contactId?: Id<"outreachContacts">;
    method?: string;
    note?: string;
    isSample?: boolean;
  },
): Promise<number> {
  if (!Number.isInteger(entry.amountCents) || entry.amountCents === 0)
    fail("INVALID", "Enter an amount");
  const organization = await ctx.db.get(organizationId);
  if (organization === null) fail("NOT_FOUND", "Company not found");
  const balance = organization.walletBalanceCents ?? 0;
  const after = balance + entry.amountCents;
  if (after < 0) {
    fail(
      "INVALID",
      `Balance too low: ${dollars(-entry.amountCents)} needed, ${dollars(balance)} available`,
    );
  }
  const now = nowIso();
  await ctx.db.insert("walletTransactions", {
    organizationId,
    ...entry,
    balanceAfterCents: after,
    createdAt: now,
  });
  await ctx.db.patch(organizationId, {
    walletBalanceCents: after,
    updatedAt: now,
  });
  // A balance going up or down can move who leads where this company bids.
  await refreshStandingFor(ctx, organizationId);
  // Real money in: once the lead minimum has been loaded, the tools are the company's for good.
  if (entry.type === "top_up") await unlockIfFunded(ctx, organizationId);
  return after;
}

/** Whether money has ever been loaded onto the company's balance (a top-up, by card, bank or by hand). */
export async function hasLoadedMoney(ctx: Pick<QueryCtx, "db">, organizationId: Id<"organizations">): Promise<boolean> {
  const rows = await ctx.db
    .query("walletTransactions")
    .withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
    .collect();
  return rows.some((t) => t.type === "top_up");
}

