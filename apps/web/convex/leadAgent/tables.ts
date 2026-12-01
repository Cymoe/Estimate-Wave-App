// The lead assistant: the conversation it holds with each homeowner who fills
// in a form, the visits it books, who asked it to stop, and its settings.
// Its own tables, spread into schema.ts, in the way recruiting's are.
import { defineTable } from "convex/server";
import { v } from "convex/values";

export const threadStatus = v.union(
  v.literal("active"), // the assistant is talking to them (or about to)
  v.literal("booked"), // a visit is on the calendar; the assistant still answers
  v.literal("handed_off"), // a person has it; the assistant stays quiet
  v.literal("opted_out"), // they asked us to stop
  v.literal("closed"), // no reply after the follow-ups, or not interested
);

export const channel = v.union(v.literal("sms"), v.literal("email"));

export const openHours = v.array(v.object({ day: v.number(), from: v.string(), to: v.string() }));

export const leadAgentTables = {
  // One conversation per intake lead.
  leadThreads: defineTable({
    intakeLeadId: v.id("intakeLeads"),
    status: threadStatus,
    // In Midland or Odessa: the business visits these itself. Others are qualified and passed to staff.
    ours: v.boolean(),
    // A person took the conversation: the assistant doesn't answer until it is resumed.
    paused: v.optional(v.boolean()),
    // While a reply is being written, later messages wait for it instead of starting another.
    replying: v.optional(v.boolean()),
    // Follow-ups sent since their last reply (0 to 3), and whether one is scheduled but not sent yet.
    nudges: v.number(),
    nudgePending: v.optional(v.boolean()),
    lastInboundAt: v.optional(v.string()),
    lastOutboundAt: v.optional(v.string()),
    // E.164, e.g. "+14325550100", and the address replies come from.
    phone: v.optional(v.string()),
    email: v.optional(v.string()),
    // The key in this conversation's reply address: r-<token>@REPLY_DOMAIN.
    replyToken: v.string(),
    // What the assistant has learned so far.
    learned: v.object({
      scope: v.optional(v.string()),
      size: v.optional(v.string()),
      ownsHome: v.optional(v.string()),
      address: v.optional(v.string()),
      timeline: v.optional(v.string()),
    }),
    // A line or two for staff.
    summary: v.optional(v.string()),
    handoffReason: v.optional(v.string()),
    closedReason: v.optional(v.string()),
    // The scheduled reminder, so a cancelled or moved visit can cancel it.
    jobIds: v.optional(v.array(v.id("_scheduled_functions"))),
    createdAt: v.string(),
  })
    .index("by_intake", ["intakeLeadId"])
    .index("by_phone", ["phone"])
    .index("by_email", ["email"])
    .index("by_reply_token", ["replyToken"])
    .index("by_status", ["status"]),

  // Every message in and out.
  leadMessages: defineTable({
    threadId: v.id("leadThreads"),
    direction: v.union(v.literal("in"), v.literal("out")),
    channel,
    body: v.string(),
    at: v.string(),
    by: v.union(v.literal("agent"), v.literal("person"), v.literal("homeowner")),
    // The staff member's first name, when a person sent it.
    byName: v.optional(v.string()),
    providerId: v.optional(v.string()),
    // Why it didn't go, when it didn't.
    error: v.optional(v.string()),
    // Logged, not sent: LEAD_SMS_MODE=simulate.
    simulated: v.optional(v.boolean()),
  }).index("by_thread", ["threadId", "at"]),

  // A homeowner who asked us to stop, by phone or by email: nothing goes to it again.
  leadOptOuts: defineTable({
    phone: v.optional(v.string()),
    email: v.optional(v.string()),
    at: v.string(),
  })
    .index("by_phone", ["phone"])
    .index("by_email", ["email"]),

  // Estimate visits: they live here only, no outside calendar.
  leadAppointments: defineTable({
    intakeLeadId: v.id("intakeLeads"),
    threadId: v.id("leadThreads"),
    start: v.string(),
    end: v.string(),
    address: v.string(),
    status: v.union(v.literal("booked"), v.literal("cancelled"), v.literal("done")),
    createdBy: v.union(v.literal("agent"), v.literal("person")),
    reminderSentAt: v.optional(v.string()),
    createdAt: v.string(),
  })
    .index("by_status_start", ["status", "start"])
    .index("by_thread", ["threadId"]),

  // One row. Without it everything is off: nothing is sent until the owner turns the assistant on.
  leadAgentSettings: defineTable({
    enabled: v.boolean(),
    // When it was last turned on: leads from before then are never written to.
    enabledAt: v.optional(v.string()),
    smsEnabled: v.boolean(),
    emailEnabled: v.boolean(),
    hours: openHours,
    visitMinutes: v.number(),
    timezone: v.string(),
    // Our own company: leads we keep (Midland and Odessa) go into its Leads, not onto the Lead Market.
    ownOrganizationId: v.optional(v.id("organizations")),
    // Email setup typed into the Lead assistant panel (leadAgent/email.ts). The key and the reply secret are sealed
    // with MAILBOX_KEY (lib/secretBox.ts) and never leave the server; only their last four characters are shown.
    emailKeyEnc: v.optional(v.string()),
    emailKeyLast4: v.optional(v.string()),
    // Who emails come from, e.g. "GoodFit Painting <hello@goodfitpainting.com>".
    emailFrom: v.optional(v.string()),
    // Replies come back to r-<token>@<replyDomain>, signed by the email service with the reply secret.
    replyDomain: v.optional(v.string()),
    replySecretEnc: v.optional(v.string()),
    replySecretLast4: v.optional(v.string()),
    updatedAt: v.string(),
  }),
};
