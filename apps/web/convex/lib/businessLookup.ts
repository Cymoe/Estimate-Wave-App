import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";

export type BusinessFields = Record<Doc<"outreachQueue">["fields"][number], boolean> & {
  caller?: Doc<"outreachContacts">["person"];
};

// Imported companies keep their saved data even if an old lookup cell was
// left locked, failed or unchecked. The call card can also hold a confirmed
// contact. Never infer one from a script, a role suggestion or another account.
export async function savedBusinessFields(ctx: QueryCtx, c: Doc<"outreachContacts">) {
  if (!c.key.startsWith("business:")) return;
  const fields: BusinessFields = {
    person: Boolean(c.person?.name.trim() && !c.enrichment?.person.simulated),
    phone: Boolean(c.phones?.length && !c.enrichment?.phone.simulated),
    email: Boolean(c.emails?.length && !c.enrichment?.email.simulated),
    research: Boolean(c.research?.answer.trim() && !c.enrichment?.research?.simulated),
  };
  const office = c.key.slice("business:".length);
  if (/^\d{10}$/.test(office) && (!fields.person || !fields.email || !fields.phone)) {
    const prospect = await ctx.db.query("prospects")
      .withIndex("by_phone", q => q.eq("organizationId", c.organizationId).eq("phone", office)).first();
    if (prospect?.contactId === c._id) {
      if (!fields.person && prospect.contactName?.trim()) {
        fields.person = true;
        fields.caller = { name: prospect.contactName.trim(), source: "call" };
      }
      fields.phone = true;
      fields.email ||= Boolean(prospect.email?.trim());
    }
  }
  return fields;
}
