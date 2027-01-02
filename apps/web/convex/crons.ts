import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();

// Read only sent Outreach threads, and only after separate read consent.
crons.interval("check authorized inbox replies", { minutes: 5 }, internal.inboxGmailSync.poll, {});

// Isolate each run. Its own Central schedule, verified account and settings
// are checked again in the same transaction as the work.
for (const kind of ["recovery", "reactivation", "development"] as const) {
  crons.hourly(`Webb Leads ${kind} review`, { minuteUTC: 0 }, internal.opsAutomations.scheduled, { kind });
}

// Marketplace leads nobody bought in a week move to the Vault, and stay there
// until someone claims them.
crons.hourly("age leads", { minuteUTC: 7 }, internal.marketplace.ageLeads, {});

// A sold lead with no "Got it" after 15 minutes during hours gets staff an email, once.
crons.interval("chase Got it", { minutes: 5 }, internal.delivery.escalateOverdue, {});

// Clips shared to the Ads library's Google Drive folder, brought in by the runner (adDrive.ts).
crons.interval("watch the ad clips folder", { minutes: 10 }, internal.adDrive.poll, {});

// New leads from the Meta instant forms into intake, every few minutes (metaLeads.ts): a lead is called fast.
crons.interval("take in Meta form leads", { minutes: 3 }, internal.metaLeads.pull, {});

// Midland's permit feed, once a day (lib/permits.ts).
crons.daily(
  "sync Midland permits",
  { hourUTC: 6, minuteUTC: 10 },
  internal.permits.syncMidland,
  {},
);

// Builders and job value for new permits, from the city's permit portal (lib/energov.ts).
crons.interval("look up Midland permit builders", { hours: 1 }, internal.permits.lookUpMidlandDetails, {});

// Who runs the business at each Midland address, from the Comptroller's sales-tax permits (lib/outlets.ts), weekly, before the roll.
crons.weekly("sync Midland outlets", { dayOfWeek: "sunday", hourUTC: 6, minuteUTC: 50 }, internal.outlets.syncMidland, {});

// Who sells Midland's homes: TREC's active agents and brokers (lib/realtors.ts), weekly, before the roll.
crons.weekly("sync Midland realtors", { dayOfWeek: "sunday", hourUTC: 6, minuteUTC: 55 }, internal.realtors.syncMidland, {});

// Who owns each Midland home, from the appraisal roll (lib/parcels.ts), weekly.
crons.weekly(
  "sync Midland owners",
  { dayOfWeek: "sunday", hourUTC: 7, minuteUTC: 20 },
  internal.parcels.syncMidland,
  {},
);

// How much of Midland's land the flood zones and wetlands cover (landHazards.ts), weekly, after the roll and the owners built from it.
crons.weekly("check Midland land for flood zones and wetlands", { dayOfWeek: "sunday", hourUTC: 9, minuteUTC: 40 }, internal.landHazards.sync, {});

// Odessa's and Lubbock's agents and brokers, then their owners (each roll read rebuilds its county's Outreach owners), weekly.
crons.weekly("sync Ector realtors", { dayOfWeek: "sunday", hourUTC: 7, minuteUTC: 35 }, internal.realtors.syncCounty, { county: "Ector" });
crons.weekly("sync Lubbock realtors", { dayOfWeek: "sunday", hourUTC: 7, minuteUTC: 37 }, internal.realtors.syncCounty, { county: "Lubbock" });
crons.weekly("sync Ector owners", { dayOfWeek: "sunday", hourUTC: 7, minuteUTC: 40 }, internal.parcels.syncCounty, { county: "Ector" });
crons.weekly("sync Lubbock owners", { dayOfWeek: "sunday", hourUTC: 8, minuteUTC: 10 }, internal.parcels.syncCounty, { county: "Lubbock" });
// Abilene's (Taylor County), the same way.
crons.weekly("sync Taylor realtors", { dayOfWeek: "sunday", hourUTC: 7, minuteUTC: 39 }, internal.realtors.syncCounty, { county: "Taylor" });
crons.weekly("sync Taylor owners", { dayOfWeek: "sunday", hourUTC: 8, minuteUTC: 35 }, internal.parcels.syncCounty, { county: "Taylor" });

// Code violations, dilapidated buildings, demolition orders and stalled permits, restacked per home (lib/signals.ts).
crons.daily(
  "sync Midland distress signals",
  { hourUTC: 6, minuteUTC: 40 },
  internal.signals.syncMidland,
  {},
);

