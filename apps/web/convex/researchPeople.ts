// The research column's answers to "who runs this company", turned into decision makers: Claude reads each answer
// (no web search, no lookup) and names the person only when the answer cites a record or the company's own site.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction } from "./_generated/server";
import { personFromResearch } from "./lib/research";

/**
 * For the companies on one list whose research answer names who runs them, and that still have no decision maker.
 * Counts only, so the result can land in a public log. `dryRun` reads the answers but writes nothing.
 * `npx convex run researchPeople:namePeopleFromResearch '{"title":"Company investors with 5+"}'`.
 */
export const namePeopleFromResearch = internalAction({
  args: { title: v.string(), dryRun: v.optional(v.boolean()) },
  handler: async (ctx, { title, dryRun = false }) => {
    const rows = await ctx.runQuery(internal.outreach.researchedWithoutPerson, { title });
    if (rows === null) return { error: "No single list starts with that", checked: 0, named: 0, notNamed: 0, failed: 0, dryRun };
    if (!process.env.ANTHROPIC_API_KEY) return { error: "ANTHROPIC_API_KEY isn't set", checked: rows.length, named: 0, notNamed: 0, failed: 0, dryRun };
    let named = 0;
    let notNamed = 0;
    let failed = 0;
    // Why the rest weren't named, as counts: no pages cited, nobody named in the answer, or a company or a lone name.
    const why: Record<string, number> = {};
    for (const r of rows) {
      try {
        const person = await personFromResearch(r.company, r.answer, r.sources, undefined, (w) => (why[w] = (why[w] ?? 0) + 1));
        if (!person) {
          notNamed++;
          continue;
        }
        if (dryRun || (await ctx.runMutation(internal.outreach.setPersonFromResearch, { contactId: r.contactId, ...person }))) named++;
      } catch {
        failed++;
      }
    }
    return { checked: rows.length, named, notNamed, failed, dryRun, ...(notNamed ? { why } : {}) };
  },
});
