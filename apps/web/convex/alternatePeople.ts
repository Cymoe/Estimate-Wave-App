// Server-only evidence for the active lookup. The officer list is ephemeral
// and comes from this entity's own approved Comptroller search.
import { v, type ObjectType } from "convex/values";
import type { RegisteredQuery } from "convex/server";
import { internalQuery } from "./_generated/server";
import type { PersonEvidence } from "./lib/personAlternatives";
import { personRecords } from "./lib/personRecords";
import { outreachPerson } from "./schema";
import { currentDiscovery } from "./waterfallDiscovery";

const scope = {
  job: v.object({
    contactId: v.id("outreachContacts"),
    queueId: v.id("outreachQueue"),
    listId: v.optional(v.id("outreachLists")),
  }),
  fields: v.array(v.union(v.literal("phone"), v.literal("email"), v.literal("person"))),
  identity: v.optional(v.string()),
  officers: v.optional(v.array(outreachPerson)),
};
type Result = (PersonEvidence & { identity: string }) | null;
export const records: RegisteredQuery<"internal", ObjectType<typeof scope>, Promise<Result>> = internalQuery({
  args: scope,
  handler: async (ctx, args) => {
    const live = await currentDiscovery(ctx, args);
    if (!live?.contact.company || !live.county) return null;
    const evidence = await personRecords(ctx, live.contact, live.county, args.officers);
    return evidence.blocked ? null : { ...evidence, identity: live.identity };
  },
});
