// The tools that come with a Webb Leads account: Estimates, the Price Book, Projects, Outreach and the Vault.
// A company gets them, for good, once it has loaded the lead minimum in real money (or the owner unlocks it by
// hand). There is no monthly fee and no trial.
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { MIN_FUNDING_CENTS } from "./funding";

/** What one older lead costs to claim from the Vault. */
export const VAULT_CLAIM_CENTS = 1500;

/** Whether the company has the tools. */
export const toolsUnlocked = (organization: Pick<Doc<"organizations">, "toolsUnlockedAt"> | null | undefined): boolean =>
  Boolean(organization?.toolsUnlockedAt);

/** The tools as pages show them. */
export const toolsSummary = (organization: Doc<"organizations">) => ({
  unlocked: toolsUnlocked(organization),
  by: organization.toolsUnlockedBy ?? null,
  at: organization.toolsUnlockedAt ?? null,
  claimCents: VAULT_CLAIM_CENTS,
  minimumCents: MIN_FUNDING_CENTS,
});

/** Real money a company has loaded, ever: card, bank, or a payment recorded by hand. Never demo or play money. */
export async function loadedCents(ctx: Pick<QueryCtx, "db">, organization: Doc<"organizations">): Promise<number> {
  if (organization.isSample) return 0;
  const rows = await ctx.db
    .query("walletTransactions")
    .withIndex("by_organization", (q) => q.eq("organizationId", organization._id))
    .collect();
  return rows.filter((t) => t.type === "top_up" && !t.isSample && t.method !== "Demo").reduce((sum, t) => sum + t.amountCents, 0);
}

/** After money lands: a company that has now loaded the minimum gets the tools, once and for good. */
export async function unlockIfFunded(ctx: MutationCtx, organizationId: Id<"organizations">): Promise<boolean> {
  const organization = await ctx.db.get(organizationId);
  if (!organization || toolsUnlocked(organization)) return false;
  if ((await loadedCents(ctx, organization)) < MIN_FUNDING_CENTS) return false;
  await ctx.db.patch(organizationId, { toolsUnlockedAt: new Date().toISOString(), toolsUnlockedBy: "funded" });
  return true;
}
