// Plans are review documents. Saving one cannot enroll a contact, approve a
// message or create a job, and is never evidence of a recipient's consent.
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query, type QueryCtx } from "./_generated/server";
import { thread } from "./inbox";
import { validateSelection } from "./inboxSmartlead";
import { fail, nowIso } from "./lib/access";
import { requireInbox } from "./lib/inboxAccess";
import { validEmail } from "./lib/individualProviders";
import { seenAs } from "./lib/ownersSeen";
import { requireList } from "./outreach";
import { inboxCampaignStep, inboxDelivery, inboxPersonal } from "./schema";

const scope = { organizationId: v.id("organizations"), listId: v.id("outreachLists") };
type Plan = Doc<"inboxCampaigns">;
type List = Pick<Plan, "organizationId" | "listId">;
const MAX_PLANS = 50;

async function openList(ctx: QueryCtx, { organizationId, listId }: List) {
  const owner = await requireInbox(ctx, organizationId);
  const list = await requireList(ctx, organizationId, listId);
  if (list.archivedAt) fail("INVALID", "Restore this list before working on its campaigns.");
  const rows = await ctx.db
    .query("inboxCampaigns")
    .withIndex("by_list", (q) => q.eq("organizationId", organizationId).eq("listId", listId))
    .order("desc")
    .take(MAX_PLANS);
  return { owner, rows };
}

// Retain the original selection on read, including IDs removed since save.
// The live inbox supplies the current details. A stale selection can't be resaved.
function present({ _id, name, contactIds, steps, personal, delivery, revision, updatedAt }: Plan) {
  return { id: _id, name, contactIds, steps, personal, delivery, revision, updatedAt };
}

export const plans = query({
  args: scope,
  handler: async (ctx, args) => (await openList(ctx, args)).rows.map(present),
});

function validateSteps(steps: Plan["steps"]) {
  if (!steps.length || steps.length > 6) fail("INVALID", "Add one to six campaign steps.");
  return steps.map(({ channel, day, subject, body }, i) => {
    if (!Number.isInteger(day) || day > 30 || (i === 0 ? day !== 1 : day < steps[i - 1].day))
      fail("INVALID", "Start on day 1 and keep steps in order through day 30.");
    subject = subject.trim();
    body = body.trim();
    if ((channel === "email" && !subject) || subject.length > 150 || /[\r\n]/.test(subject))
      fail("INVALID", "Use a one-line email subject of up to 150 characters.");
    if (!body || body.length > 2000) fail("INVALID", "Give each step a message of up to 2,000 characters.");
    return { channel, day, subject, body };
  });
}

// Personal copy is a snapshot of one exact email, never a new template or
// a replacement for an existing research draft. Recheck the recipient below.
function validatePersonal(personal: Plan["personal"], contactIds: Plan["contactIds"], steps: Plan["steps"]) {
  if (!personal?.length) return undefined;
  if (personal.length > 100) fail("INVALID", "Save up to 100 personalized emails per campaign.");
  const seen = new Set<string>();
  return personal.map(({ contactId, step, to, subject, body }) => {
    const key = contactId + ":" + step;
    if (!contactIds.includes(contactId) || !Number.isInteger(step) || steps[step]?.channel !== "email" || seen.has(key))
      fail("INVALID", "Choose one personal message per selected contact and email step.");
    seen.add(key);
    const address = validEmail(to);
    if (!address || /[\r\n\u2028\u2029]/.test(to)) fail("INVALID", "Check the recipient of each personalized email.");
    if (!subject.trim() || subject.length > 150 || /[\r\n\u2028\u2029]/.test(subject) || !body.trim() || body.length > 2000)
      fail("INVALID", "Check the subject and message of each personalized email.");
    if (/\{\{|\}\}|\[name needed\]/i.test(subject + "\n" + body))
      fail("INVALID", "Replace all placeholders in personalized emails.");
    return { contactId, step, to: address, subject, body };
  });
}