// The morning's permits and code cases onto the Outreach owners (outreachRefresh.ts), between the weekly rebuilds.
crons.daily("refresh Outreach records", { hourUTC: 7, minuteUTC: 0 }, internal.outreachRefresh.refresh, {});
// Then the companies' saved lists: each one whose records changed picks up the owners who newly match it (outreach.refreshList).
// After the morning's pass above and Sunday's rebuilds; a rebuild that lands later is caught the next morning.
crons.daily("refresh Outreach lists", { hourUTC: 9, minuteUTC: 15 }, internal.outreach.refreshLists, {});

// Outreach emails whose time has come, from each company's own Gmail (emailOutreach.ts).
crons.interval("send outreach emails", { minutes: 5 }, internal.emailOutreach.sendDue, {});

// The lookup queue starts itself (after a request, when a lookup ends); this
// is the safety net should that chain ever break. One small read when empty.
// What each Smartlead mailbox may send today: up a step a week, down when too many bounce (toolRamp.ts).
crons.daily("raise sending limits", { hourUTC: 11, minuteUTC: 20 }, internal.toolRamp.daily, {});

crons.interval("outreach lookup queue", { minutes: 5 }, internal.outreach.pump, {});
// A new key or a credit refill never authorizes an owner lookup. Retry runs
// start from the staff review actions in Outreach, not a periodic scanner.

// Check the local due date daily. Only fetch the ZIP on the enabled three-month schedule or a retry.
crons.daily("Midland appraisal district delinquent taxes", { hourUTC: 12, minuteUTC: 12 }, internal.mcadSync.due, {});

// County records asked for again, three months on: only where staff switched that on, and only once the office answered
// the last time (recordRequests.ts).
crons.daily("ask counties for records again", { hourUTC: 15, minuteUTC: 37 }, internal.recordRequests.repeatDue, {});

// Reminder emails to clients who haven't signed their estimate (followUps.ts).
crons.hourly("remind clients about estimates", { minuteUTC: 23 }, internal.followUps.send, {});

// Ads (ads.ts): every morning pulls what Meta reports on the live ones. (The Monday batch that drafted a week of
// video ads is gone: the owner makes ads one set at a time, Nov 2026.)
// Every hour, one look at Meta's ad set: ads the owner deleted there are set aside here, and ones made by hand in
// Ads Manager are listed, so the app's count matches Meta's.
crons.interval("keep ads in step with Meta", { hours: 1 }, internal.ads.syncWithMeta, {});
crons.daily("pull ad insights", { hourUTC: 9, minuteUTC: 35 }, internal.ads.pullInsights, {});
// Mondays: search every trade's niche in Meta's Ad Library (only when the switch in Ops → Ads → Settings is on).
crons.weekly("niche research", { dayOfWeek: "monday", hourUTC: 10, minuteUTC: 0 }, internal.ads.researchRun, { everyTrade: true });
// Ads read by a real voice actor (voiceActors.ts): every half hour, take in the reads Bunny Studio has sent back.
crons.interval("take in voice actor reads", { minutes: 30 }, internal.voiceActors.checkOrders, {});

// The office line (agent.ts): each company's morning brief at its time, and asks nobody answered expire.
crons.interval("office line briefs", { minutes: 15 }, internal.agent.morningBriefs, {});

// Recruiting (recruiting/): Jordan's follow-ups after silence, then ghosted; Monday's client reports, then the recruiting ad batches.
crons.hourly("recruiting: follow up on silence", { minuteUTC: 41 }, internal.recruiting.followups.sweep, {});
crons.weekly("recruiting: client report", { dayOfWeek: "monday", hourUTC: 13, minuteUTC: 13 }, internal.recruiting.reports.sendWeekly, {});
crons.weekly("recruiting: ad batch", { dayOfWeek: "monday", hourUTC: 14, minuteUTC: 7 }, internal.recruiting.adAgent.weekly, {});

// The lead assistant (leadAgent/): follow-ups to homeowners who went quiet, then closed as no reply. Does nothing while it is off.
crons.hourly("lead assistant: follow up on silence", { minuteUTC: 47 }, internal.leadAgent.followups.sweep, {});

// Lead buyers stuck at a step (funnel.ts): approved but not signed in, signed in but not funded, funded but no bids.
// Each hears its next step at day 2 and day 5 of being stuck, mid-morning Central.
crons.daily("lead buyers: remind the stuck", { hourUTC: 15, minuteUTC: 23 }, internal.funnel.remind, {});

export default crons;