// This is a proposed limit per sender. The mailbox snapshot must be current,
// and a saved plan can never raise a sender's actual provider limit.
async function validateDelivery(
  ctx: QueryCtx,
  organizationId: Plan["organizationId"],
  userId: Plan["by"],
  steps: Plan["steps"],
  delivery: Plan["delivery"],
) {
  if (!delivery) return;
  const { revision, mailboxIds, start, increase, cap } = delivery;
  if (!steps.some((s) => s.channel === "email")) fail("INVALID", "Choose an email step before selecting senders.");
  if (
    !Number.isSafeInteger(revision) ||
    revision < 1 ||
    !mailboxIds.length ||
    mailboxIds.length > 10 ||
    new Set(mailboxIds).size !== mailboxIds.length ||
    mailboxIds.some((id) => !Number.isSafeInteger(id) || id <= 0)
  )
    fail("INVALID", "Review the selected mailboxes.");
  if (
    ![start, increase, cap].every(Number.isInteger) ||
    start < 1 ||
    start > cap ||
    increase < 0 ||
    increase > cap ||
    cap > 200
  )
    fail("INVALID", "Choose whole-number limits up to 200 per mailbox, with both the start and increase within the cap.");
  const selected = await validateSelection(ctx, organizationId, userId, revision, mailboxIds);
  if (selected.some((box) => cap > box.cap)) fail("INVALID", "Use a daily cap within every selected mailbox's limit.");
}

function sameDelivery(a: Plan["delivery"], b: Plan["delivery"]) {
  if (!a || !b) return a === b;
  return (
    a.revision === b.revision &&
    a.start === b.start &&
    a.increase === b.increase &&
    a.cap === b.cap &&
    a.mailboxIds.length === b.mailboxIds.length &&
    a.mailboxIds.every((id, i) => id === b.mailboxIds[i])
  );
}

function samePersonal(a: Plan["personal"] = [], b: Plan["personal"] = []) {
  return (
    a.length === b.length &&
    a.every(
      (m, i) =>
        m.contactId === b[i].contactId &&
        m.step === b[i].step &&
        m.to === b[i].to &&
        m.subject === b[i].subject &&
        m.body === b[i].body,
    )
  );
}

async function checkContact(
  ctx: QueryCtx,
  owner: Doc<"users">,
  { organizationId, listId }: List,
  contactId: Id<"outreachContacts">,
) {
  const [contact, member] = await Promise.all([
    ctx.db.get(contactId),
    ctx.db
      .query("outreachMembers")
      .withIndex("by_list_contact", (q) => q.eq("listId", listId).eq("contactId", contactId))
      .unique(),
  ]);
  if (
    member?.organizationId !== organizationId ||
    contact?.organizationId !== organizationId ||
    !contact.listIds.includes(listId) ||
    !seenAs(owner, contact)
  )
    fail("INVALID", "The audience changed. Remove contacts that are no longer on this list.");

  // Recheck the live Communications state inside this transaction so an
  // inbound reply between selecting contacts and saving puts the plan on hold.
  const { events, plan, truncated, email } = await thread(ctx, contact, "", "");
  if (plan.state === "blocked" || plan.state === "paused")
    fail("INVALID", "Remove blocked or paused contacts from the audience. See Communications for details.");
  const last = [...events].reverse().find((e) => !e.draft && e.channel !== "note" && e.direction !== "internal");
  if (last?.direction === "in" || plan.state === "done" || truncated)
    fail("INVALID", "Remove contacts on hold. Review replies, completed conversations and long histories in Communications.");
  const size = events.reduce((n, e) => n + e.body.length + (e.subject?.length ?? 0), 0);
  return { contactId, email: email?.trim().toLowerCase(), size };
}

export const save = mutation({
  args: {
    ...scope,
    id: v.optional(v.id("inboxCampaigns")),
    revision: v.number(),
    name: v.string(),
    contactIds: v.array(v.id("outreachContacts")),
    steps: v.array(inboxCampaignStep),
    personal: v.optional(v.array(inboxPersonal)),
    delivery: v.optional(inboxDelivery),
  },
  handler: async (ctx, args) => {
    const { id, revision, organizationId, listId, contactIds } = args;
    const { owner, rows } = await openList(ctx, args);
    const current = id && rows.find((r) => r._id === id);
    if (id && !current) fail("NOT_FOUND", "Open this campaign from its original list.");
    if (revision !== (current?.revision ?? 0)) fail("INVALID", "This campaign changed. Reopen it before saving.");
    const name = args.name.trim();
    if (!name || name.length > 80 || /[\r\n]/.test(name)) fail("INVALID", "Choose a campaign name of up to 80 characters.");
    if (!contactIds.length || contactIds.length > 100 || new Set(contactIds).size !== contactIds.length)
      fail("INVALID", "Choose 1 to 100 different contacts from this list.");
    const steps = validateSteps(args.steps);
    const personal = validatePersonal(args.personal, contactIds, steps);
    const delivery = args.delivery;
    await validateDelivery(ctx, organizationId, owner._id, steps, delivery);

    // One transaction guards both idempotent creates and conflicting edits.
    const duplicate = rows.find((r) => r._id !== id && r.name.toLowerCase() === name.toLowerCase());
    if (duplicate) {
      const same =
        !id &&
        duplicate.name === name &&
        sameDelivery(duplicate.delivery, delivery) &&
        samePersonal(duplicate.personal, personal) &&
        duplicate.contactIds.length === contactIds.length &&
        duplicate.contactIds.every((c, i) => c === contactIds[i]) &&
        duplicate.steps.length === steps.length &&
        duplicate.steps.every(
          (s, i) =>
            s.channel === steps[i].channel &&
            s.day === steps[i].day &&
            s.subject === steps[i].subject &&
            s.body === steps[i].body,
        );
      if (!same) fail("INVALID", "Choose a different name or open the existing campaign on this list.");
    } else if (!current && rows.length >= MAX_PLANS) {
      fail("INVALID", "This list has 50 plans. Edit an existing campaign.");
    }
    const values = { name, contactIds, steps, personal, delivery, revision: revision + 1, updatedAt: nowIso(), by: owner._id };
    if (!duplicate) {
      // Plans are read together. Keep headroom for both the document envelope
      // and live conversation reads in the same transaction on future edits.
      const encoder = new TextEncoder();
      const size = encoder.encode(JSON.stringify(values)).byteLength;
      const others = encoder.encode(JSON.stringify(rows.filter((r) => r._id !== id))).byteLength;
      if (size > 768 * 1024 || others + size > 6 * 1024 * 1024)
        fail("INVALID", "This draft or list has too much saved copy. Shorten the messages or use a smaller group.");
    }

    // Eight at a time, like the inbox. Leave room under Convex's transaction
    // size limit for the contact rows, plan bodies and multibyte characters.
    const addresses = new Set<string>();
    let characters = 0;
    for (let i = 0; i < contactIds.length; i += 8) {
      const batch = await Promise.all(contactIds.slice(i, i + 8).map((contactId) => checkContact(ctx, owner, args, contactId)));
      for (const { contactId, email, size } of batch) {
        if (personal?.some((m) => m.contactId === contactId && m.to !== email))
          fail("INVALID", "A recipient changed. Review the personalized email before saving.");
        if ((delivery || personal) && email) {
          if (addresses.has(email)) fail("INVALID", "Select only one contact per email address.");
          addresses.add(email);
        }
        characters += size;
      }
      if (characters > 2_000_000) fail("INVALID", "These conversations have a long history. Save a smaller group at a time.");
    }
    if (duplicate) return present(duplicate);

    // Explicit undefined removes obsolete personal copy or sender choices on edit.
    if (current) {
      await ctx.db.patch(current._id, values);
      return present({ ...current, ...values });
    }
    const newId = await ctx.db.insert("inboxCampaigns", { organizationId, listId, ...values });
    return present((await ctx.db.get(newId))!);
  },
});
