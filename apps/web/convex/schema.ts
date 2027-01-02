import { PROSPECT_OUTCOMES, PROSPECT_STATUSES } from "./lib/prospects";
import { defineSchema, defineTable } from "convex/server";
import { authTables } from "@convex-dev/auth/server";
import { v } from "convex/values";
import { recruitTables } from "./recruiting/tables";
import { leadAgentTables } from "./leadAgent/tables";
import { contentTables } from "./content/tables";
import { workflow } from "./lib/automationRules";
import { siteTables } from "./sites/tables";

/**
 * Webb Leads data model.
 *
 * Field names deliberately match the old MongoDB/Express API (camelCase for
 * estimates/invoices/clients/projects, snake_case for the price book) so the
 * existing React screens keep working unchanged on top of src/lib/api.ts.
 * Dates the old API returned as ISO strings are stored as ISO strings.
 */

export const userRole = v.union(
  v.literal("user"),
  v.literal("admin"),
  // Runs the Lead Market day to day (intake, confirming, sending): no company of their own.
  v.literal("staff"),
  // Phones homeowners from call lists (calls.ts) and takes leads into intake;
  // sees nothing else of Ops and has no company of their own.
  v.literal("caller"),
  v.literal("super_admin"),
);

/** Where an intake lead came from and where it is in the queue. */
// "outbound": a Webb Leads caller took it on a call from a call list (calls.ts).
export const intakeSource = v.union(v.literal("meta"), v.literal("call"), v.literal("manual"), v.literal("api"), v.literal("outbound"));
export const intakeStatus = v.union(v.literal("new"), v.literal("working"), v.literal("confirmed"), v.literal("closed"));
export const intakeDisposition = v.union(
  v.literal("duplicate"),
  v.literal("not_reached"),
  v.literal("out_of_area"),
  v.literal("renter"),
  v.literal("wrong_trade"),
  v.literal("not_interested"),
  v.literal("bad_number"),
  v.literal("other"),
  // Not sold on: put into our own company's Leads (lib/keep.ts).
  v.literal("kept"),
);

export const memberRole = v.union(
  v.literal("owner"),
  v.literal("admin"),
  v.literal("member"),
);

export const estimateStatus = v.union(
  v.literal("draft"),
  v.literal("sent"),
  // The client opened the estimate's link.
  v.literal("opened"),
  v.literal("accepted"),
  v.literal("rejected"),
  v.literal("expired"),
);

export const invoiceStatus = v.union(
  v.literal("draft"),
  v.literal("sent"),
  v.literal("paid"),
  v.literal("overdue"),
  v.literal("cancelled"),
);

export const projectStatus = v.union(
  v.literal("planning"),
  v.literal("in_progress"),
  v.literal("on_hold"),
  v.literal("completed"),
  v.literal("cancelled"),
);

// Pipeline stages, in order. "quoted" is shown as "Estimate Sent".
export const leadStatus = v.union(
  v.literal("new"),
  v.literal("no_answer"),
  v.literal("contacted"),
  v.literal("scheduled"),
  v.literal("quoted"),
  v.literal("won"),
  v.literal("lost"),
);

export const documentItem = v.object({
  _id: v.string(),
  workPackItemId: v.optional(v.string()),
  productId: v.optional(v.string()),
  description: v.string(),
  quantity: v.number(),
  unitPrice: v.number(),
  totalPrice: v.number(),
  // The price book's floor and ceiling when the item was added. The unit
  // price is never below the red line.
  redLinePrice: v.optional(v.number()),
  capPrice: v.optional(v.number()),
  costCode: v.optional(v.string()),
  // The type of work the line is (e.g. "Painting", "Tile"): what the agreement's scope,
  // its price table and the client's summary group by (lib/categories.ts).
  category: v.optional(v.string()),
  // The contractor picked the category, so it isn't replaced by the price book trade.
  categoryChosen: v.optional(v.boolean()),
  // From optional add-ons, which were removed; kept so any lines saved with them still load. Nothing reads them.
  optional: v.optional(v.boolean()),
  included: v.optional(v.boolean()),
  // An allowance: the client picks the product (tile, a faucet) and this line's price is what's
  // included for it. pickBy is when they need to choose (YYYY-MM-DD). Once their pick is approved
  // the line takes its price and amount keeps the allowance as it was (convex/selections.ts).
  allowance: v.optional(v.object({ pickBy: v.optional(v.string()), amount: v.optional(v.number()) })),
  displayOrder: v.number(),
});

// Writable fields per table. Mutations accept loose objects from the
// existing UI and keep only these keys (the old API silently dropped
// unknown keys too), then the schema validates the types.
export const organizationFields = {
  name: v.string(),
  slug: v.string(),
  industryId: v.optional(v.string()),
  description: v.optional(v.string()),
  logoUrl: v.optional(v.string()),
  website: v.optional(v.string()),
  phone: v.optional(v.string()),
  email: v.optional(v.string()),
  address: v.optional(v.string()),
  city: v.optional(v.string()),
  state: v.optional(v.string()),
  zip: v.optional(v.string()),
  country: v.optional(v.string()),
  settings: v.optional(v.any()),
  isActive: v.boolean(),
};

// The language a person reads: their estimate link, emails and texts come in it.
export const languageField = v.optional(v.union(v.literal("en"), v.literal("es")));

export const clientFields = {
  name: v.string(),
  email: v.optional(v.string()),
  phone: v.optional(v.string()),
  companyName: v.optional(v.string()),
  address: v.optional(v.string()),
  city: v.optional(v.string()),
  state: v.optional(v.string()),
  zip: v.optional(v.string()),
  notes: v.optional(v.string()),
  language: languageField,
};

export const projectFields = {
  clientId: v.optional(v.id("clients")),
  name: v.string(),
  description: v.optional(v.string()),
  status: projectStatus,
  budget: v.optional(v.number()),
  startDate: v.optional(v.string()),
  endDate: v.optional(v.string()),
  category: v.optional(v.string()),
};

const documentFields = {
  clientId: v.optional(v.id("clients")),
  projectId: v.optional(v.id("projects")),
  title: v.optional(v.string()),
  description: v.optional(v.string()),
  issueDate: v.string(),
  subtotal: v.number(),
  taxRate: v.number(),
  taxAmount: v.number(),
  totalAmount: v.number(),
  notes: v.optional(v.string()),
  terms: v.optional(v.string()),
  items: v.array(documentItem),
};

// The parts of the contract the user writes. Everything else on the
// contract (client, items, totals) comes from the estimate.
export const contractTerms = v.object({
  startDate: v.optional(v.string()),
  completionDate: v.optional(v.string()),
  paymentTerms: v.optional(v.string()),
  warrantyPeriod: v.optional(v.string()),
  workDescription: v.optional(v.string()),
  propertyAddress: v.optional(v.string()),
  // The company's own clauses, frozen into the snapshot at signing.
  extraTerms: v.optional(v.string()),
});

// The company's wording for the built-in agreement (organizations.setAgreement):
// defaults an estimate can override, plus clauses of its own.
export const agreementWording = v.object({
  paymentTerms: v.optional(v.string()),
  warranty: v.optional(v.string()),
  extraTerms: v.optional(v.string()),
  // The note new estimates start with, shown at the top of the client's link.
  clientMessage: v.optional(v.string()),
});

// A design file (image or PDF) attached to the estimate, shown on the
// contract under "Agreed Design".
export const estimateDesign = v.object({
  storageId: v.id("_storage"),
  name: v.string(),
  contentType: v.optional(v.string()),
  url: v.string(),
});

// A contract document a company uploaded (a PDF), or Webb Leads' built-in one.
export const contractDocKind = v.union(
  v.literal("agreement"),
  v.literal("affidavit"),
  v.literal("change_order"),
  v.literal("attachment"),
);

// One document as it went out for signing, kept on the signed contract.
export const signedDocument = v.object({
  kind: contractDocKind,
  source: v.union(v.literal("tolliver"), v.literal("upload")),
  name: v.string(),
  docId: v.optional(v.id("contractDocs")),
  fileName: v.optional(v.string()),
  storageId: v.optional(v.id("_storage")),
  sha256: v.optional(v.string()),
  size: v.optional(v.number()),
  // A copy with a signature page added, made just after signing (convex/stamping.ts).
  signedCopyId: v.optional(v.id("_storage")),
});

// This job's choice per document: a PDF, Webb Leads', or (absent) the company's.
const contractDocChoice = v.union(v.id("contractDocs"), v.literal("tolliver"));
export const estimateContractDocs = v.object({
  agreement: v.optional(contractDocChoice),
  affidavit: v.optional(contractDocChoice),
  changeOrder: v.optional(contractDocChoice),
  // Company attachments turned off for this job.
  hiddenAttachments: v.optional(v.array(v.id("contractDocs"))),
});

// The contract as agreed, kept when the estimate is accepted so later
// estimate changes don't alter it (they become a change order instead).
export const contractSnapshot = v.object({
  client: v.optional(
    v.object({
      name: v.string(),
      email: v.optional(v.string()),
      phone: v.optional(v.string()),
      address: v.optional(v.string()),
    }),
  ),
  items: v.array(documentItem),
  subtotal: v.number(),
  // The discount as signed: what it took off and what it was called.
  discountAmount: v.optional(v.number()),
  discountLabel: v.optional(v.string()),
  taxAmount: v.number(),
  totalAmount: v.number(),
  terms: v.optional(contractTerms),
  // Contracts signed before files could be marked In contract kept one design here.
  design: v.optional(estimateDesign),
  // Every file that went on the contract, as signed (the design and any file marked In contract).
  designs: v.optional(v.array(estimateDesign)),
  // The documents signed with it (the agreement and attachments), and when
  // the client confirmed reading the uploaded ones.
  documents: v.optional(v.array(signedDocument)),
  acknowledgedAt: v.optional(v.string()),
});

export const estimateFields = {
  ...documentFields,
  estimateNumber: v.string(),
  status: estimateStatus,
  expiryDate: v.optional(v.string()),
  clientSignature: v.optional(v.string()),
  signedAt: v.optional(v.string()),
  // Accepted by the company for the client, without their signature (estimates.approve).
  approvedAt: v.optional(v.string()),
  approvedBy: v.optional(v.object({ userId: v.id("users"), name: v.string() })),
  contractTerms: v.optional(contractTerms),
  contractLockedAt: v.optional(v.string()),
  contractSnapshot: v.optional(contractSnapshot),
  design: v.optional(estimateDesign),
  contractDocs: v.optional(estimateContractDocs),
  // The secret in the estimate's client link (/share/estimate/:token).
  shareToken: v.optional(v.string()),
  firstOpenedAt: v.optional(v.string()),
  // When it was first sent, and the reminders emailed to the client since
  // (followUps.ts). remindersOff stops them for this estimate.
  sentAt: v.optional(v.string()),
  // A change order waiting for the next "Send to client" from the portal preview (portal.ts).
  changeOrderQueuedAt: v.optional(v.string()),
  remindersSent: v.optional(v.number()),
  lastReminderAt: v.optional(v.string()),
  // When Webb Leads last emailed the estimate to the client (convex/estimateEmail.ts).
  lastEmailedAt: v.optional(v.string()),
  remindersOff: v.optional(v.boolean()),
  // A discount on the whole estimate ($ or %), taken off before tax, and what it takes off (set by the server).
  discount: v.optional(v.object({ kind: v.union(v.literal("amount"), v.literal("percent")), value: v.number(), label: v.optional(v.string()) })),
  discountAmount: v.optional(v.number()),
  // A note to the client at the top of their link; new estimates start with the company's (agreement.clientMessage).
  clientMessage: v.optional(v.string()),
  // How much of the price the client's link shows (estimates.setClientDetail): every line and price
  // (absent), the lines without their prices, or only the total per category.
  clientDetail: v.optional(v.union(v.literal("lines"), v.literal("categories"))),
  // The earlier on/off switch; true reads as "categories" until the detail is set again.
  hideLineItems: v.optional(v.boolean()),
};

// A payment recorded on an invoice, from when invoicing existed (no longer used).
export const invoicePayment = v.object({
  _id: v.string(),
  amount: v.number(),
  method: v.string(),
  // yyyy-mm-dd
  paidAt: v.string(),
  note: v.optional(v.string()),
  recordedBy: v.optional(v.id("users")),
  recordedAt: v.string(),
});

export const invoiceFields = {
  ...documentFields,
  estimateId: v.optional(v.id("estimates")),
  invoiceNumber: v.string(),
  status: invoiceStatus,
  dueDate: v.optional(v.string()),
  paidDate: v.optional(v.string()),
  amountPaid: v.number(),
  // What it's for: the deposit asked at signing, the rest of the job, or another amount.
  kind: v.optional(v.union(v.literal("deposit"), v.literal("balance"), v.literal("other"))),
  payments: v.optional(v.array(invoicePayment)),
};

// How a company got paid, from when invoicing existed (no longer used or shown).
export const paymentSettings = v.object({
  depositPercent: v.number(),
  payLink: v.optional(v.string()),
  instructions: v.optional(v.string()),
});

export const lineItemFields = {
  name: v.string(),
  description: v.optional(v.string()),
  base_price: v.number(),
  red_line_price: v.optional(v.number()),
  cap_price: v.optional(v.number()),
  pricing_factors: v.optional(v.any()),
  unit: v.string(),
  cost_code_id: v.id("costCodes"),
  service_category: v.optional(v.string()),
  has_override: v.optional(v.boolean()),
  markup_percentage: v.optional(v.number()),
  margin_percentage: v.optional(v.number()),
  price_position: v.optional(v.number()),
  applied_mode_id: v.optional(v.string()),
  is_package: v.optional(v.boolean()),
  is_bundle: v.optional(v.boolean()),
  package_items: v.optional(v.array(v.any())),
  bundle_items: v.optional(v.array(v.any())),
  bundle_discount_percentage: v.optional(v.number()),
  vendor_id: v.optional(v.string()),
  sku: v.optional(v.string()),
  materials_list: v.optional(v.array(v.string())),
  estimated_hours: v.optional(v.number()),
  skill_level: v.optional(v.string()),
  warranty_months: v.optional(v.number()),
  display_order: v.optional(v.number()),
  attributes: v.optional(v.any()),
  is_active: v.boolean(),
  is_custom: v.optional(v.boolean()),
  favorite: v.optional(v.boolean()),
  status: v.optional(v.string()),
  is_taxable: v.optional(v.boolean()),
  source_service_option_id: v.optional(v.string()),
  source_service_package_id: v.optional(v.string()),
};

export const costCodeFields = {
  code: v.string(),
  name: v.string(),
  description: v.optional(v.string()),
  category: v.optional(v.string()),
  unit: v.optional(v.string()),
  industry_id: v.optional(v.string()),
  parent_id: v.optional(v.string()),
  is_active: v.boolean(),
  display_order: v.optional(v.number()),
};

export const leadFields = {
  name: v.string(),
  // The company they're with, when the lead is a person at a company (an LLC's manager, say).
  company: v.optional(v.string()),
  phone: v.optional(v.string()),
  email: v.optional(v.string()),
  address: v.optional(v.string()),
  // Town the job is in. Filled from the form, the address or a map lookup, or set by hand.
  city: v.optional(v.string()),
  // Trade slug (industries.slug).
  jobType: v.optional(v.string()),
  source: v.optional(v.string()),
  estimatedValue: v.optional(v.number()),
  followUpDate: v.optional(v.string()),
  // When the estimate visit is booked (ISO date and time).
  appointmentAt: v.optional(v.string()),
  notes: v.optional(v.string()),
  status: leadStatus,
  lostReason: v.optional(v.string()),
  language: languageField,
};

export const marketplaceLeadStatus = v.union(
  v.literal("available"),
  v.literal("bidding"),
  // Nobody bought it in a week: in the Older leads pool, for companies on
  // the monthly plan to claim.
  v.literal("older"),
  // A month old; out of every list.
  v.literal("archived"),
  v.literal("assigned"),
  v.literal("credited"),
);

export const planStatus = v.union(
  v.literal("trial"),
  v.literal("active"),
  v.literal("past_due"),
  v.literal("cancelled"),
);

/** A company's monthly plan, paid from its lead balance. */
export const planFields = v.object({
  status: planStatus,
  monthlyCents: v.number(),
  claimsIncluded: v.number(),
  extraClaimCents: v.number(),
  // The current paid (or trial) period.
  periodStart: v.string(),
  // When the next fee is due; on a trial, when it ends.
  nextChargeAt: v.string(),
  claimsThisPeriod: v.number(),
});

// ---- Outreach ----

/** Who a list is of; each maps to a facet of the owners table (lib/outreach.ts). */
export const outreachWho = v.union(
  v.literal("investor"),
  v.literal("builder"),
  v.literal("manager"),
  v.literal("commercial"),
  v.literal("portfolio"),
  v.literal("multifamily"),
  v.literal("storage"),
  v.literal("industrial"),
  v.literal("wealthy"),
  v.literal("recent_buyer"),
  v.literal("absentee"),
  v.literal("long_owned"),
  v.literal("violation"),
  v.literal("stalled"),
  v.literal("contractor"),
  v.literal("designer"),
  v.literal("occupant"),
  v.literal("realtor"),
  v.literal("storage_seller"),
  v.literal("industrial_seller"),
  v.literal("commercial_seller"),
  v.literal("multifamily_seller"),
  v.literal("home_seller"),
  v.literal("likely_seller"),
  // Staff only (lib/wholesale.ts): which list is on the definition.
  v.literal("wholesale"),
  v.literal("active_buyer"),
  v.literal("flipper"),
  v.literal("land"),
  v.literal("custom"),
);

/** The percent of a piece of land each flood zone or wetland covers (lib/landHazards.ts). One not listed doesn't touch it. */
export const landHazardPercents = v.object({
  floodway: v.optional(v.number()),
  flood100: v.optional(v.number()),
  flood500: v.optional(v.number()),
  playa: v.optional(v.number()),
  wetland: v.optional(v.number()),
});
const hazardRule = v.optional(v.union(v.literal("out"), v.literal("only")));

/** The records staff upload, each a list of its own (lib/signals.ts RECORD_KINDS). */
export const recordKind = v.union(v.literal("tax_delinquent"), v.literal("probate"), v.literal("lis_pendens"), v.literal("divorce"), v.literal("eviction"), v.literal("heirship"), v.literal("tax_suit"), v.literal("lien"), v.literal("fire"), v.literal("unsafe_building"));

/** What a saved list was built from: the facet, then filters over the owner rows. */
/** The company's letter to owners, as lib/sellerLetter.ts has it. */
export const mailingLetter = v.object({ house: v.string(), land: v.string(), small: v.string(), from: v.string(), phone: v.string(), back: v.string() });

export const outreachDefinition = v.object({
  county: v.string(),
  who: outreachWho,
  useCodes: v.optional(v.array(v.string())),
  minValueCents: v.optional(v.number()),
  maxValueCents: v.optional(v.number()),
  minParcels: v.optional(v.number()),
  minRentals: v.optional(v.number()),
  ownerOccupied: v.optional(v.boolean()),
  companyOwned: v.optional(v.boolean()),
  outOfState: v.optional(v.boolean()),
  zips: v.optional(v.array(v.string())),
  streets: v.optional(v.array(v.string())),
  deedWithinDays: v.optional(v.number()),
  ownedForDays: v.optional(v.number()),
  // who land: only lots, or only rural land; and at least this many acres of land in all.
  land: v.optional(v.union(v.literal("lot"), v.literal("rural"))),
  minAcres: v.optional(v.number()),
  sellerLists: v.optional(v.array(v.string())),
  minSellerLists: v.optional(v.number()),
  wholesale: v.optional(v.union(v.literal("best"), v.literal("tax"), v.literal("tax_land"), v.literal("pre_foreclosure"), v.literal("probate"), v.literal("lis_pendens"), v.literal("divorce"), v.literal("eviction"), v.literal("vacant"), v.literal("rundown"), v.literal("fire"), v.literal("lien"), v.literal("tax_suit"), v.literal("out_of_state"), v.literal("out_of_county"), v.literal("high_equity"))),
  minParcelAcres: v.optional(v.number()),
  maxParcelAcres: v.optional(v.number()),
  maxParcels: v.optional(v.number()),
  landOwner: v.optional(v.union(v.literal("individual"), v.literal("company"), v.literal("trust"))),
  landMail: v.optional(v.union(v.literal("local"), v.literal("texas"), v.literal("outside"))),
  landArea: v.optional(v.string()),
  unimproved: v.optional(v.boolean()),
  exclusiveLand: v.optional(v.boolean()),
  landHazards: v.optional(v.object({ floodway: hazardRule, flood100: hazardRule, flood500: hazardRule, playa: hazardRule, wetland: hazardRule })),
  hazardMinPercent: v.optional(v.number()),
  includeUnchecked: v.optional(v.boolean()),
  trades: v.optional(v.array(v.string())),
  withinDays: v.optional(v.number()),
  limit: v.optional(v.number()),
});

/** A property with records the wholesale lists go by (lib/wholesale.ts). */
export const wholesaleProperty = v.object({
  parcelId: v.id("parcels"),
  address: v.string(),
  useCode: v.string(),
  valueCents: v.optional(v.number()),
  lists: v.array(v.string()),
  date: v.optional(v.string()),
  owedCents: v.optional(v.number()),
  yearsOwed: v.optional(v.number()),
  saleDate: v.optional(v.string()),
  contactName: v.optional(v.string()),
});

/** The appraisal fields needed to match several filters on the same tract. */
export const landParcel = v.object({
  parcelId: v.id("parcels"),
  address: v.string(),
  useCode: v.string(),
  valueCents: v.optional(v.number()),
  acres: v.optional(v.number()),
  tractAcres: v.optional(v.number()),
  deedDate: v.optional(v.string()),
  improved: v.optional(v.boolean()),
  legal: v.optional(v.string()),
  hazards: v.optional(landHazardPercents),
});
// An owner can be negotiating several tracts at once. A deal follows its tract across lists.
const landDealTerms = {
  stage: v.union(v.literal("new"), v.literal("contacted"), v.literal("interested"), v.literal("negotiating"),
    v.literal("offered"), v.literal("contract"), v.literal("passed")),
  askingCents: v.optional(v.number()),
  offerCents: v.optional(v.number()),
  followUp: v.optional(v.string()),
};

export const landDealInput = v.object({
  ...landDealTerms,
  notes: v.optional(v.string()),
  comps: v.array(v.object({
    address: v.string(), acres: v.number(), priceCents: v.number(), soldOn: v.string(), source: v.string(),
  })),
  resaleCents: v.optional(v.number()),
  costsCents: v.optional(v.number()),
  profitCents: v.optional(v.number()),
});

export const landDealEvent = v.object({
  ...landDealTerms,
  at: v.string(),
  note: v.optional(v.string()),
});

export const ageBand = v.object({min:v.number(),max:v.number(),asOf:v.number(),source:v.string()});
export const outreachProperty = v.object({
  parcelId: v.id("parcels"),
  address: v.string(),
  useCode: v.string(),
  valueCents: v.optional(v.number()),
  // The deed holder, kept only on a tenant's location (the landlord).
  owner: v.optional(v.string()),
});
/** The list's property at the time a campaign was drafted. */
/** What a set of lists holds: its owners once each, and how many have a phone, an email or a note. */
export const moveCounts = v.object({ owners: v.number(), phones: v.number(), emails: v.number(), notes: v.number() });
export const outreachListContext = v.object({
  listId: v.id("outreachLists"),
  property: v.optional(outreachProperty),
  why: v.string(),
  county: v.string(),
  land: v.boolean(),
  properties: v.number(),
  totalValueCents: v.number(),
});
/** A public record on an owner's property, as the owners rebuild keeps it. */
export const ownerSignal = v.object({
  kind: v.union(v.literal("code_violation"), v.literal("dilapidated"), v.literal("demolition"), v.literal("stalled_permit")),
  detail: v.string(),
  date: v.string(),
});
/** A realtor's license, as the owners rebuild keeps it (lib/realtors.ts). */
export const realtorLicense = v.object({
  number: v.string(),
  type: v.union(v.literal("agent"), v.literal("broker")),
  since: v.optional(v.string()),
  expires: v.optional(v.string()),
  withBrokerageSince: v.optional(v.string()),
  sponsors: v.optional(v.number()),
  supervisor: v.boolean(),
});
/** A person a contractor's permits name. */
export const ownerContact = v.object({
  role: v.optional(v.string()),
  person: v.optional(v.string()),
  phone: v.optional(v.string()),
  email: v.optional(v.string()),
});

/**
 * Where an owner stands: new, sent to Leads (where the calls and follow-ups
 * happen), or skipped. The rest are earlier statuses, kept for the rows that
 * still have them.
 */
/**
 * What a list has turned into in Leads: owners sent, leads with an estimate and jobs sold, and in money, the
 * estimates' totals and the totals of the ones sold (missing on lists counted before money was).
 */
export const listResults = v.object({ sent: v.number(), estimates: v.number(), sold: v.number(), estimateCents: v.optional(v.number()), soldCents: v.optional(v.number()) });

export const outreachRowStatus = v.union(
  v.literal("new"),
  v.literal("lead"),
  v.literal("skip"),
  v.literal("no_answer"),
  v.literal("callback"),
  v.literal("interested"),
  v.literal("not_interested"),
  v.literal("client"),
  v.literal("sent"),
  v.literal("done"),
);
/** Earlier: one call logged from Outreach. No longer written; kept for the rows that have them. */
export const outreachTouch = v.object({
  at: v.string(),
  status: outreachRowStatus,
  note: v.optional(v.string()),
  followUpOn: v.optional(v.string()),
  userId: v.optional(v.id("users")),
});
/** A phone a skip trace found, ranked by the vendor's score then by type; DNC numbers are kept but never dialled from the app. */
export const outreachPhone = v.object({
  receiptId: v.optional(v.id("outreachReceipts")),
  matchedOfficer: v.optional(v.string()),
  number: v.string(),
  type: v.union(v.literal("mobile"), v.literal("landline"), v.literal("voip"), v.literal("unknown")),
  /** Whose line: the person's own, or the business's. From the source, then the carrier's word. */
  line: v.optional(v.union(v.literal("personal"), v.literal("work"))),
  dnc: v.optional(v.boolean()),
  /** The Do Not Call check did not go through. Shown to the platform's owner, never treated as OK to call. */
  unchecked: v.optional(v.boolean()),
  verified: v.optional(v.boolean()),
  score: v.optional(v.number()),
  source: v.string(),
  /** The name the carrier has on the line, from the line check. */
  name: v.optional(v.string()),
  /** The subscriber is a known TCPA litigator, from the scrub or the line check. */
  litigator: v.optional(v.boolean()),
  /** The checker's A to F grade for reaching someone on this line. */
  grade: v.optional(v.string()),
  /** What a search company said about this person or number ("opted out"). Shown to the platform's owner, never treated as OK to call. */
  marked: v.optional(v.string()),
});
export const outreachEmail = v.object({
  /** The same, for an address: shown, never emailed on its own. */
  marked: v.optional(v.string()),
  receiptId: v.optional(v.id("outreachReceipts")),
  matchedOfficer: v.optional(v.string()),
  email: v.string(),
  source: v.string(),
  verified: v.optional(v.boolean()),
  /** Whether the address belongs to the named person, by the contact check. */
  nameMatch: v.optional(v.boolean()),
  /** The contact check's A to F grade for reaching someone at this address. */
  grade: v.optional(v.string()),
  /** A deliverability check that couldn't say either way ("catch-all", "unknown"): kept, and not paid for twice. */
  checked: v.optional(v.string()),
});
/** The person behind a company owner: an officer or manager from the state's records. */
export const outreachPerson = v.object({
  name: v.string(),
  title: v.optional(v.string()),
  address: v.optional(v.string()),
  source: v.string(),
  /** Other free sources that named the same person. */
  confirmedBy: v.optional(v.array(v.string())),
  /** Where the person was filed, when not on the owner itself: a sister company of the same family. */
  via: v.optional(v.string()),
});
export const scoutBrief = v.object({ prompt: v.string(), criteria: v.string(), offer: v.string() });
export const scoutSearch = v.object({ prompt: v.string(), criteria: v.string(), requestId: v.string() });
/** What a contact can be enriched with. */
export const outreachField = v.union(v.literal("phone"), v.literal("email"), v.literal("person"), v.literal("research"));
/** One enrichment cell: locked until asked for; running through the stack; found (phone: charged), none (free) or failed (free). */
/** One source's turn in a cell's waterfall: what it said, for the sheet's "How we found it". */
export const outreachTry = v.object({
  source: v.string(),
  outcome: v.union(v.literal("hit"), v.literal("miss"), v.literal("error"), v.literal("skipped")),
  note: v.optional(v.string()),
});
// Candidate phones stay off the contact (and out of exports) until screening succeeds.
export const dncCandidates = v.object({
  phones: v.array(outreachPhone),
  source: v.optional(v.string()),
  tries: v.array(outreachTry),
});
export const dncResult = v.object({ number: v.string(), dnc: v.boolean(), litigator: v.boolean() });
const tregCounts = {
  provider: v.string(), route: v.string(),
  hit: v.number(), miss: v.number(), unknown: v.number(), error: v.number(),
};
export const outreachCell = v.object({
  tregActivity: v.optional(v.array(v.object(tregCounts))),
  // Keep the original authorization across delays, including credit recovery.
  budgetId: v.optional(v.id("outreachBudgets")),
  /** Preserve list screening if an empty source account delays the lookup. */
  bulkDnc: v.optional(v.boolean()),
  status: v.union(v.literal("locked"), v.literal("running"), v.literal("found"), v.literal("none"), v.literal("failed")),
  at: v.optional(v.string()),
  requestedBy: v.optional(v.id("users")),
  source: v.optional(v.string()),
  chargedCents: v.optional(v.number()),
  error: v.optional(v.string()),
  /** Every source in order, once the lookup has run; while it runs, the turns so far. */
  tries: v.optional(v.array(outreachTry)),
  /** While running: the source being asked right now, for the page to say so. */
  asking: v.optional(v.string()),
  /** Made up by the simulated chain, run while no phone source is connected: never charged, cleared with the sample data. */
  simulated: v.optional(v.boolean()),
  /** A number here still needs its Do Not Call check. */
  unchecked: v.optional(v.boolean()),
});
export const outreachEnrichment = v.object({ phone: outreachCell, email: outreachCell, person: outreachCell, research: v.optional(outreachCell) });
/** What the AI found on the web about an owner, with where it read it. */
export const outreachResearch = v.object({
  question: v.string(),
  answer: v.string(),
  sources: v.array(v.object({ title: v.string(), url: v.string() })),
  at: v.string(),
});
/** The unlock as it was before per-field cells (outreach:migrateUnlocks moves it over on deploy). */
export const outreachUnlock = v.object({
  status: v.union(v.literal("pending"), v.literal("found"), v.literal("none"), v.literal("failed")),
  at: v.string(),
  requestedBy: v.id("users"),
  vendor: v.optional(v.string()),
  chargedCents: v.optional(v.number()),
  error: v.optional(v.string()),
});

export const walletTransactionType = v.union(
  v.literal("top_up"),
  v.literal("bonus"),
  v.literal("lead_charge"),
  v.literal("credit"),
  v.literal("adjustment"),
  // The monthly plan fee.
  v.literal("plan"),
  // An Outreach contact's phone and email, found by a skip trace.
  v.literal("unlock"),
);

export const expenseStatus = v.union(
  v.literal("pending"),
  v.literal("approved"),
  v.literal("paid"),
  v.literal("rejected"),
);

// Money spent on a job (or on the business, without a project).
export const expenseFields = {
  projectId: v.optional(v.id("projects")),
  description: v.string(),
  amount: v.number(),
  // Materials, Labor, Equipment, Service, Permits, Subcontractor, Disposal or Other.
  category: v.string(),
  vendor: v.optional(v.string()),
  // yyyy-mm-dd
  date: v.string(),
  status: expenseStatus,
  costCodeId: v.optional(v.id("costCodes")),
  receiptUrl: v.optional(v.string()),
  notes: v.optional(v.string()),
};

export const pricingAdjustments = v.object({
  all: v.optional(v.number()),
  labor: v.optional(v.number()),
  materials: v.optional(v.number()),
  services: v.optional(v.number()),
  installation: v.optional(v.number()),
  equipment: v.optional(v.number()),
  subcontractor: v.optional(v.number()),
});

export const pricingModeFields = {
  name: v.string(),
  icon: v.optional(v.string()),
  description: v.optional(v.string()),
  adjustments: pricingAdjustments,
  is_active: v.boolean(),
};

const timestamps = {
  createdAt: v.string(),
  updatedAt: v.string(),
};

const snakeTimestamps = {
  created_at: v.string(),
  updated_at: v.string(),
};

/**
 * An ad's script: the shot list Claude wrote to the footage (each shot's
 * asset, its voice line, its on-screen line, and once voiced, when the line
 * starts and ends), with the whole voice-over and the lines in shot order.
 */
export const adShot = v.object({
  assetId: v.id("adAssets"),
  voice: v.string(),
  onScreen: v.string(),
  start: v.optional(v.number()),
  end: v.optional(v.number()),
  // When each word of the line is said (from the voice's own timing), for captions that follow it.
  words: v.optional(v.array(v.object({ text: v.string(), start: v.number(), end: v.number() }))),
});
export const adScript = v.object({
  voice: v.string(),
  onScreen: v.array(v.string()),
  headline: v.string(),
  primaryText: v.string(),
  shots: v.optional(v.array(adShot)),
});

/** Where a business we sell to stands, and how a call to it went (lib/prospects.ts). */
export const webbSalesStage = v.union(
  v.literal("discovery"), v.literal("qualified"), v.literal("pilot_proposed"), v.literal("pilot_paid"),
  v.literal("pilot_active"), v.literal("retainer_proposed"), v.literal("active"), v.literal("closed"),
);
export const prospectStatus = v.union(...PROSPECT_STATUSES.map((s) => v.literal(s)));
export const prospectOutcome = v.union(...PROSPECT_OUTCOMES.map((o) => v.literal(o)));

export const inboxCampaignStep = v.object({
  channel: v.union(v.literal("call"), v.literal("email"), v.literal("text")),
  day: v.number(),
  subject: v.string(),
  body: v.string(),
});

// These envelopes belong to the private draft, never a sending queue.
export const inboxDelivery = v.object({
  revision: v.number(), mailboxIds: v.array(v.number()),
  start: v.number(), increase: v.number(), cap: v.number(),
});
export const inboxPersonal = v.object({
  contactId: v.id("outreachContacts"), step: v.number(),
  to: v.string(), subject: v.string(), body: v.string(),
});

export default defineSchema({
  // Only the explicit mailbox allowlist is retained. Disconnect invalidates
  // references from prior plans even when the same address is reconnected.
  inboxSmartleadConnections: defineTable({
    mailboxId: v.optional(v.id("mailboxes")),
    organizationId: v.id("organizations"), userId: v.id("users"), revision: v.number(),
    keyEnc: v.optional(v.string()), checkedAt: v.optional(v.string()),
    mailboxes: v.array(v.object({
      id: v.number(), email: v.string(), cap: v.number(), active: v.boolean(),
    })),
  }).index("by_org", ["organizationId"]),

  // Owner review plans only. No delivery states, jobs or links to a sending worker.
  inboxCampaigns: defineTable({
    organizationId: v.id("organizations"),
    listId: v.id("outreachLists"),
    name: v.string(),
    contactIds: v.array(v.id("outreachContacts")),
    steps: v.array(inboxCampaignStep),
    delivery: v.optional(inboxDelivery),
    personal: v.optional(v.array(inboxPersonal)),
    revision: v.number(),
    updatedAt: v.string(),
    by: v.id("users"),
  }).index("by_list", ["organizationId", "listId", "updatedAt"]),

  // Incoming-only connections are separate from mailbox send permissions.
  inboxGmailStates: defineTable({
    organizationId: v.id("organizations"), userId: v.id("users"), mailboxId: v.id("mailboxes"),
    stateHash: v.string(), expiresAt: v.number(),
  }).index("by_state", ["stateHash"]).index("by_organization", ["organizationId"]),
  inboxGmailConnections: defineTable({
    organizationId: v.id("organizations"), userId: v.id("users"), mailboxId: v.id("mailboxes"),
    email: v.string(), refreshTokenEnc: v.string(), connectedAt: v.string(),
    cursor: v.optional(v.string()), lastCheckedAt: v.optional(v.string()),
    error: v.optional(v.union(v.literal("reconnect"), v.literal("retry"))),
  }).index("by_organization", ["organizationId"]),
  inboxPhoneConnections: defineTable({
    organizationId: v.id("organizations"), userId: v.id("users"),
    number: v.string(), forwardTo: v.string(), accountSid: v.string(), phoneSid: v.string(),
    tokenEnc: v.string(), origin: v.string(), connectedAt: v.string(),
    status: v.union(v.literal("pending"), v.literal("connected")),
  }).index("by_organization", ["organizationId"]),
  // An internal log and review queue. Neither table is read by a delivery worker.
  inboxEvents: defineTable({
    organizationId: v.id("organizations"),
    contactId: v.optional(v.id("outreachContacts")),
    providerId: v.optional(v.string()),
    phone: v.optional(v.string()),
    by: v.optional(v.id("users")),
    channel: v.union(v.literal("call"), v.literal("text"), v.literal("email"), v.literal("note")),
    direction: v.union(v.literal("in"), v.literal("out"), v.literal("internal")),
    status: v.string(), body: v.string(), at: v.string(),
    draft: v.optional(v.boolean()), stop: v.optional(v.boolean()),
  })
    .index("by_contact", ["organizationId", "contactId", "at"])
    .index("by_provider", ["organizationId", "providerId"])
    .index("by_stop", ["organizationId", "contactId", "stop"])
    .index("by_phone_stop", ["organizationId", "phone", "stop"]),
  inboxPlans: defineTable({
    organizationId: v.id("organizations"), contactId: v.id("outreachContacts"),
    revision: v.number(), paused: v.boolean(), done: v.boolean(),
    due: v.optional(v.string()), task: v.optional(v.string()),
    updatedAt: v.string(), by: v.optional(v.id("users")),
  }).index("by_contact", ["organizationId", "contactId"]),

  ...authTables,
  // National Sales Registry's recruiting (recruiting/tables.ts): Jordan's clients, applicants and texts, and the recruiting ads.
  ...recruitTables,
  // The lead assistant (leadAgent/): its conversations with homeowners, visits, opt-outs and settings.
  ...leadAgentTables,
  // The Content tab (content/): videos worth copying, the owner's video ideas and scripts.
  ...contentTables,
  // Company websites (sites/): each company's site, on its own domain.
  ...siteTables,

  // Convex Auth's users table, plus an app-wide role.
  users: defineTable({
    name: v.optional(v.string()),
    image: v.optional(v.string()),
    email: v.optional(v.string()),
    emailVerificationTime: v.optional(v.number()),
    phone: v.optional(v.string()),
    phoneVerificationTime: v.optional(v.number()),
    isAnonymous: v.optional(v.boolean()),
    role: v.optional(userRole),
    // Where lead alerts are texted (E.164). Set in Company settings → Notifications.
    mobile: v.optional(v.string()),
  })
    .index("email", ["email"])
    .index("phone", ["phone"])
    .index("by_role", ["role"])
    .index("by_mobile", ["mobile"]),

  organizations: defineTable({
    ...organizationFields,
    // Lead Market. Set by the server only: not in organizationFields, so
    // organizations.update can't touch them.
    walletBalanceCents: v.optional(v.number()),
    // The company's trades (slugs): what it works in and buys leads for.
    // The one list bids, the Marketplace, the Vault and the Price Book read;
    // the company sets it (industries.setForOrganization).
    leadTrades: v.optional(v.array(v.string())),
    // A lead buyer approved from an application: the county it applied for (its bids start there), and that it
    // only buys leads, so the app shows it Webb Leads and not the FieldQuote tools.
    leadCounty: v.optional(v.string()),
    buyerOnly: v.optional(v.boolean()),
    // The tools that come with the leads (Estimates, Price Book, Projects, Outreach, the Vault): unlocked for good
    // once the company has loaded the lead minimum, or by the owner by hand (lib/tools.ts).
    toolsUnlockedAt: v.optional(v.string()),
    toolsUnlockedBy: v.optional(v.union(v.literal("funded"), v.literal("owner"))),
    // The county the company's Outreach lists are of (outreach.setCounty); absent means Midland.
    outreachCounty: v.optional(v.string()),
    // How many of the company's free Outreach phone lookups (lib/outreach.ts FREE_LOOKUPS) it has used.
    outreachFreeUsed: v.optional(v.number()),
    // What kind of account it is. Real estate: finds owners to buy from, with its own menu and none of the estimating pages.
    // Absent: a construction company. Not a trade: bids, the Marketplace and the Price Book never see it.
    accountType: v.optional(v.literal("real_estate")),
    // When owners were last removed from the company's Outreach (a list deleted, leftovers cleared): an open page reads its view again.
    outreachRemovedAt: v.optional(v.string()),
    // The old $99 monthly plan. Retired: nothing reads it (lib/tools.ts decides access); kept so old rows validate.
    plan: v.optional(planFields),
    // Demo company added from the Lead Market; removable in one click.
    isSample: v.optional(v.boolean()),
    // From when invoicing existed; no longer used or shown.
    payments: v.optional(paymentSettings),
    // Reminder emails to clients who haven't signed (organizations.setFollowUps).
    // Absent means on, after 3 days.
    followUps: v.optional(v.object({ enabled: v.boolean(), afterDays: v.number() })),
    // Payment terms, warranty and extra clauses for the built-in agreement.
    agreement: v.optional(agreementWording),
    // The company's logo on what clients see (organizations.setLogo).
    logoStorageId: v.optional(v.id("_storage")),
    // Sales mode (organizations.setSalesMode): the red line, cap, pricing options and commission
    // for companies with sales reps. Off, an owner prices freely and none of it shows.
    salesMode: v.optional(v.boolean()),
    // What clients get back once a job is done (organizations.setPerks): the
    // link to the company's review page, and the reward for a referral that
    // becomes a signed job. Each card shows in the portal only when set.
    perks: v.optional(v.object({ reviewUrl: v.optional(v.string()), referralReward: v.optional(v.string()) })),
    // What callers say on Prospects calls (prospects.saveScript); absent means lib/prospects.ts DEFAULT_SCRIPT.
    prospectScript: v.optional(v.string()),
    // The office line (convex/agent.ts): the owner texts Webb Leads and an agent
    // works the company for them, asking before anything goes out or is spent.
    officeLine: v.optional(
      v.object({
        on: v.boolean(),
        // Who turned it on: the morning brief goes to their mobile.
        userId: v.optional(v.id("users")),
        // "06:30", local (Central) time; absent: no morning brief.
        briefAt: v.optional(v.string()),
        lastBriefDay: v.optional(v.string()),
        // Buying leads and bidding (each still asks).
        allowSpend: v.boolean(),
        // What the owner asked it to remember ("my cabinet guy is Midland Cabinet Co").
        notes: v.optional(v.string()),
      }),
    ),
    ...timestamps,
  }).index("by_slug", ["slug"]).index("by_name_active", ["name", "isActive"]),

  // Lead Market inbox: leads the platform owns until they're sold to one company.
  marketplaceLeads: defineTable({
    name: v.string(),
    phone: v.optional(v.string()),
    email: v.optional(v.string()),
    address: v.optional(v.string()),
    city: v.optional(v.string()),
    county: v.optional(v.string()),
    jobType: v.optional(v.string()),
    source: v.optional(v.string()),
    notes: v.optional(v.string()),
    language: languageField,
    status: marketplaceLeadStatus,
    // Legacy: set while a lead sat in a timed bidding round.
    round: v.optional(v.object({ opensAt: v.string(), closesAt: v.string() })),
    priceCents: v.optional(v.number()),
    assignedOrganizationId: v.optional(v.id("organizations")),
    assignedAt: v.optional(v.string()),
    acknowledgedAt: v.optional(v.string()),
    /** When staff were emailed that nobody had tapped "Got it" (once per lead). */
    escalatedAt: v.optional(v.string()),
    /** Staff called the company and it has the lead: no more red, no more chase. */
    handledAt: v.optional(v.string()),
    handledBy: v.optional(v.id("users")),
    orgLeadId: v.optional(v.id("leads")),
    isSample: v.optional(v.boolean()),
    // A person confirmed the lead with the homeowner (server-set by
    // marketplace.verifyLead): when, what they said, and who called.
    verified: v.optional(
      v.object({
        at: v.string(),
        note: v.optional(v.string()),
        by: v.id("users"),
      }),
    ),
    // The price schedule it was listed with (see lib/auction.ts). Leads
    // from before schedules existed have none and use their trade's prices.
    auction: v.optional(
      v.object({
        startCents: v.number(),
        floorCents: v.number(),
        dropCents: v.number(),
        dropEveryMs: v.number(),
        listedAt: v.string(),
      }),
    ),
    createdBy: v.id("users"),
    ...timestamps,
  })
    .index("by_status", ["status"])
    .index("by_organization", ["assignedOrganizationId"]),

  // A company's standing offer on a lead: it buys automatically once the
  // price drops to `maxCents`, unless someone buys first.
  leadBids: defineTable({
    marketplaceLeadId: v.id("marketplaceLeads"),
    organizationId: v.id("organizations"),
    /**
     * A buy order in the Marketplace (absent or "order"), a standing bid
     * matched to a lead the moment it was listed ("award"), or, legacy, a
     * bid in a timed round ("round").
     */
    kind: v.optional(
      v.union(v.literal("order"), v.literal("award"), v.literal("round")),
    ),
    maxCents: v.number(),
    raisedAt: v.optional(v.string()),
    status: v.union(
      v.literal("open"),
      v.literal("filled"),
      v.literal("lost"),
      v.literal("cancelled"),
    ),
    /** Why it was lost, in plain words. */
    outcome: v.optional(v.string()),
    createdBy: v.id("users"),
    createdAt: v.string(),
    resolvedAt: v.optional(v.string()),
  })
    .index("by_lead", ["marketplaceLeadId"])
    .index("by_organization_and_status", ["organizationId", "status"]),

  // "Landscaping leads in Midland County: I'll pay $250." Entered for the
  // company automatically whenever such a lead opens a bidding round.
  standingBids: defineTable({
    organizationId: v.id("organizations"),
    county: v.string(),
    jobType: v.string(),
    amountCents: v.number(),
    /** When the amount last changed: a tie at one amount goes to whoever got there first. */
    amountSetAt: v.optional(v.string()),
    createdBy: v.id("users"),
    createdAt: v.string(),
    updatedAt: v.string(),
    /** Added by "Add demo bids"; "Remove demo data" takes it out. */
    isSample: v.optional(v.boolean()),
    /** Left over from a pause feature that was removed; ignored, kept so old rows still validate. */
    paused: v.optional(v.boolean()),
    /** Led its county and trade when standing was last worked out (lib/standing.ts). */
    wasLeading: v.optional(v.boolean()),
    /** When another company's bid took the lead from it; cleared when it leads again. */
    outbidAt: v.optional(v.string()),
    /** When the company last saw its bids, so an outbid is only news once. */
    outbidSeenAt: v.optional(v.string()),
  })
    .index("by_organization", ["organizationId"])
    .index("by_county_and_type", ["county", "jobType"]),

  // Building permits pulled from a city's public permit feed (lib/permits.ts),
  // mapped to the trades that do that work. Public record: address and work,
  // no contact details.
  permits: defineTable({
    source: v.string(),
    permitNumber: v.string(),
    name: v.string(),
    workClass: v.optional(v.string()),
    description: v.optional(v.string()),
    // What the work is, in the applicant's words.
    detail: v.optional(v.string()),
    status: v.optional(v.string()),
    address: v.optional(v.string()),
    // lib/parcels.ts addressKey of `address`, so an owner's property finds its permits. Optional until the backfill has run.
    addressKey: v.optional(v.string()),
    county: v.string(),
    city: v.string(),
    appliedAt: v.string(),
    issuedAt: v.optional(v.string()),
    lat: v.optional(v.number()),
    lng: v.optional(v.number()),
    residential: v.optional(v.boolean()),
    trades: v.array(v.string()),
    url: v.optional(v.string()),
    importedAt: v.string(),
    // From the city's permit portal (lib/energov.ts), filled in after import:
    // what the job is worth, its size, and the companies on it. Only contacts
    // with a company name are kept, so a homeowner pulling their own permit
    // is never stored.
    valuationCents: v.optional(v.number()),
    squareFeet: v.optional(v.number()),
    contacts: v.optional(
      v.array(
        v.object({
          role: v.string(),
          company: v.string(),
          person: v.optional(v.string()),
          phone: v.optional(v.string()),
          email: v.optional(v.string()),
        }),
      ),
    ),
    // The contractor's company, else the applicant's.
    builder: v.optional(v.string()),
    // When the portal was read for this permit (set too once it has failed 3 times).
    detailsAt: v.optional(v.string()),
    detailsTries: v.optional(v.number()),
    detailsError: v.optional(v.string()),
  })
    .index("by_permit_number", ["permitNumber"])
    .index("by_county_and_applied", ["county", "appliedAt"])
    .index("by_county_and_address_key", ["county", "addressKey"])
    .index("by_source_and_details", ["source", "detailsAt"]),

  // Who owns each Midland home: the appraisal roll from the city's public
  // ArcGIS (lib/parcels.ts), refreshed weekly. Public record, but only
  // Webb Leads staff and callers see it, never member companies. No phones.
  parcels: defineTable({
    county: v.string(),
    // The appraisal district's property id ("R000029279"); the key we upsert on.
    cadId: v.string(),
    pin: v.optional(v.string()),
    useCode: v.string(),
    // The district's own land code ("CWH03" is mini-storage in Midland), where the roll has one.
    landUse: v.optional(v.string()),
    siteAddress: v.string(),
    // lib/parcels.ts addressKey: the same house on a permit has the same key.
    addressKey: v.string(),
    // lib/parcels.ts looseKey: no directions or suffix, for code cases' short addresses.
    // Optional until the roll is next read.
    looseKey: v.optional(v.string()),
    // lib/parcels.ts streetKey ("COUNTRY CLUB DR"), for call lists by street.
    street: v.optional(v.string()),
    owner: v.string(),
    owner2: v.optional(v.string()),
    mailing: v.object({
      address: v.optional(v.string()),
      city: v.optional(v.string()),
      state: v.optional(v.string()),
      zip: v.optional(v.string()),
    }),
    ownerOccupied: v.boolean(),
    companyOwned: v.boolean(),
    marketValueCents: v.optional(v.number()),
    buildingValueCents: v.optional(v.number()),
    // "2021-10-11": roughly when the owner bought it.
    deedDate: v.optional(v.string()),
    // Land only (use codes C, D, E, O; Midland's district roll): its acres, this owner's share where it is split.
    acres: v.optional(v.number()),
    // Full legal size of a shared tract when separately recorded by the district.
    tractAcres: v.optional(v.number()),
    legal: v.optional(v.string()),
    // Midland land: how much of it each flood zone and wetland covers (landHazards.ts). Absent: not checked.
    hazards: v.optional(landHazardPercents),
    // Whose it is, as Outreach groups the roll (lib/outreach.ts OwnerGrouper.keyFor: the owner's name and where their tax
    // bill goes), and that mailing address's own key (an office that gets several owners' bills). Kept on the parcel so
    // everything an owner holds can be listed. "" when there is none; absent until filed (parcels:fileOwners).
    ownerKey: v.optional(v.string()),
    mailKey: v.optional(v.string()),
    // A storage or industrial building (lib/parcels.ts parcelKind): the ones whose deed history is read.
    kind: v.optional(v.union(v.literal("storage"), v.literal("industrial"))),
    // The owners before, newest deed first (lib/parcels.ts deedHistory): each row is who conveyed it and when, so the
    // first sold to today's owner. deedsReadFor is the deedDate it was read at ("" for none): a new deed is read again.
    deeds: v.optional(v.array(v.object({ seller: v.string(), date: v.optional(v.string()), instrument: v.optional(v.string()) }))),
    deedsReadFor: v.optional(v.string()),
    // "district": the city's layer had this parcel blank, and the appraisal district's page filled it (before the
    // certified roll was read; the roll now holds every such parcel and clears this).
    // "batchdata": the public roll doesn't have this parcel at all, and BatchData's property search does (batchParcels.ts).
    source: v.optional(v.union(v.literal("district"), v.literal("batchdata"))),
    // BatchData's land use code for the parcel ("C32" is self-storage), where it has been read there, and whether
    // BatchData says the last purchase was cash.
    vendorUse: v.optional(v.string()),
    cashBuyer: v.optional(v.boolean()),
    // When the appraisal district's own page was last read for who owns this today (parcels.ts refreshOwners): the
    // city's layer runs about a year behind, so from then on the owner, mailing address and deed date are the
    // district's, and the city's read only replaces them with a newer deed.
    districtAt: v.optional(v.string()),
    // From the appraisal district's certified roll (lib/districtRoll.ts, districtRoll.ts importRoll), the base for
    // Midland: rollAt is the import that last had this account (one the latest import didn't have is retired);
    // ownerId the district's own id for the owner; buildings the types of what is built ("RES", "WHSE", "MH");
    // returnedMail when the district's mail to the owner has come back; accounts every account that is this property
    // (more than one when the ownership is split across accounts).
    rollAt: v.optional(v.string()),
    ownerId: v.optional(v.string()),
    buildings: v.optional(v.array(v.string())),
    returnedMail: v.optional(v.boolean()),
    accounts: v.optional(v.array(v.string())),
    // The owner's homestead exemption here, as the roll last said (absent where the source doesn't tell), over-65
    // where it is one (Midland), and when the same owner's homestead went away: they moved out (signals.ts).
    homestead: v.optional(v.boolean()),
    over65: v.optional(v.boolean()),
    homesteadDroppedAt: v.optional(v.string()),
    // The roll no longer has this account as a property to keep (retired, merged into another account, or land now):
    // left out of the owners' build and every list. Kept, since contacts point at parcels.
    retiredAt: v.optional(v.string()),
    importedAt: v.string(),
  })
    .index("by_county_and_kind", ["county", "kind"])
    .index("by_county_and_district_at", ["county", "districtAt"])
    .index("by_county_and_owner_key", ["county", "ownerKey"])
    .index("by_county_and_mail_key", ["county", "mailKey"])
    .index("by_cad_id", ["cadId"])
    .index("by_county_and_address_key", ["county", "addressKey"])
    .index("by_county_and_loose_key", ["county", "looseKey"])
    .index("by_county_and_street", ["county", "street"])
    .index("by_county_and_deed", ["county", "deedDate"]),

  // One owners rebuild at a time for a county (outreachRebuild.ts): a dozen jobs ask for one when they finish, and two
  // at once do the work twice and can leave the older one's rows over the newer's. `again` is set by a request that
  // found one running: the running one starts one more when it ends.
  rebuildLocks: defineTable({
    county: v.string(),
    startedAt: v.number(),
    again: v.optional(v.boolean()),
  }).index("by_county", ["county"]),

  // Retired: nothing reads or writes it since Midland's parcels come from the district's certified roll. Kept only
  // so the deploy accepts the rows already stored. Parcels in the district's shapefile the app had no record of,
  // each waiting for its page to be read at the district.
  parcelFinds: defineTable({
    county: v.string(),
    cadId: v.string(),
    siteAddress: v.string(),
    marketValueCents: v.optional(v.number()),
    state: v.union(v.literal("waiting"), v.literal("kept"), v.literal("none")),
    why: v.optional(v.union(v.literal("land"), v.literal("unnumbered"), v.literal("unreadable"))),
    // What the district's page had built on one that wasn't kept ("GAR", "STG"): to see what the rule is passing over.
    buildings: v.optional(v.array(v.string())),
    seenAt: v.string(),
    lookedUpAt: v.optional(v.string()),
  })
    .index("by_cad_id", ["cadId"])
    .index("by_county_and_state", ["county", "state"]),

  // Retired, as parcelFinds. Midland's blank parcels: a street address inside a shape the city's layer had no owner
  // for, looked up at the appraisal district.
  parcelGaps: defineTable({
    county: v.string(),
    // lib/parcels.ts addressKey of the city's address point.
    addressKey: v.string(),
    number: v.string(),
    // The street's name alone ("NORMAN"), as the district's search takes it, and its direction when it has one.
    street: v.string(),
    dir: v.optional(v.string()),
    state: v.union(v.literal("waiting"), v.literal("found"), v.literal("none")),
    // The district's property ids kept for it.
    cadIds: v.optional(v.array(v.string())),
    // Why nothing was kept: the city's read already holds the property there ("held"), the district shows land or
    // a lot with no building ("land"), or the district has nothing at that number ("absent").
    why: v.optional(v.union(v.literal("held"), v.literal("land"), v.literal("absent"))),
    lookedUpAt: v.optional(v.string()),
    // The last listing of blanks that had it: one the city has since filled isn't seen again, and goes.
    seenAt: v.string(),
  })
    .index("by_county_and_address_key", ["county", "addressKey"])
    .index("by_county_and_state", ["county", "state", "street"])
    .index("by_county_and_seen", ["county", "seenAt"]),

  // Numbers a Webb Leads caller must not dial (calls.ts): the national and
  // Texas lists as uploaded in Ops (only the current upload of each counts),
  // and everyone who asked us not to call again, kept for good.
  doNotCall: defineTable({
    phone: v.string(),
    list: v.union(v.literal("national"), v.literal("texas"), v.literal("asked")),
    // The upload it came in (dncLists); not set on "asked".
    batchId: v.optional(v.id("dncLists")),
    addedAt: v.string(),
    addedBy: v.optional(v.id("users")),
    note: v.optional(v.string()),
  })
    .index("by_phone", ["phone"])
    .index("by_batch", ["batchId"]),

  // Each upload of a Do Not Call list. The newest finished one is current.
  dncLists: defineTable({
    list: v.union(v.literal("national"), v.literal("texas")),
    count: v.number(),
    startedAt: v.string(),
    // Set once every chunk is in; only then does it replace the last one.
    uploadedAt: v.optional(v.string()),
    uploadedBy: v.id("users"),
    current: v.boolean(),
    fileName: v.optional(v.string()),
  }).index("by_list_and_current", ["list", "current"]),

  // Every call a Webb Leads caller made from a call list, and how it went.
  outboundCalls: defineTable({
    parcelId: v.optional(v.id("parcels")),
    address: v.string(),
    owner: v.optional(v.string()),
    phone: v.string(),
    callerId: v.id("users"),
    outcome: v.union(
      v.literal("no_answer"),
      v.literal("voicemail"),
      v.literal("wrong_number"),
      v.literal("not_interested"),
      v.literal("callback"),
      v.literal("do_not_call"),
      v.literal("lead_taken"),
    ),
    note: v.optional(v.string()),
    callbackAt: v.optional(v.string()),
    trade: v.optional(v.string()),
    intakeLeadId: v.optional(v.id("intakeLeads")),
    at: v.string(),
  })
    .index("by_parcel", ["parcelId", "at"])
    .index("by_phone", ["phone", "at"])
    .index("by_caller_and_at", ["callerId", "at"])
    .index("by_at", ["at"]),

  // The businesses a company sells to by phone (prospects.ts), from a
  // spreadsheet. `place` orders each status: new companies best first (below
  // zero), then the time a missed call or a callback is due, or when it ended.
  prospects: defineTable({
    organizationId: v.id("organizations"),
    importId: v.string(),
    company: v.string(),
    phone: v.string(),
    trade: v.string(),
    tier: v.optional(v.string()),
    email: v.optional(v.string()),
    website: v.optional(v.string()),
    city: v.optional(v.string()),
    address: v.optional(v.string()),
    market: v.optional(v.string()),
    rating: v.optional(v.number()),
    reviews: v.optional(v.number()),
    notes: v.optional(v.string()),
    contactName: v.optional(v.string()),
    smartFilled: v.optional(v.literal(true)),
    // The same business in Outreach, where its email and owner are looked up.
    contactId: v.optional(v.id("outreachContacts")),
    // A deal counts as work even when no call was logged. Keep it on import undo.
    webbDealId: v.optional(v.id("webbSalesDeals")),
    status: prospectStatus,
    place: v.number(),
    lastCalledAt: v.optional(v.string()),
    lastOutcome: v.optional(prospectOutcome),
    lastNote: v.optional(v.string()),
    createdBy: v.id("users"),
    createdAt: v.string(),
    updatedAt: v.string(),
  })
    .index("by_phone", ["organizationId", "phone"])
    .index("by_status_and_place", ["organizationId", "status", "place"])
    .index("by_trade_and_place", ["organizationId", "trade", "status", "place"])
    .index("by_trade_first_call", ["organizationId", "trade", "status", "lastCalledAt", "createdAt"])
    .index("by_import", ["organizationId", "importId", "lastCalledAt"])
    .index("by_contact", ["contactId"])
    .index("by_business_email", ["organizationId", "email"])
    .searchIndex("search_company", { searchField: "company", filterFields: ["organizationId"] }),

  // One ordered assignment per Central date. Never copy a phone, name, or notes here.
  webbSalesDays: defineTable({
    organizationId: v.id("organizations"),
    date: v.string(),
    prospectIds: v.array(v.id("prospects")),
    replenished: v.number(),
  }).index("by_day", ["organizationId", "date"]),

  // The platform owner's sales records. Financial fields never travel with ordinary prospect reads.
  webbSalesDeals: defineTable({
    organizationId: v.id("organizations"),
    prospectId: v.id("prospects"),
    stage: webbSalesStage,
    nextAction: v.optional(v.string()),
    nextAt: v.optional(v.string()),
    pilotCents: v.number(),
    pilotPaidAt: v.optional(v.string()),
    monthlyCents: v.number(),
    note: v.optional(v.string()),
    updatedBy: v.id("users"),
    updatedAt: v.string(),
  }).index("by_organization", ["organizationId"]),

  // Platform Ops keeps only the rules, counts and review keys. Contact
  // details and drafts are read from current sources, never copied here.
  opsAutomationSettings: defineTable({
    organizationId: v.id("organizations"),
    kind: workflow,
    enabled: v.boolean(),
    hour: v.number(),
    days: v.optional(v.array(v.number())),
    dormantDays: v.optional(v.number()),
    updatedAt: v.number(),
  }).index("by_kind", ["organizationId", "kind"]),

  opsAutomationRuns: defineTable({
    organizationId: v.id("organizations"),
    kind: workflow,
    at: v.number(),
    trigger: v.union(v.literal("scheduled"), v.literal("manual")),
    status: v.union(v.literal("success"), v.literal("error")),
    keys: v.array(v.string()),
    summary: v.string(),
  })
    .index("by_client", ["organizationId", "at"])
    .index("by_kind", ["organizationId", "kind", "at"])
    .index("by_trigger", ["organizationId", "kind", "trigger", "at"]),

  opsAutomationReviews: defineTable({
    organizationId: v.id("organizations"),
    kind: workflow,
    key: v.string(),
    at: v.number(),
  }).index("by_key", ["organizationId", "kind", "key"]),

  // Every sales call to a prospect, and how it went.
  prospectCalls: defineTable({
    organizationId: v.id("organizations"),
    prospectId: v.id("prospects"),
    callerId: v.id("users"),
    outcome: prospectOutcome,
    note: v.optional(v.string()),
    at: v.string(),
  })
    .index("by_prospect", ["prospectId", "at"])
    .index("by_organization_and_at", ["organizationId", "at"]),

  // How many prospects are in each trade and status, kept as they move.
  // Homes whose last purchase was cash (cashSales.ts), from BatchData, one row a home; and who the buyer's agent was,
  // which staff read off the sold home's page and enter. `agent.name` "" is a page that names nobody.
  cashSales: defineTable({
    county: v.string(),
    // "bd:…", BatchData's id for the home.
    homeId: v.string(),
    address: v.string(),
    city: v.optional(v.string()),
    zip: v.optional(v.string()),
    soldOn: v.string(),
    buyer: v.string(),
    // Whose it is as Outreach groups owners (OwnerGrouper.keyFor), so one buyer's homes count together.
    buyerKey: v.string(),
    mailing: v.object({ address: v.optional(v.string()), city: v.optional(v.string()), state: v.optional(v.string()), zip: v.optional(v.string()) }),
    agent: v.optional(v.object({ name: v.string(), licenseNumber: v.optional(v.string()), brokerage: v.optional(v.string()), by: v.id("users"), at: v.string() })),
    importedAt: v.string(),
  })
    .index("by_home", ["homeId"])
    .index("by_county_and_sold", ["county", "soldOn"]),
  // Each paid search for cash sales: what was asked for, and what came back (each home returned is billed).
  cashSalePulls: defineTable({
    county: v.string(),
    since: v.string(),
    skip: v.number(),
    take: v.number(),
    status: v.union(v.literal("running"), v.literal("done"), v.literal("failed")),
    returned: v.optional(v.number()),
    added: v.optional(v.number()),
    found: v.optional(v.number()),
    error: v.optional(v.string()),
    by: v.id("users"),
    at: v.string(),
  }).index("by_county", ["county"]),

  prospectCounts: defineTable({
    organizationId: v.id("organizations"),
    trade: v.string(),
    status: prospectStatus,
    count: v.number(),
  }).index("by_place", ["organizationId", "trade", "status"]),

  // Homes posted for Midland's monthly courthouse foreclosure auction (first
  // Tuesday; lib/foreclosures.ts), typed in by staff from the county clerk's
  // public search, then what happened at the sale and who bought. The roll's
  // owner of a posted home is never called; the buyer of a sold one can be.
  foreclosures: defineTable({
    county: v.string(),
    saleDate: v.string(),
    kind: v.union(v.literal("mortgage"), v.literal("tax")),
    address: v.string(),
    addressKey: v.string(),
    parcelId: v.optional(v.id("parcels")),
    // The clerk's document number for the notice.
    instrument: v.optional(v.string()),
    status: v.union(v.literal("posted"), v.literal("sold"), v.literal("back_to_lender"), v.literal("cancelled")),
    buyer: v.optional(
      v.object({
        name: v.string(),
        company: v.boolean(),
        phone: v.optional(v.string()),
        email: v.optional(v.string()),
      }),
    ),
    salePriceCents: v.optional(v.number()),
    note: v.optional(v.string()),
    addedBy: v.id("users"),
    addedAt: v.string(),
    updatedAt: v.string(),
  })
    .index("by_county_and_sale", ["county", "saleDate"])
    .index("by_county_and_address_key", ["county", "addressKey"])
    .index("by_parcel", ["parcelId"]),

  // Public records that say a home's owner may want to sell (lib/signals.ts):
  // code violations, dilapidated buildings, demolition orders and stalled
  // permits, read from the city's ArcGIS. Matched to a home on the roll when
  // the address matches one home.
  signals: defineTable({
    county: v.string(),
    parcelId: v.optional(v.id("parcels")),
    address: v.string(),
    kind: v.union(v.literal("code_violation"), v.literal("dilapidated"), v.literal("demolition"), v.literal("stalled_permit")),
    // The violation, or the permit's status.
    detail: v.string(),
    status: v.optional(v.string()),
    // A code case groups several inspections.
    caseNumber: v.optional(v.string()),
    date: v.string(),
    // Unique per source record ("code:<inspection id>", "permit:<number>").
    sourceId: v.string(),
    importedAt: v.string(),
  })
    .index("by_source_id", ["sourceId"])
    .index("by_parcel", ["parcelId", "date"])
    .index("by_kind_and_date", ["kind", "date"])
    // The daily Outreach pass reads what came in since it last ran.
    .index("by_county_and_imported", ["county", "importedAt"]),

  // Every business with a Texas sales-tax permit in the county (lib/outlets.ts):
  // who runs the store at an address, whoever owns the building. Read weekly
  // from the Comptroller; rows the last read didn't see are dropped.
  outlets: defineTable({
    county: v.string(),
    // The Comptroller's taxpayer and outlet numbers, the key we upsert on.
    taxpayerNumber: v.string(),
    outletNumber: v.string(),
    name: v.string(),
    address: v.string(),
    // lib/parcels.ts addressKey, to find the parcel (and so the landlord).
    addressKey: v.string(),
    city: v.string(),
    zip: v.optional(v.string()),
    naics: v.optional(v.string()),
    // When it started selling there.
    at: v.optional(v.string()),
    // The taxpayer behind the outlet, often the owner by name, and where the tax mail goes.
    taxpayer: v.optional(v.string()),
    mailing: v.optional(v.object({ address: v.optional(v.string()), city: v.optional(v.string()), state: v.optional(v.string()), zip: v.optional(v.string()) })),
    importedAt: v.string(),
    seenAt: v.string(),
  })
    .index("by_outlet", ["taxpayerNumber", "outletNumber"])
    .index("by_county_and_address_key", ["county", "addressKey"])
    .index("by_county_and_seen", ["county", "seenAt"])
    .index("by_county_and_at", ["county", "at"]),

  // Every active real estate license holder in the county (lib/realtors.ts):
  // the agents and brokers, and the brokerages they hang their licenses
  // with. Read weekly from TREC; rows the last read didn't see are dropped.
  realtors: defineTable({
    county: v.string(),
    licenseNumber: v.string(),
    type: v.union(v.literal("agent"), v.literal("broker"), v.literal("brokerage")),
    name: v.string(),
    first: v.optional(v.string()),
    last: v.optional(v.string()),
    licensedAt: v.optional(v.string()),
    expiresAt: v.optional(v.string()),
    brokerage: v.optional(v.object({ licenseNumber: v.string(), name: v.string(), type: v.union(v.literal("agent"), v.literal("broker"), v.literal("brokerage")) })),
    brokerageSince: v.optional(v.string()),
    supervisor: v.boolean(),
    importedAt: v.string(),
    seenAt: v.string(),
  })
    .index("by_license", ["licenseNumber"])
    .index("by_county_and_seen", ["county", "seenAt"])
    .index("by_county_and_last", ["county", "last"])
    .index("by_county_and_type", ["county", "type"]),

  // Owners with 5 or more Midland homes on the roll ("tired landlords").
  landlords: defineTable({
    county: v.string(),
    owner: v.string(),
    homes: v.number(),
  }).index("by_county_and_owner", ["county", "owner"]),

  // A home's motivated-seller lists and stack score (lib/signals.ts), one row
  // per home on at least one list, kept current as signals and the roll change.
  distress: defineTable({
    county: v.string(),
    parcelId: v.id("parcels"),
    score: v.number(),
    lists: v.array(v.string()),
    codeCases: v.number(),
    seriousCases: v.number(),
    lastSignalAt: v.optional(v.string()),
    updatedAt: v.string(),
  })
    .index("by_parcel", ["parcelId"])
    .index("by_county_and_score", ["county", "score"]),

  // One row per home and list, so a list can be read by score on its own.
  distressLists: defineTable({
    county: v.string(),
    parcelId: v.id("parcels"),
    list: v.string(),
    score: v.number(),
  })
    .index("by_parcel", ["parcelId"])
    .index("by_list_and_score", ["county", "list", "score"]),

  // Court and tax records staff upload from records requests (signals.ts addRecords): tax-delinquent, probate, lis
  // pendens, divorce, eviction, heirship, tax suits, liens, fires, unsafe buildings. Kept apart from the city's records (signals), which Outreach shows contractors: these
  // only ever count toward a home's seller score. parcelId is the home it was matched to, by address or by owner name.
  sellerRecords: defineTable({
    county: v.string(),
    kind: recordKind,
    parcelId: v.optional(v.id("parcels")),
    address: v.optional(v.string()),
    owner: v.optional(v.string()),
    detail: v.optional(v.string()),
    caseNumber: v.optional(v.string()),
    // The record's own date (filed, recorded), or the upload's when the list gave none.
    date: v.string(),
    // Unique per record, so an upload sent twice adds nothing.
    sourceId: v.string(),
    importedAt: v.string(),
    // Tax-delinquent: what is owed in all and over how many years. Probate: the executor or administrator.
    owedCents: v.optional(v.number()),
    yearsOwed: v.optional(v.number()),
    contactName: v.optional(v.string()),
    // A direct balance must not follow a property to a different owner.
    mcadOwnerKey: v.optional(v.string()),
    // The last file this record was in: a new tax roll drops the ones that weren't (signals.ts replaceRoll).
    uploadId: v.optional(v.id("sellerUploads")),
    // Midland's city, school, college and hospital taxes are billed by the appraisal district ("cad"), the county's by
    // the tax office: the same account can owe both, and a new roll from one never drops the other's.
    source: v.optional(v.literal("cad")),
  })
    .index("by_source_id", ["sourceId"])
    .index("by_parcel", ["parcelId"])
    .index("by_county_and_kind", ["county", "kind"])
    .index("by_county_kind_and_date", ["county", "kind", "date"])
    .index("by_county_kind_source_and_upload", ["county", "kind", "source", "uploadId"]),

  // One county file being uploaded, a few hundred rows at a time (signals.ts startUpload). A tax roll replaces the
  // one before only once every row has arrived and staff confirmed how many owners drop off.
  sellerUploads: defineTable({
    county: v.string(),
    kind: recordKind,
    source: v.optional(v.literal("cad")),
    // A direct residential subset can never replace a full appraisal district roll.
    directMcad: v.optional(v.boolean()),
    // Rows the file has, and rows received so far.
    rows: v.number(),
    received: v.number(),
    matched: v.number(),
    status: v.union(v.literal("loading"), v.literal("done"), v.literal("replacing"), v.literal("replaced")),
    dropped: v.optional(v.number()),
    startedBy: v.id("users"),
    startedAt: v.string(),
    finishedAt: v.optional(v.string()),
  }).index("by_county_kind_and_start", ["county", "kind", "startedAt"]),

  // One shared switch for the staff-only Midland source, like the shared county records inbox.
  mcadSync: defineTable({
    enabled: v.boolean(),
    enabledBy: v.id("users"),
    anchorDay: v.number(),
    nextAt: v.optional(v.string()),
    attempt: v.number(),
    fetching: v.boolean(),
    lastAttempt: v.optional(v.string()),
    lastChecked: v.optional(v.string()),
    error: v.optional(v.string()),
    failures: v.number(),
    retryAt: v.optional(v.string()),
    unchanged: v.optional(v.boolean()),
    latest: v.optional(v.id("recordFiles")),
    lastSaved: v.optional(v.id("recordFiles")),
  }),

  // A records request emailed to a county office (recordRequests.ts): one row each time it's asked.
  recordRequests: defineTable({
    // Which office and list (lib/recordOffices.ts).
    office: v.string(),
    email: v.string(),
    name: v.string(),
    phone: v.string(),
    subject: v.string(),
    body: v.string(),
    status: v.union(v.literal("sending"), v.literal("sent"), v.literal("failed")),
    error: v.optional(v.string()),
    // The office's answer comes to r-<token>@REPLY_DOMAIN, into the app; or to the asker's own email when replies aren't set up.
    replyToken: v.string(),
    repliesHere: v.optional(v.boolean()),
    // Ask again three months on. Only ever switched on by staff.
    repeat: v.boolean(),
    askedBy: v.id("users"),
    createdAt: v.string(),
    sentAt: v.optional(v.string()),
    answeredAt: v.optional(v.string()),
    // When staff last wrote back on it (a PDF: "could you send a spreadsheet").
    wroteBackAt: v.optional(v.string()),
  })
    .index("by_office", ["office", "createdAt"])
    .index("by_token", ["replyToken"]),

  // An email that came back on a request. Its files are recordFiles.
  recordReplies: defineTable({
    requestId: v.id("recordRequests"),
    emailId: v.string(),
    from: v.string(),
    subject: v.string(),
    text: v.string(),
    // From the office that was asked, as far as the email's own checks can tell.
    trusted: v.boolean(),
    auto: v.boolean(),
    receivedAt: v.string(),
    status: v.union(v.literal("loading"), v.literal("done"), v.literal("failed")),
    files: v.number(),
    error: v.optional(v.string()),
  })
    .index("by_email_id", ["emailId"])
    .index("by_request", ["requestId", "receivedAt"]),

  // A county list, emailed back or picked by staff: kept as it came, checked, and saved to the lists only when staff
  // say so (recordFiles.ts). The rows themselves are in private storage, not here.
  recordFiles: defineTable({
    county: v.string(),
    kind: recordKind,
    source: v.optional(v.literal("cad")),
    requestId: v.optional(v.id("recordRequests")),
    replyId: v.optional(v.id("recordReplies")),
    mcad: v.optional(v.object({
      url: v.string(), year: v.number(), digest: v.string(), attempt: v.number(),
      fileDate: v.optional(v.string()), snapshot: v.optional(v.boolean()), excluded: v.optional(v.number()), layout: v.optional(v.string()),
    })),
    // The email's own id for this attachment, so one read twice is one file.
    attachmentId: v.optional(v.string()),
    uploadedBy: v.optional(v.id("users")),
    from: v.optional(v.string()),
    name: v.string(),
    receivedAt: v.string(),
    updatedAt: v.string(),
    originalId: v.id("_storage"),
    rowsId: v.optional(v.id("_storage")),
    unclearId: v.optional(v.id("_storage")),
    status: v.union(
      v.literal("held"), v.literal("checking"), v.literal("ready"), v.literal("saving"), v.literal("saved"), v.literal("unreadable"), v.literal("failed"), v.literal("set_aside"),
    ),
    error: v.optional(v.string()),
    check: v.optional(v.object({
      read: v.number(),
      rows: v.number(),
      matched: v.number(),
      unclear: v.number(),
      paid: v.number(),
      empty: v.number(),
      foreclosures: v.number(),
      // Left out as not about a property in trouble: lien releases, car fires, dropped suits.
      skipped: v.optional(v.number()),
      newest: v.optional(v.string()),
      warnings: v.array(v.string()),
    })),
    uploadId: v.optional(v.id("sellerUploads")),
    // Rows saved so far; then what saving did.
    progress: v.optional(v.number()),
    saved: v.optional(v.object({ matched: v.number(), unclear: v.number(), notFound: v.number(), missing: v.number(), partial: v.boolean() })),
    // Lines staff have placed by hand since.
    placed: v.optional(v.array(v.number())),
    // Sent by the owner's agent (agentPart): what the list says, as a hash, so one sent twice is one file.
    importId: v.optional(v.string()),
  })
    .index("by_received", ["receivedAt"])
    .index("by_mcad_digest", ["mcad.digest"])
    .index("by_import", ["importId"])
    .index("by_reply", ["replyId"]),

  // A list the owner's agent is sending, packed and in parts. Gone once it's put together, or after a day.
  recordParts: defineTable({
    importId: v.string(),
    part: v.number(),
    of: v.number(),
    data: v.string(),
  }).index("by_import", ["importId", "part"]),

  // How many homes are on each list, refreshed after each sync.
  sellerCounts: defineTable({
    county: v.string(),
    counts: v.record(v.string(), v.number()),
    stacked: v.number(),
    total: v.number(),
    updatedAt: v.string(),
  }).index("by_county", ["county"]),

  // Outreach (lib/outreach.ts): the roll grouped into who owns what. One row
  // per owner and mailing address, or per office that gets the tax bills for
  // several owners' properties. Rebuilt after each weekly roll read; rows
  // from an older build are dropped. Between builds, a daily pass folds in
  // the city's new records and remakes the permit companies (outreachRefresh.ts).
  owners: defineTable({
    county: v.string(),
    key: v.string(),
    // A contractor or designer is a company on the city's permits, not an owner on the roll; its parcels are permits.
    // An occupant is a business in a space it doesn't own; its parcels are its locations.
    // A realtor is a licensed agent or broker, with no parcels at all.
    kind: v.union(v.literal("owner"), v.literal("office"), v.literal("contractor"), v.literal("designer"), v.literal("occupant"), v.literal("realtor"), v.literal("seller")),
    name: v.string(),
    company: v.boolean(),
    mailing: v.object({
      address: v.optional(v.string()),
      city: v.optional(v.string()),
      state: v.optional(v.string()),
      zip: v.optional(v.string()),
    }),
    parcels: v.number(),
    residential: v.number(),
    multifamily: v.number(),
    commercial: v.number(),
    totalValueCents: v.number(),
    maxValueCents: v.number(),
    // The most valuable of each kind they own, for the list row and value filters.
    homeValueCents: v.optional(v.number()),
    rentalValueCents: v.optional(v.number()),
    commercialValueCents: v.optional(v.number()),
    multifamilyValueCents: v.optional(v.number()),
    // Self-storage and industrial buildings (lib/parcels.ts isStorageParcel, isIndustrialParcel): how many, the most
    // valuable, the newest deed among them, and how many were bought within RECENT_BUY_YEARS as of the last rebuild.
    storage: v.optional(v.number()),
    storageValueCents: v.optional(v.number()),
    storageDeed: v.optional(v.string()),
    storageRecent: v.optional(v.number()),
    industrial: v.optional(v.number()),
    industrialValueCents: v.optional(v.number()),
    industrialDeed: v.optional(v.string()),
    industrialRecent: v.optional(v.number()),
    // Land with no home or business on it (lib/parcels.ts isLandUse), counted apart from `parcels`: how many pieces,
    // how many of them lots and how many rural, the most valuable, the acres in all and of the rural land, and the
    // newest and the oldest deed among them.
    land: v.optional(v.number()),
    lots: v.optional(v.number()),
    rural: v.optional(v.number()),
    landValueCents: v.optional(v.number()),
    landAcres: v.optional(v.number()),
    landParcels: v.optional(v.array(landParcel)),
    ruralAcres: v.optional(v.number()),
    landDeed: v.optional(v.string()),
    landSince: v.optional(v.string()),
    // Who they bought those buildings from, the newest purchases first, where the deed history has been read.
    storageFrom: v.optional(v.array(v.object({ name: v.string(), date: v.optional(v.string()) }))),
    industrialFrom: v.optional(v.array(v.object({ name: v.string(), date: v.optional(v.string()) }))),
    // A seller (a past owner, from the deed history): what they sold, newest first, and how many properties they still hold here.
    sales: v.optional(
      v.array(
        v.object({ kind: v.union(v.literal("storage"), v.literal("industrial"), v.literal("commercial"), v.literal("multifamily"), v.literal("home")), parcelId: v.string(), address: v.string(), useCode: v.string(), valueCents: v.optional(v.number()), to: v.string(), date: v.optional(v.string()) }),
      ),
    ),
    holds: v.optional(v.number()),
    // An owner: what they sold before on any property with a deed history here, newest first (lib/outreach.ts DealIndex).
    soldBefore: v.optional(
      v.array(v.object({ kind: v.optional(v.union(v.literal("storage"), v.literal("industrial"))), parcelId: v.string(), address: v.string(), useCode: v.string(), valueCents: v.optional(v.number()), to: v.string(), date: v.optional(v.string()), heldMonths: v.optional(v.number()) })),
    ),
    // An owner: how many they hold were bought within lib/outreach.ts ACTIVE_BUY_YEARS, and how many they resold soon after buying.
    boughtRecent: v.optional(v.number()),
    flips: v.optional(v.number()),
    // A seller of commercial buildings, apartments or houses within lib/outreach.ts SELLER_YEARS: how many, the most valuable, the newest sale.
    sold: v.optional(v.object({ commercial: v.optional(v.object({ count: v.number(), valueCents: v.number(), date: v.optional(v.string()) })), multifamily: v.optional(v.object({ count: v.number(), valueCents: v.number(), date: v.optional(v.string()) })), home: v.optional(v.object({ count: v.number(), valueCents: v.number(), date: v.optional(v.string()) })) })),
    // A storage owner's name on the sign ("KO Storage"), when the roll's name is only the LLC behind it.
    brand: v.optional(v.string()),
    ownerOccupied: v.boolean(),
    outOfState: v.boolean(),
    latestDeed: v.optional(v.string()),
    // The deed on the home they live in, for the long-owned list.
    homeDeed: v.optional(v.string()),
    useCodes: v.array(v.string()),
    streets: v.array(v.string()),
    tops: v.record(v.string(), outreachProperty),
    // An office: how many different owners it gets bills for.
    owners: v.optional(v.number()),
    // The newest public records on their properties (lib/signals.ts), the trades those call for, and when the newest was.
    signals: v.optional(v.array(ownerSignal)),
    // Their highest-scoring home's seller score and the lists behind it (signals.ts): the likely-to-sell list.
    seller: v.optional(v.object({ score: v.number(), lists: v.array(v.string()) })),
    // Their properties with records the wholesale lists go by (lib/wholesale.ts). Staff only.
    wholesale: v.optional(v.array(wholesaleProperty)),
    trades: v.optional(v.array(v.string())),
    latestAt: v.optional(v.string()),
    // A contractor or occupant: the people its permits name.
    contacts: v.optional(v.array(ownerContact)),
    // An occupant: which sources named it, what kind of business, and the taxpayer behind it.
    sources: v.optional(v.array(v.union(v.literal("occupancy"), v.literal("permit"), v.literal("outlet")))),
    businessKind: v.optional(v.string()),
    taxpayer: v.optional(v.string()),
    // A realtor: the license, and the brokerage they hang it with.
    license: v.optional(realtorLicense),
    brokerage: v.optional(v.string()),
    buildId: v.string(),
  })
    .index("by_county_and_key", ["county", "key"])
    .index("by_county_and_build", ["county", "buildId"])
    // The daily pass remakes the permit companies alone, and drops the ones it didn't write.
    .index("by_county_kind_and_build", ["county", "kind", "buildId"]),

  // One row per owner and facet (investor, office, commercial…), sorted by
  // what matters for that facet, so a list reads one index top-down.
  ownerFacets: defineTable({
    county: v.string(),
    facet: v.string(),
    ownerId: v.id("owners"),
    sort: v.number(),
    // landFacts marks a complete set of filterable tracts, even those without recorded acres.
    // Old acreage-only indexes omit addresses and landFacts until the next rebuild.
    landFacts: v.optional(v.object({
      company: v.boolean(), exclusive: v.boolean(),
      owner: v.union(v.literal("individual"), v.literal("company"), v.literal("trust")),
      region: v.optional(v.union(v.literal("local"), v.literal("texas"), v.literal("outside"))),
      zip: v.optional(v.string()),
    })),
    tracts: v.optional(v.array(v.object({
      acres: v.optional(v.number()), tractAcres: v.optional(v.number()),
      useCode: v.string(), improved: v.optional(v.boolean()),
      address: v.optional(v.string()), legal: v.optional(v.string()),
      hazards: v.optional(landHazardPercents),
      valueCents: v.optional(v.number()), deedDate: v.optional(v.string()),
    }))),
    buildId: v.string(),
  })
    .index("by_facet_and_sort", ["county", "facet", "sort"])
    .index("by_owner", ["ownerId"]),

  // A private agent handles one saved research brief per connected company.
  // Keep completion receipts even if someone later archives a result list.
  scoutWeeklyPlans: defineTable({
    organizationId: v.id("organizations"),
    userId: v.id("users"),
    mailboxId: v.id("mailboxes"),
    company: v.string(),
    sourceId: v.id("outreachLists"),
    active: v.boolean(),
    target: v.number(),
    revision: v.number(),
    startsOn: v.string(),
    runs: v.array(v.object({
      date: v.string(), revision: v.number(), title: v.string(), count: v.number(),
      listId: v.optional(v.id("outreachLists")),
    })),
  }).index("by_organization", ["organizationId"]),

  // A company's saved outreach lists, and their rows as they were when saved.
  outreachLists: defineTable({
    // The businesses in Prospects (prospects.ts), one list a trade. Filled from there, never from county records.
    prospectTrade: v.optional(v.string()),
    // The agents or the buyers from Cash sales (cashSales.ts). Filled from there, never from county records.
    cashSales: v.optional(v.union(v.literal("agents"), v.literal("buyers"))),
    // County searches keep their original filters and normal list refresh behavior.
    scoutSearch: v.optional(scoutSearch),
    research: v.optional(v.object({
      campaignId: v.id("emailCampaigns"), digest: v.string(), scout: v.optional(scoutBrief),
    })),
    organizationId: v.id("organizations"),
    title: v.string(),
    definition: outreachDefinition,
    rowCount: v.number(),
    /** How many owners the definition reaches, so the cap is never mistaken for the count; a floor when truncated. */
    total: v.optional(v.number()),
    // Land only, matching parcel records across all pages, before grouping by owner.
    parcelCount: v.optional(v.number()),
    done: v.number(),
    truncated: v.boolean(),
    createdBy: v.id("users"),
    createdAt: v.string(),
    /** Kept at the top of the list picker. */
    pinned: v.optional(v.boolean()),
    /** Done with: out of the picker's way (its contacts stay), until it's brought back. */
    archivedAt: v.optional(v.string()),
    /** A new list still adding owners after the first, in the background (outreach.fillList). */
    filling: v.optional(v.boolean()),
    /**
     * The list's numbers besides `done` (its worked owners): the worked owners only this list holds, and what it has
     * turned into in Leads. Counted from the list's own owners by outreach.recount, a page at a time, when the page
     * asks (outreach.tally); `countedAt` is the moment that count began.
     */
    kept: v.optional(v.number()),
    results: v.optional(listResults),
    /** What the company has paid to look up this list's owners (phones found, research answered), counted with the rest. */
    spentCents: v.optional(v.number()),
    countedAt: v.optional(v.string()),
    /**
     * A list keeps itself up to date (outreach.refreshList): when the records it's built from change, owners who newly
     * match are added. `refreshedAt` is when it was last checked; `fresh` is what recent checks added (how many, since
     * when, and when the last of them came), for "4 new since Nov 10".
     */
    refreshedAt: v.optional(v.string()),
    fresh: v.optional(v.object({ since: v.string(), at: v.string(), count: v.number() })),
    /**
     * Deleted, with owners still being taken off it in the background (a list longer than one step of outreach.remove):
     * gone from the lists already. `alsoWorked` is how the delete was asked for.
     */
    removing: v.optional(v.object({ alsoWorked: v.boolean() })),
  }).index("by_organization", ["organizationId"])
    .index("by_scout_request", ["organizationId", "createdBy", "scoutSearch.requestId"]),

  /** Lists moved from one of the owner's companies to a real estate account (moveLists.ts), and how far a move is. */
  listMoves: defineTable({
    fromId: v.id("organizations"),
    toId: v.id("organizations"),
    listIds: v.array(v.id("outreachLists")),
    by: v.id("users"),
    /** checking: nothing has moved yet. stopped: it never started, `busy` says why. */
    status: v.union(v.literal("checking"), v.literal("moving"), v.literal("confirming"), v.literal("done"), v.literal("stopped"), v.literal("short")),
    /** Where the current pass is: which list, and the page after this. */
    at: v.number(),
    cursor: v.optional(v.string()),
    /** Only the newest run of a move goes on. */
    run: v.number(),
    /** What the lists held before, and what the new account holds of them after. */
    before: moveCounts,
    after: moveCounts,
    /** Owners that can't move yet: still being looked up, or with an email not sent yet. */
    busy: v.object({ lookups: v.number(), emails: v.number() }),
    startedAt: v.string(),
    updatedAt: v.string(),
  }).index("by_to", ["toId", "startedAt"]).index("by_from", ["fromId", "startedAt"]),

  // The lists' rows before contacts (outreach:migrateRows moves them over on deploy; drop the table once it has run clean).
  outreachRows: defineTable({
    listId: v.id("outreachLists"),
    organizationId: v.id("organizations"),
    key: v.string(),
    name: v.string(),
    company: v.optional(v.string()),
    mailing: v.object({
      address: v.optional(v.string()),
      city: v.optional(v.string()),
      state: v.optional(v.string()),
      zip: v.optional(v.string()),
    }),
    property: outreachProperty,
    properties: v.number(),
    totalValueCents: v.number(),
    why: v.string(),
    status: outreachRowStatus,
    note: v.optional(v.string()),
    updatedAt: v.optional(v.string()),
  }).index("by_list", ["listId"]),

  landDeals: defineTable({
    organizationId: v.id("organizations"),
    contactId: v.id("outreachContacts"),
    parcelId: v.id("parcels"),
    input: landDealInput,
    version: v.number(),
    history: v.array(landDealEvent),
    followUpOrder: v.string(),
    updatedAt: v.string(),
    updatedBy: v.id("users"),
  })
    .index("by_owner_parcel", ["organizationId", "contactId", "parcelId"])
    .index("by_follow_up", ["organizationId", "followUpOrder"]),

  // A company's CRM: one row per owner it has pulled, whichever lists put
  // them there. Lists tag a contact; the contact keeps its status, note and
  // any phone or email the company paid to unlock.
  outreachContacts: defineTable({
    // An import stays attached to the existing business. Keep a source for each
    // field added, including when another file fills a later gap.
    smartImport: v.optional(v.object({
      id: v.string(), at: v.string(), by: v.id("users"), added: v.boolean(), undo: v.optional(v.string()),
      company: v.string(), email: v.optional(v.string()), trade: v.string(),
      version: v.string(), rowKey: v.string(), pendingNotes: v.optional(v.string()),
      market: v.optional(v.string()), tier: v.optional(v.string()), rating: v.optional(v.number()), reviews: v.optional(v.number()),
      website: v.optional(v.string()),
      evidence: v.array(v.object({
        fields: v.array(v.string()), origin: v.optional(v.string()), sources: v.optional(v.array(v.string())),
        emailKind: v.optional(v.union(v.literal("direct"), v.literal("company"))),
      })),
    })),
    // The same contact can appear on many lists. Cache completed public
    // searches, including no match, without storing snippets or dates of birth.
    freeSearch: v.optional(v.object({identity: v.string(), age: v.boolean()})),
    ageHints: v.optional(v.object({identity:v.string(),band:v.optional(ageBand),conflict:v.optional(v.boolean()),seniorRoll:v.optional(v.string())})),
    // No full DOB. A manual dismissal blocks reimport for this identity.
    ownerBirth: v.optional(v.object({
      identity: v.string(), year: v.union(v.number(), v.null()), recordedAt: v.string(), domain: v.optional(v.string()),
    })),
    organizationId: v.id("organizations"),
    key: v.string(),
    name: v.string(),
    company: v.optional(v.string()),
    // A storage owner's name on the sign ("KO Storage" for KOSF II MIDLAND LLC), shown under the name and found by search.
    brand: v.optional(v.string()),
    mailing: v.object({
      address: v.optional(v.string()),
      city: v.optional(v.string()),
      state: v.optional(v.string()),
      zip: v.optional(v.string()),
    }),
    // Absent for a row that owns nothing here (a realtor): lookups that need an address skip.
    property: v.optional(outreachProperty),
    properties: v.number(),
    totalValueCents: v.number(),
    why: v.string(),
    kinds: v.array(outreachWho),
    listIds: v.array(v.id("outreachLists")),
    // Keep the contact when its last list goes. Land deals are shared across lists.
    hasLandDeal: v.optional(v.boolean()),
    // Kept with listIds, the name and the mailing address (outreach.ts filing): how many lists the owner is on, its
    // company family ("NUKA HIVA ALPHA") and its mailing address's key, each indexed.
    onLists: v.optional(v.number()),
    family: v.optional(v.string()),
    mail: v.optional(v.string()),
    // The decision maker's own address as a key, to find the same person behind another owner.
    home: v.optional(v.string()),
    // A business's own site, when it's known: lookups start from it instead of guessing one from the name.
    website: v.optional(v.string()),
    status: outreachRowStatus,
    note: v.optional(v.string()),
    // Earlier call tracking, no longer written (calls are worked in Leads).
    followUpOn: v.optional(v.string()),
    touches: v.optional(v.array(outreachTouch)),
    /** The lead they became on the Leads page. */
    leadId: v.optional(v.id("leads")),
    /** When it was sent to Leads; every owner of one send shares it, so the send can be taken back. */
    sentAt: v.optional(v.string()),
    // Earlier: the client a contact was made into directly.
    clientId: v.optional(v.id("clients")),
    phones: v.optional(v.array(outreachPhone)),
    emails: v.optional(v.array(outreachEmail)),
    person: v.optional(outreachPerson),
    research: v.optional(outreachResearch),
    /** The question a running research cell is answering. */
    researchQuestion: v.optional(v.string()),
    // Its last list was deleted while a lookup of its was running: what the delete asked for, applied once the lookup
    // lands (outreach.ts settleAfterLookup). "keep": it stays only if it holds work; "drop": it goes unless a lead or client.
    afterLookup: v.optional(v.union(v.literal("keep"), v.literal("drop"))),
    enrichment: v.optional(outreachEnrichment),
    unlock: v.optional(outreachUnlock),
    /** The newest public record of each kind on the property, kept here so the page needn't look each owner's up (lib/contactSignals.ts). */
    signals: v.optional(v.array(v.object({ kind: ownerSignal.fields.kind, detail: v.string(), date: v.string(), importedAt: v.string() }))),
    /** Where email outreach stands with them (emailOutreach.ts): kept apart from status, which a reply still moves to "lead". */
    email: v.optional(
      v.object({
        state: v.union(v.literal("drafted"), v.literal("scheduled"), v.literal("emailed"), v.literal("replied"), v.literal("opted_out")),
        at: v.string(),
        /** The reply's own words, once they've answered. */
        replyText: v.optional(v.string()),
      }),
    ),
    /** When someone here last texted them from their own phone (ownerTexts.ts). */
    texted: v.optional(v.string()),
    /** When someone last typed in a call, a text or a note about them (conversations.ts). */
    talked: v.optional(v.string()),
    createdAt: v.string(),
    updatedAt: v.optional(v.string()),
  })
    .index("by_organization", ["organizationId"])
    .index("by_organization_and_key", ["organizationId", "key"])
    .index("by_smart_company", ["organizationId", "smartImport.company"])
    .index("by_smart_email", ["organizationId", "smartImport.email"])
    .index("by_smart_undo", ["organizationId", "smartImport.undo"])
    .index("by_business_name", ["organizationId", "company"])
    .index("by_lead", ["leadId"])
    .index("by_key", ["key"])
    .index("by_parcel", ["property.parcelId"])
    // What changed since a moment, for the page's live feed (outreach.changes): every write stamps updatedAt.
    .index("by_organization_and_updated", ["organizationId", "updatedAt"])
    // How an owner is filed besides its lists (outreach.ts filing), so nothing has to read every owner of a company:
    // those on no list, a company's sister entities, the owners billed at one address, and the owners of one send to Leads.
    .index("by_organization_and_on_lists", ["organizationId", "onLists"])
    .index("by_organization_and_family", ["organizationId", "family"])
    .index("by_organization_and_mail", ["organizationId", "mail"])
    .index("by_organization_and_home", ["organizationId", "home"])
    .index("by_organization_and_sent", ["organizationId", "sentAt"]),

  // Which owners are on which list, a row each (an owner's listIds says the same): a list's owners can be read a
  // page at a time, which an array on the owner can't be indexed for.
  outreachMembers: defineTable({
    organizationId: v.id("organizations"),
    listId: v.id("outreachLists"),
    contactId: v.id("outreachContacts"),
    // A list's own property and totals, separate from an owner's shared contact and lookup history.
    snapshot: v.optional(v.object({
      property: outreachProperty,
      properties: v.number(),
      totalValueCents: v.number(),
      why: v.string(),
    })),
  })
    .index("by_list", ["listId"])
    .index("by_contact", ["contactId"])
    .index("by_list_contact", ["listId", "contactId"]),

  // Email outreach (emailOutreach.ts). A company's own Gmail, connected
  // once with Google's send-only permission; the refresh token is sealed
  // (lib/secretBox.ts), never stored in the clear. One live mailbox a company.
  mailboxes: defineTable({
    organizationId: v.id("organizations"),
    /** Who connected it. */
    userId: v.id("users"),
    email: v.string(),
    name: v.optional(v.string()),
    refreshTokenEnc: v.string(),
    accessToken: v.optional(v.string()),
    accessExpiresAt: v.optional(v.number()),
    /** How many it sends a working day. */
    dailyCap: v.number(),
    warmup: v.optional(v.object({
      day: v.string(),
      limit: v.number(),
      cleanDays: v.number(),
      accepted: v.boolean(),
      issue: v.optional(v.union(v.literal("error"), v.literal("unsubscribe"))),
    })),
    testAttempts: v.optional(v.array(v.number())),
    /** Paused by the company: nothing is sent until they resume it. */
    pausedAt: v.optional(v.string()),
    connectedAt: v.string(),
    /** Disconnected, or Google took the permission back (lastError says which). */
    revokedAt: v.optional(v.string()),
    lastError: v.optional(v.string()),
  }).index("by_organization", ["organizationId"]),

  // The OAuth state of a Connect Gmail on its way to Google and back: only its hash, for ten minutes.
  // The Ads library's Google Drive folder (adDrive.ts): clips shared to it from a phone are imported by the
  // runner in the background. One per trade; the refresh token sealed (lib/secretBox.ts).
  adDrive: defineTable({
    trade: v.string(),
    email: v.optional(v.string()),
    refreshTokenEnc: v.string(),
    accessToken: v.optional(v.string()),
    accessExpiresAt: v.optional(v.number()),
    /** The folder watched, found by its name. */
    folderName: v.string(),
    folderId: v.optional(v.string()),
    /** Who connected it: the imported clips are filed as theirs. */
    connectedBy: v.id("users"),
    connectedAt: v.string(),
    lastCheckedAt: v.optional(v.string()),
    error: v.optional(v.string()),
    revokedAt: v.optional(v.string()),
  }).index("by_trade", ["trade"]),
  adDriveStates: defineTable({
    stateHash: v.string(),
    userId: v.id("users"),
    trade: v.string(),
    returnTo: v.string(),
    expiresAt: v.number(),
  }).index("by_state", ["stateHash"]),
  // One file found in the Drive folder, on its way into the library.
  adDriveImports: defineTable({
    trade: v.string(),
    fileId: v.string(),
    name: v.string(),
    size: v.optional(v.number()),
    status: v.union(v.literal("waiting"), v.literal("working"), v.literal("done"), v.literal("failed")),
    error: v.optional(v.string()),
    note: v.optional(v.string()),
    assetId: v.optional(v.id("adAssets")),
    claimedAt: v.optional(v.number()),
    createdAt: v.string(),
    updatedAt: v.string(),
  })
    .index("by_file", ["fileId"])
    .index("by_status", ["status"])
    .index("by_trade", ["trade"]),

  mailboxStates: defineTable({
    stateHash: v.string(),
    userId: v.id("users"),
    organizationId: v.id("organizations"),
    /** The app page to come back to. */
    returnTo: v.string(),
    expiresAt: v.number(),
  }).index("by_state", ["stateHash"]),

  // One batch of emails written together: the owners picked, the follow-up days, and how far it's got.
  emailCampaigns: defineTable({
    imported: v.optional(v.boolean()),
    organizationId: v.id("organizations"),
    createdBy: v.id("users"),
    createdAt: v.string(),
    /** Days after the first email for each follow-up; empty when they're off. */
    followUps: v.array(v.number()),
    status: v.union(v.literal("drafting"), v.literal("review"), v.literal("sending"), v.literal("done"), v.literal("cancelled")),
    approvedAt: v.optional(v.string()),
    /** The company's template as it stood when the batch was started: each draft is it, filled in for the owner. Absent when the AI writes each one. */
    template: v.optional(v.object({ subject: v.string(), body: v.string(), followUps: v.array(v.string()) })),
  }).index("by_org_import_status", ["organizationId", "imported", "status"]).index("by_organization", ["organizationId"]),

  // A company's own outreach email, written once with fill-ins ({{first_name}}, {{property_address}}…): the first email
  // and its two follow-ups. One a company.
  emailTemplates: defineTable({
    organizationId: v.id("organizations"),
    subject: v.string(),
    body: v.string(),
    followUps: v.array(v.string()),
    updatedBy: v.id("users"),
    updatedAt: v.string(),
  }).index("by_organization", ["organizationId"]),

  // An owner texted by hand from a person's own phone (ownerTexts.ts). Once a number, so nobody is texted twice.
  ownerTexts: defineTable({
    organizationId: v.id("organizations"),
    contactId: v.id("outreachContacts"),
    phone: v.string(),
    userId: v.id("users"),
    at: v.string(),
    // stop: they asked for no more, and the number is on our own Do Not Call list too.
    outcome: v.union(v.literal("sent"), v.literal("stop")),
    // What it said, when it was typed in under Conversations.
    words: v.optional(v.string()),
  })
    .index("by_organization_and_phone", ["organizationId", "phone"])
    .index("by_contact", ["contactId"])
    .index("by_organization_and_at", ["organizationId", "at"]),

  // Letters mailed for a company through Thanks.io (letterMail.ts). `state` is ours; `status` is the service's own word.
  letterOrders: defineTable({
    organizationId: v.id("organizations"),
    userId: v.id("users"),
    at: v.string(),
    count: v.number(),
    cents: v.number(),
    // placing: written down, not yet answered. unsure: the answer was lost, so it may have gone.
    state: v.union(v.literal("placing"), v.literal("placed"), v.literal("unsure"), v.literal("cancelled"), v.literal("refused")),
    status: v.optional(v.string()),
    serviceId: v.optional(v.number()),
    /** Letters that couldn't be mailed or came back. */
    problems: v.optional(v.number()),
  }).index("by_organization", ["organizationId"]),

  // Who has been mailed a letter, so nobody gets two. `key` is the person at their address (one owner can be on many lists).
  letterMails: defineTable({
    organizationId: v.id("organizations"),
    contactId: v.id("outreachContacts"),
    key: v.string(),
    orderId: v.id("letterOrders"),
    at: v.string(),
    problem: v.optional(v.string()),
  })
    .index("by_contact", ["contactId"])
    .index("by_order", ["orderId"])
    .index("by_organization_and_key", ["organizationId", "key"]),

  // What has happened with an owner that nothing else keeps (conversations.ts): each reply to our emails, and the calls,
  // texts from them and notes someone typed in.
  ownerLog: defineTable({
    organizationId: v.id("organizations"),
    contactId: v.id("outreachContacts"),
    kind: v.union(v.literal("reply"), v.literal("call"), v.literal("text_in"), v.literal("note")),
    at: v.string(),
    words: v.optional(v.string()),
    outcome: v.optional(v.union(v.literal("answered"), v.literal("voicemail"), v.literal("no_answer"))),
    /** They asked to be left alone. */
    stop: v.optional(v.boolean()),
    userId: v.optional(v.id("users")),
  }).index("by_contact", ["contactId"]),

  // One row per owner the company has been in touch with, so the Conversations page never reads every owner. Always
  // worked out from the records themselves (lib/ownerThread.ts). `dueAt`: when they next need attention.
  ownerThreads: defineTable({
    organizationId: v.id("organizations"),
    contactId: v.id("outreachContacts"),
    lastAt: v.string(),
    lastKind: v.string(),
    line: v.string(),
    dueAt: v.optional(v.string()),
    dueWhy: v.optional(v.union(v.literal("reply"), v.literal("callback"))),
  })
    .index("by_contact", ["contactId"])
    .index("by_organization_and_last", ["organizationId", "lastAt"])
    .index("by_organization_and_due", ["organizationId", "dueAt"]),

  // A company's own message for those texts. {name}, {me} and {address} are filled in for each owner.
  textTemplates: defineTable({
    organizationId: v.id("organizations"),
    sender: v.string(),
    body: v.string(),
    updatedBy: v.id("users"),
    updatedAt: v.string(),
  }).index("by_organization", ["organizationId"]),

  // One email to one owner: the first (step 0) or a follow-up. A draft until
  // approved; a follow-up waits for the first to go, then is scheduled.
  outreachEmails: defineTable({
    organizationId: v.id("organizations"),
    campaignId: v.id("emailCampaigns"),
    contactId: v.id("outreachContacts"),
    step: v.number(),
    listContext: v.optional(outreachListContext),
    to: v.string(),
    subject: v.string(),
    body: v.string(),
    senderMailboxId: v.optional(v.id("mailboxes")),
    /** A made-up address from a sample run: it goes through the steps without being sent for real. */
    sample: v.optional(v.boolean()),
    /** Being written: the card shows a placeholder until the draft lands. */
    writing: v.optional(v.boolean()),
    by: v.optional(v.union(v.literal("claude"), v.literal("template"))),
    status: v.union(v.literal("draft"), v.literal("waiting"), v.literal("scheduled"), v.literal("sending"), v.literal("sent"), v.literal("failed"), v.literal("cancelled"), v.literal("paused"), v.literal("handed")),
    sendAt: v.optional(v.number()),
    sentAt: v.optional(v.string()),
    tries: v.optional(v.number()),
    error: v.optional(v.string()),
    gmailId: v.optional(v.string()),
    threadId: v.optional(v.string()),
    messageId: v.optional(v.string()),
    /** In the reply address and the unsubscribe link; shared by an owner's emails in one campaign. */
    replyToken: v.string(),
  })
    .index("by_org_to", ["organizationId", "to"])
    .index("by_campaign", ["campaignId"])
    .index("by_contact", ["contactId"])
    .index("by_org_sent", ["organizationId", "sentAt"])
    .index("by_status_and_send_at", ["status", "sendAt"])
    .index("by_organization_and_status", ["organizationId", "status"])
    .index("by_reply_token", ["replyToken"]),

  // A campaign in the sending tool (Smartlead) that this company sends owners to (sendingTool.ts): whose it is, and
  // the secret its webhook calls are signed with, sealed.
  sendCampaigns: defineTable({
    organizationId: v.id("organizations"),
    tool: v.literal("smartlead"),
    campaignId: v.number(),
    name: v.string(),
    createdBy: v.id("users"),
    createdAt: v.string(),
    webhookId: v.optional(v.number()),
    secretEnc: v.optional(v.string()),
    /** Carries emails written here in full, with this many follow-ups. Absent for one shared email with fill-ins. */
    personal: v.optional(v.number()),
    /** The mailboxes picked for it. One still warming up joins it there only when it may send (toolRamp.ts). */
    mailboxIds: v.optional(v.array(v.number())),
  })
    .index("by_campaign", ["campaignId"])
    .index("by_organization", ["organizationId"]),

  // A mailbox in the sending tool: the one company it sends for, and how much it may send a day (toolRamp.ts).
  toolMailboxes: defineTable({
    organizationId: v.id("organizations"),
    mailboxId: v.number(),
    email: v.string(),
    /** Its place in lib/toolRamp.ts RAMP, and since when. */
    step: v.number(),
    stepAt: v.string(),
    held: v.optional(v.boolean()),
    /** What the tool last agreed to, so a change that failed is tried again. */
    limit: v.optional(v.number()),
    note: v.optional(v.string()),
    createdAt: v.string(),
  })
    .index("by_mailbox", ["mailboxId"])
    .index("by_organization", ["organizationId"]),

  // One owner sent to a campaign in the sending tool, and how far they've got: what its webhook events are matched to.
  sendLeads: defineTable({
    listContext: v.optional(outreachListContext),
    organizationId: v.id("organizations"),
    contactId: v.id("outreachContacts"),
    campaignId: v.number(),
    email: v.string(),
    state: v.union(v.literal("queued"), v.literal("sent"), v.literal("replied"), v.literal("bounced"), v.literal("unsubscribed")),
    at: v.string(),
    /** How many of the campaign's emails have gone to them. */
    sent: v.optional(v.number()),
    /** Their own emails, written here (outreachEmails of this batch). */
    batchId: v.optional(v.id("emailCampaigns")),
    /** The tool never answered when they were handed over: it may have them or not. */
    unconfirmed: v.optional(v.boolean()),
    leadId: v.optional(v.number()),
    /** Taken out of the campaign there after asking to be left alone. */
    pausedAt: v.optional(v.string()),
  })
    .index("by_campaign_and_email", ["campaignId", "email"])
    .index("by_contact", ["contactId"]),

  // Addresses that asked a company not to email them again: never emailed by it again.
  emailOptOuts: defineTable({
    organizationId: v.id("organizations"),
    email: v.string(),
    at: v.string(),
    how: v.union(v.literal("unsubscribe"), v.literal("reply")),
  }).index("by_organization_and_email", ["organizationId", "email"]),

  // A running lookup's narration (the source it's asking now, the turns so
  // far), kept apart from the owner so the many small updates of a lookup
  // don't make every reader of the owners read them all again. Gone when
  // the lookup lands.
  outreachProgress: defineTable({
    organizationId: v.id("organizations"),
    contactId: v.id("outreachContacts"),
    field: outreachField,
    asking: v.optional(v.string()),
    tries: v.array(outreachTry),
  })
    .index("by_organization", ["organizationId"])
    .index("by_contact_and_field", ["contactId", "field"]),

  // An opt-in pass has no wallet holds and no place in the paid worker queue.
  // Deployment-wide reservation before each Lite request, including failed attempts.
  outreachAgeChecks: defineTable({
    organizationId:v.id("organizations"), requestedBy:v.id("users"),
    ids:v.array(v.id("outreachContacts")), cursor:v.number(), checked:v.number(),
    seniors:v.number(), leadMatches:v.number(), usaMatches:v.number(),
    state:v.union(v.literal("running"),v.literal("done"),v.literal("stopped")),
    lead:v.string(), usa:v.string(), updated:v.number(), job:v.optional(v.string()),
    trial:v.optional(v.array(v.object({ref:v.string(),id:v.id("outreachContacts"),identity:v.string()}))),
    attempts:v.optional(v.number()),
  }).index("by_org",["organizationId"]),
  outreachAgeTrials: defineTable({checkId:v.id("outreachAgeChecks")}),
  outreachOceanUsage: defineTable({ reserved: v.number() }),
  outreachLiteUsage: defineTable({
    month: v.string(), reserved: v.number(),
  }).index("by_month", ["month"]),

  // Pages the platform owner already paid Exa for, so a repeat within 30 days costs nothing.
  outreachExaPages: defineTable({
    query: v.string(), pages: v.string(),
  }).index("by_query", ["query"]),

  // One row per verifier across all organizations sharing the server account.
  outreachFreeVerifierUsage: defineTable({
    provider: v.string(), period: v.string(), used: v.number(), instant: v.number(),
    lease: v.number(), reserved: v.boolean(), nextAt: v.number(), lastBalance: v.optional(v.number()),
    lastInstant: v.optional(v.number()),
  }).index("by_provider", ["provider"]),

  // Encrypted identity facts for short-lived, local LeadOcean reassessments.
  // Never exposed through contacts, reports, exports or messaging.
  outreachOceanEvidence: defineTable({
    organizationId: v.id("organizations"), listId: v.id("outreachLists"),
    contactId: v.id("outreachContacts"), box: v.string(),
  }).index("by_list_contact", ["listId", "contactId"]),
  outreachFreeReviews: defineTable({
    organizationId:v.id("organizations"), listId:v.id("outreachLists"), contactId:v.id("outreachContacts"),
    passId:v.id("outreachFreePasses"), cycle:v.number(), stats:v.record(v.string(),v.number()),
    result:v.string(), at:v.number(),
  }).index("by_contact_list",["contactId","listId"]),
  outreachFreePasses: defineTable({
    peopleFirst: v.optional(v.boolean()),
    useOcean: v.optional(v.boolean()),
    oceanIssue: v.optional(v.string()),
    oceanRemaining: v.optional(v.array(v.array(v.id("outreachContacts")))),
    officers: v.optional(v.object({
      ocean: v.optional(v.union(v.literal("only"), v.literal("first"))),
      groups: v.array(v.array(v.id("outreachContacts"))), index: v.number(),
      resumeAt: v.optional(v.number()), reason: v.optional(v.string()), started: v.number(),
      verifyPaused: v.optional(v.boolean()), searchPaused: v.optional(v.boolean()),
    })),
    cycle:v.optional(v.number()),
    stats:v.optional(v.record(v.string(),v.number())),
    rechecks:v.optional(v.object({total:v.number(),valid:v.number(),invalid:v.number(),unsure:v.number(),skipped:v.number()})),
    managerSearches: v.optional(v.number()),
    searchOnlyFrom: v.optional(v.number()),
    // Isolated company-list runs never replace the general or individual queues.
    companyListId: v.optional(v.id("outreachLists")),
    savedChecks: v.optional(v.object({
      queue: v.array(v.object({ email: v.string(), contacts: v.array(v.id("outreachContacts")), recheck:v.optional(v.boolean()) })),
      total: v.number(), valid: v.number(), invalid: v.number(), unsure: v.number(), skipped: v.number(),
      byVerifier: v.optional(v.record(v.string(), v.number())),
      deferred: v.optional(v.number()), consecutiveErrors: v.optional(v.number()), prioritized: v.optional(v.boolean()),
      attempts: v.number(), lastRemaining: v.optional(v.number()), reason: v.optional(v.string()),
    })),
    includeAge: v.optional(v.boolean()),
    agesAdded: v.optional(v.number()),
    automatic: v.optional(v.boolean()),
    starter: v.optional(v.boolean()),
    searches: v.optional(v.number()),
    waitReason: v.optional(v.string()),
    failures: v.optional(v.number()),
    organizationId: v.id("organizations"), requestedBy: v.id("users"), title: v.string(),
    ids: v.array(v.id("outreachContacts")), total: v.number(), cursor: v.number(),
    deferred: v.array(v.id("outreachContacts")), blocked: v.array(v.string()),
    generation: v.number(), updated: v.number(), round: v.number(), wake: v.optional(v.number()),
    state: v.union(v.literal("running"), v.literal("waiting"), v.literal("stopped"), v.literal("done")),
    skipped: v.number(), errors: v.number(), emails: v.number(), people: v.number(),
    // Snapshot of the work left. These IDs never contain private phone values.
    individualScreens: v.optional(v.array(v.id("outreachContacts"))),
    screen: v.array(v.id("outreachContacts")), missing: v.array(v.id("outreachContacts")),
    missingCompanies: v.number(), noEmail: v.number(), neither: v.number(), emailOnly: v.array(v.id("outreachContacts")),
    screened: v.number(), submitted: v.number(),
  }).index("by_org", ["organizationId"]),

  // Per-organization reservations survive new passes. Drop identity snapshots
  // as soon as the return file is reconciled. Results stay in the private vault.
  outreachIndividualBatches: defineTable({
    organizationId: v.id("organizations"), requestedBy: v.id("users"), passId: v.id("outreachFreePasses"),
    provider: v.string(), period: v.string(), units: v.number(), count: v.number(),
    state: v.union(v.literal("open"), v.literal("verifying"), v.literal("paused"), v.literal("closed")),
    items: v.array(v.object({ contactId: v.id("outreachContacts"), identity: v.string(), ref: v.string() })),
    attempted: v.array(v.id("outreachContacts")), pending: v.array(v.id("outreachContacts")),
    phones: v.number(), emails: v.number(), rejected: v.number(), skipped: v.number(),
    version: v.number(), updated: v.number(),
  }).index("by_org", ["organizationId"]).index("by_pass", ["passId"]),

  outreachFreeCandidates: defineTable({
    organizationId: v.id("organizations"), contactId: v.id("outreachContacts"), identity: v.string(),
    phone: v.optional(outreachPhone), pending: v.optional(outreachEmail),
  }).index("by_contact", ["contactId"]),

  // One authorization for all pages and fields of a single confirmed lookup.
  // Store provider amounts in millionths of a dollar, including sub-cent scrubs.
  outreachBudgets: defineTable({
    fieldPlan: v.optional(v.boolean()),
    // Retired with the shared Midland limit. Older approvals still carry them.
    midlandThroughMicros: v.optional(v.number()),
    midlandMembers: v.optional(v.array(v.id("outreachContacts"))),
    // Search adapters connected when the run was approved. No keys or credentials.
    lookupSources: v.optional(v.array(v.string())),
    // Actual responses are independent of the conservative pre-call reservations.
    receipts: v.optional(v.object({
      responses: v.number(), billedHits: v.number(), credits: v.number(), saved: v.number(), review: v.number(),
    })),
    organizationId: v.id("organizations"),
    listId: v.optional(v.id("outreachLists")),
    requestedBy: v.id("users"),
    runKey: v.string(),
    // Older approvals only. A new one is limited by the wallet and the providers' prepaid credits.
    capCents: v.optional(v.number()),
    usedMicros: v.number(),
    blocked: v.number(),
    verifiedEmails: v.number(),
    callablePhones: v.number(),
    walletCents: v.number(),
    providers: v.array(v.object({
      source: v.string(), units: v.number(), usedMicros: v.number(), blocked: v.number(),
      // Reserved for requests the source then confirmed were free.
      freeMicros: v.optional(v.number()),
    })),
  })
    .index("by_org_run", ["organizationId", "runKey"])
    .index("by_org_list", ["organizationId", "listId"]),
  // Private provider replies. Only the encrypted file holds the response and inputs.
  // Metadata survives expiry for reconciliation. No file URL is exposed to clients.
  outreachReceipts: defineTable({
    organizationId: v.id("organizations"), budgetId: v.id("outreachBudgets"),
    listId: v.optional(v.id("outreachLists")), contactId: v.id("outreachContacts"),
    queueId: v.id("outreachQueue"), source: v.string(), status: v.number(),
    file: v.optional(v.id("_storage")), requestId: v.optional(v.string()),
    billed: v.union(v.literal("hit"), v.literal("miss"), v.literal("unknown")), credits: v.optional(v.number()),
    saved: v.boolean(), review: v.boolean(), reason: v.optional(v.string()),
    candidatePhones: v.number(), candidateEmails: v.number(), reviewedAt: v.optional(v.number()),
    recoveredBox: v.optional(v.string()),
  })
    .index("by_review", ["organizationId", "listId", "review"])
    .index("by_org_list_contact_source", ["organizationId", "listId", "contactId", "source"])
    .index("by_result", ["budgetId", "contactId", "source"]),
  // Scoped to the organization so two lists cannot buy the same work
  // email search. No profile, domain, address or provider reply lives here.
  outreachWorkAttempts: defineTable({
    organizationId: v.id("organizations"), fingerprint: v.string(),
  }).index("by_request", ["organizationId", "fingerprint"]),

  // Run-scoped fingerprints keep shared results from inflating the yield.
  outreachBudgetResults: defineTable({
    budgetId: v.id("outreachBudgets"),
    fingerprint: v.string(),
  }).index("by_result", ["budgetId", "fingerprint"]),

  // Lookups waiting their turn and the ones running now (outreach.ts pump):
  // only so many run at once across every company, shared out in turn, so
  // a big batch neither floods the sources nor times out waiting in line.
  // `fields` are the ones still to land; the row goes when the lookup ends.
  outreachQueue: defineTable({
    // A recent miss may reopen for specific new sources, never the whole stack.
    retrySources: v.optional(v.object({
      phone: v.optional(v.array(v.string())), email: v.optional(v.array(v.string())),
    })),
    tregRecorded: v.optional(v.boolean()),
    budgetId: v.optional(v.id("outreachBudgets")),
    organizationId: v.id("organizations"),
    contactId: v.id("outreachContacts"),
    fields: v.array(outreachField),
    // The request's stamp on the running cells, for the watchdog.
    at: v.string(),
    // Not started before this (ms): sister companies wait behind the first.
    notBefore: v.number(),
    state: v.union(v.literal("queued"), v.literal("active"), v.literal("screening")),
    bulk: v.optional(v.boolean()),
    // Only an explicit lookup can authorize new discovery. Old jobs cannot inherit it.
    listId: v.optional(v.id("outreachLists")),
    unified: v.optional(v.boolean()),
    // Staff retries are explicit but have no customer wallet payer. Keep the
    // approving user separate from the chargeable requestedBy on a field.
    staffRetryBy: v.optional(v.id("users")),
    // Restore only these failed fields if a pause wins the race with dispatch.
    retryCells: v.optional(v.object({
      phone: v.optional(outreachCell), email: v.optional(outreachCell), person: v.optional(outreachCell),
    })),
    oceanClaimed: v.optional(v.boolean()),
    discovery: v.optional(v.boolean()),
    screen: v.optional(dncCandidates),
    startedAt: v.optional(v.number()),
    // A sample run: free, so it holds none of the balance.
    free: v.optional(v.boolean()),
    // What the phone costs if found ($1 a person, $2 a company), so the held amount needs no read of the owner.
    phoneCents: v.optional(v.number()),
    // A lookup tried again on its own after a source said "slow down": how many times so far.
    attempt: v.optional(v.number()),
    // How many times it went back in line because USASkips never got to it.
    turns: v.optional(v.number()),
    // How many times it waited for the free searches' limit to clear.
    freeWaits: v.optional(v.number()),
    // Paid sources that already answered under an earlier turn. Unlike skip, the free searches still run in full.
    asked: v.optional(v.array(v.string())),
    // Sources not asked this time: they missed this owner before, and it's tried again for a newly connected one.
    skip: v.optional(v.array(v.string())),
  })
    .index("by_budget", ["budgetId"])
    .index("by_state_and_organization", ["state", "organizationId", "notBefore"])
    .index("by_contact", ["contactId"]),

  // One in-flight DNC job per company. Queue rows keep the phone holds while the vendor works.
  outreachDncBatches: defineTable({
    organizationId: v.id("organizations"),
    phase: v.union(v.literal("gathering"), v.literal("submitting"), v.literal("polling"), v.literal("settling")),
    queueIds: v.array(v.id("outreachQueue")),
    numbers: v.array(v.string()),
    results: v.array(dncResult),
    jobId: v.optional(v.number()),
    error: v.optional(v.string()),
  }).index("by_organization", ["organizationId"]),
  // Short-lived, company-scoped answers. Only a new vendor result starts a fresh lifetime.
  outreachDncResults: defineTable({
    organizationId: v.id("organizations"),
    results: v.array(dncResult),
  }).index("by_organization", ["organizationId"]),
  // After a failed scrub a manual retry can reuse the paid trace without publishing its numbers.
  outreachDncRetries: defineTable({
    contactId: v.id("outreachContacts"),
    screen: dncCandidates,
  }).index("by_contact", ["contactId"]),

  // When a rate-limited source may next be called, shared by every lookup running at once (the Texas Comptroller turns
  // away a crowd of searches at once): each call takes the next free moment.
  // A credit hold limits the next approved lookup until probeAt.
  // A successful response clears this hold without restarting prior work.
  sourceCredit: defineTable({
    source: v.string(),
    since: v.string(),
    note: v.string(),
    probeAt: v.number(),
  }).index("by_source", ["source"]),

  // People waiting on a USASkips list (usaLists.ts). Names, addresses and
  // answers are sealed, and a row is deleted once its answer is used or saved.
  usaskipsRows: defineTable({
    queueId: v.id("outreachQueue"), contactId: v.id("outreachContacts"), budgetId: v.id("outreachBudgets"),
    box: v.string(), state: v.union(v.literal("waiting"), v.literal("sent"), v.literal("answered")),
    listId: v.optional(v.id("usaskipsLists")), left: v.boolean(),
    status: v.optional(v.number()), answer: v.optional(v.string()), answeredAt: v.optional(v.number()),
  }).index("by_state", ["state"]).index("by_list", ["listId"]).index("by_contact", ["contactId"]),
  usaskipsLists: defineTable({
    key: v.string(), remote: v.optional(v.string()), busyUntil: v.number(), tries: v.number(),
  }),

  sourcePace: defineTable({
    source: v.string(),
    nextAt: v.number(),
    // Why a free Treg tool is paused: one of its published limit names, never its reply.
    reason: v.optional(v.string()),
  }).index("by_source", ["source"]),

  // Counts only, never queries, contact data or provider responses.
  outreachTregStats: defineTable({
    organizationId: v.id("organizations"), ...tregCounts,
  }).index("by_organization_route", ["organizationId", "route", "provider"]),

  // How each data source has done for a company, per field: the hit rate
  // on the Data sources panel and behind the "about $136" estimate is the
  // company's own, not the vendor's brochure.
  dataSourceStats: defineTable({
    organizationId: v.id("organizations"),
    source: v.string(),
    field: outreachField,
    attempts: v.number(),
    hits: v.number(),
    chargedCents: v.number(),
    lastAt: v.string(),
    /** The source's last answer that needs a hand (a refused key, no credits), until it answers properly again. */
    problem: v.optional(v.string()),
    problemAt: v.optional(v.string()),
  }).index("by_organization", ["organizationId", "source", "field"]),

  // How each permit feed's last sync went.
  permitSources: defineTable({
    source: v.string(),
    syncedAt: v.string(),
    lastAppliedAt: v.optional(v.string()),
    fetched: v.number(),
    added: v.number(),
    updated: v.number(),
    error: v.optional(v.string()),
    // Which PERMIT_FIELDS the stored permits were read with (lib/permits.ts).
    fieldsVersion: v.optional(v.number()),
    // For the owners build: how many owners each facet holds, so a list can say its total exactly.
    facetCounts: v.optional(v.record(v.string(), v.number())),
    // How the last run reading builders from the city's permit portal went.
    details: v.optional(
      v.object({
        at: v.string(),
        looked: v.number(),
        filled: v.number(),
        failed: v.number(),
        error: v.optional(v.string()),
      }),
    ),
  }).index("by_source", ["source"]),

  // Legacy: the round length from when leads sat in timed bidding rounds.
  // Kept so an existing row still deploys; nothing reads it.
  marketSettings: defineTable({
    roundMinutes: v.number(),
    updatedAt: v.string(),
  }),

  // Every change to a company's balance, never edited. walletBalanceCents
  // on the organization is the running total, updated in the same mutation.
  walletTransactions: defineTable({
    organizationId: v.id("organizations"),
    type: walletTransactionType,
    amountCents: v.number(),
    balanceAfterCents: v.number(),
    marketplaceLeadId: v.optional(v.id("marketplaceLeads")),
    contactId: v.optional(v.id("outreachContacts")),
    method: v.optional(v.string()),
    note: v.optional(v.string()),
    /** Demo funds; reversed when demo data is removed. */
    isSample: v.optional(v.boolean()),
    createdBy: v.id("users"),
    createdAt: v.string(),
  }).index("by_organization", ["organizationId"]),

  // What a lead costs, by trade (jobType "default" covers the rest).
  // What a trade's leads cost: `priceCents` is the start price; the rest
  // of the drop schedule is optional (see lib/auction.ts for defaults).
  leadPrices: defineTable({
    jobType: v.string(),
    priceCents: v.number(),
    floorCents: v.optional(v.number()),
    dropCents: v.optional(v.number()),
    dropEveryMinutes: v.optional(v.number()),
    updatedAt: v.string(),
  }).index("by_job_type", ["jobType"]),

  // A link a company pays through to load its lead balance. The payment
  // itself happens on Stripe Checkout; Stripe's webhook loads the balance.
  // No card details are ever stored.
  fundingRequests: defineTable({
    organizationId: v.id("organizations"),
    token: v.string(),
    status: v.union(
      v.literal("open"),
      v.literal("submitted"),
      v.literal("confirmed"),
      v.literal("cancelled"),
    ),
    amountCents: v.optional(v.number()),
    bonusCents: v.optional(v.number()),
    method: v.optional(v.string()),
    payerName: v.optional(v.string()),
    payerEmail: v.optional(v.string()),
    // The Stripe Checkout session the payer was sent to, and what it paid with.
    stripeSessionId: v.optional(v.string()),
    stripePaymentIntentId: v.optional(v.string()),
    paidAt: v.optional(v.string()),
    createdBy: v.id("users"),
    createdAt: v.string(),
    submittedAt: v.optional(v.string()),
    confirmedAt: v.optional(v.string()),
    // A bank (ACH) payment Stripe has started: it clears in a few business days, then lands like a card payment.
    bankProcessingAt: v.optional(v.string()),
  })
    .index("by_token", ["token"])
    .index("by_organization", ["organizationId"])
    .index("by_status", ["status"])
    .index("by_stripe_session", ["stripeSessionId"]),

  // One row per payment that landed on a balance, keyed by the Stripe
  // session (or a play-money marker). The webhook credits a session once,
  // for the amount Stripe says was paid, however many sessions a link saw.
  fundingPayments: defineTable({
    requestId: v.id("fundingRequests"),
    organizationId: v.id("organizations"),
    sessionId: v.string(),
    paymentIntentId: v.optional(v.string()),
    amountCents: v.number(),
    bonusCents: v.number(),
    method: v.string(),
    createdAt: v.string(),
  })
    .index("by_session", ["sessionId"])
    .index("by_request", ["requestId"]),

  // A company set up for someone who hasn't signed up yet; they join it on signup.
  companyInvites: defineTable({
    organizationId: v.id("organizations"),
    email: v.string(),
    createdAt: v.string(),
    acceptedAt: v.optional(v.string()),
  }).index("by_email", ["email"]),

  // A one-tap sign-in link sent to an approved lead buyer (signInLinks.ts). Only the hash is kept; works once.
  signInLinks: defineTable({
    tokenHash: v.string(),
    email: v.string(),
    expiresAt: v.string(),
    createdAt: v.string(),
    usedAt: v.optional(v.string()),
    // Asked for from the "expired" page, which is limited per day.
    resent: v.optional(v.boolean()),
  })
    .index("by_token", ["tokenHash"])
    .index("by_email", ["email", "createdAt"]),

  // A 6-digit sign-in code emailed to an address (signInCodes.ts). Only the hash is kept; works once, for 15 minutes.
  signInCodes: defineTable({
    email: v.string(),
    hash: v.string(),
    createdAt: v.number(),
    expiresAt: v.number(),
    tries: v.number(),
    usedAt: v.optional(v.number()),
  }).index("by_email", ["email", "createdAt"]),

  // A lead on its way in: from a Facebook form, a call or a staff entry.
  // Nothing is listed (and sold) until staff confirm it with the homeowner.
  intakeLeads: defineTable({
    source: intakeSource,
    status: intakeStatus,
    disposition: v.optional(intakeDisposition),
    name: v.optional(v.string()),
    phone: v.optional(v.string()),
    // Ten digits, for finding the same homeowner twice.
    phoneNormalized: v.optional(v.string()),
    email: v.optional(v.string()),
    address: v.optional(v.string()),
    city: v.optional(v.string()),
    zip: v.optional(v.string()),
    // The county the homeowner gave, normalized; and the one the ad targeted.
    county: v.optional(v.string()),
    countyFromCampaign: v.optional(v.string()),
    jobType: v.optional(v.string()),
    scope: v.optional(v.string()),
    timeline: v.optional(v.string()),
    isOwner: v.optional(v.boolean()),
    notes: v.optional(v.string()),
    language: languageField,
    // Meta's leadgen id (or any outside id) so the same lead isn't taken twice.
    externalId: v.optional(v.string()),
    campaignName: v.optional(v.string()),
    adsetName: v.optional(v.string()),
    adName: v.optional(v.string()),
    formId: v.optional(v.string()),
    // What the homeowner agreed to on the form, kept as proof.
    consent: v.optional(
      v.object({ text: v.optional(v.string()), value: v.optional(v.string()), at: v.optional(v.string()) }),
    ),
    raw: v.optional(v.any()),
    duplicateOf: v.optional(v.id("intakeLeads")),
    // `by` is the person who called or wrote; a line the lead assistant added has none.
    attempts: v.array(
      v.object({ at: v.string(), by: v.optional(v.id("users")), outcome: v.string(), note: v.optional(v.string()) }),
    ),
    confirmedLeadId: v.optional(v.id("marketplaceLeads")),
    // Kept for our own company rather than sold: the lead it became in that company's Leads (lib/keep.ts). Its
    // visit, estimate and sale are read from there, for the ad it came from (Ops → Ads → Live).
    keptLeadId: v.optional(v.id("leads")),
    // Demo rows from "Add demo leads"; "Remove demo data" clears them.
    isSample: v.optional(v.boolean()),
    createdBy: v.optional(v.id("users")),
    createdAt: v.string(),
    updatedAt: v.string(),
  })
    .index("by_status", ["status"])
    .index("by_phone", ["phoneNormalized"])
    .index("by_external_id", ["externalId"])
    .index("by_confirmed_lead", ["confirmedLeadId"]),

  // Every hit on the intake webhook, accepted or not, so "the form fired and
  // nothing showed up" has an answer. Kept to the last few hundred rows.
  intakeLog: defineTable({
    receivedAt: v.string(),
    source: v.optional(v.string()),
    outcome: v.union(v.literal("accepted"), v.literal("repeat"), v.literal("rejected")),
    reason: v.optional(v.string()),
    externalId: v.optional(v.string()),
    intakeLeadId: v.optional(v.id("intakeLeads")),
    /** What was parsed (name, phone, county, trade) or, when it couldn't be, the start of the body. */
    summary: v.optional(v.string()),
  }).index("by_received", ["receivedAt"]),

  // Where the paying demand is: one row per county and trade, rebuilt every
  // few minutes from standing bids, balances and recent leads. VAs read it
  // to decide where to run ads.
  // No longer written: the demand board reads live. Drop once the rows are gone.
  demandSnapshots: defineTable({
    county: v.string(),
    jobType: v.string(),
    bidders: v.number(),
    fundedBidders: v.number(),
    topFundedCents: v.optional(v.number()),
    secondFundedCents: v.optional(v.number()),
    // How many leads the funded bidders' balances can absorb at their bids.
    depthLeads: v.number(),
    listed7: v.number(),
    listed30: v.number(),
    soldAtAward30: v.number(),
    inMarketplace: v.number(),
    inVault: v.number(),
    updatedAt: v.string(),
  }).index("by_slot", ["county", "jobType"]),

  // Planning numbers for the demand board: what a lead in a trade costs us
  // to generate (ads), set by the owner from the first campaigns' results.
  demandSettings: defineTable({
    jobType: v.string(),
    planCplCents: v.number(),
    updatedAt: v.string(),
  }).index("by_job_type", ["jobType"]),

  // Every alert sent (or not) when a lead was awarded: the record staff
  // read when a contractor says they never heard about it.
  deliveries: defineTable({
    orgLeadId: v.id("leads"),
    marketplaceLeadId: v.id("marketplaceLeads"),
    organizationId: v.id("organizations"),
    channel: v.union(v.literal("email"), v.literal("sms"), v.literal("homeowner_sms")),
    to: v.string(),
    status: v.union(v.literal("sent"), v.literal("failed"), v.literal("skipped")),
    error: v.optional(v.string()),
    providerId: v.optional(v.string()),
    createdAt: v.string(),
  }).index("by_lead", ["marketplaceLeadId"]),

  // People invited to run the Lead Market. Signing up with this email makes
  // them staff instead of giving them a company.
  staffInvites: defineTable({
    email: v.string(),
    // What they become on sign-up; staff when not set.
    role: v.optional(v.union(v.literal("staff"), v.literal("caller"))),
    invitedBy: v.id("users"),
    createdAt: v.string(),
    acceptedAt: v.optional(v.string()),
  }).index("by_email", ["email"]),

  // Which users belong to which organizations (one user can be in several).
  memberships: defineTable({
    organizationId: v.id("organizations"),
    userId: v.id("users"),
    role: memberRole,
    createdAt: v.string(),
  })
    .index("by_user", ["userId"])
    .index("by_organization", ["organizationId"])
    .index("by_organization_and_user", ["organizationId", "userId"]),

  clients: defineTable({
    ...clientFields,
    organizationId: v.id("organizations"),
    userId: v.id("users"),
    // The client's portal link (convex/portal.ts): the key to everything for
    // their jobs, no login. Removed to turn the link off.
    portalToken: v.optional(v.string()),
    // The client's referral link (/r/:code), made the first time they share it.
    referralCode: v.optional(v.string()),
    ...timestamps,
  })
    .index("by_organization", ["organizationId"])
    .index("by_portal_token", ["portalToken"])
    .index("by_referral_code", ["referralCode"]),

  projects: defineTable({
    ...projectFields,
    organizationId: v.id("organizations"),
    userId: v.id("users"),
    ...timestamps,
  })
    .index("by_organization", ["organizationId"])
    .index("by_client", ["clientId"]),

  // A kind of job the company does, saved from a real project: the estimate
  // lines, the tasks (as days from the start) and how long it takes. Starting
  // a project from one fills all of that in (convex/projectTemplates.ts).
  projectTemplates: defineTable({
    organizationId: v.id("organizations"),
    userId: v.id("users"),
    name: v.string(),
    description: v.optional(v.string()),
    category: v.optional(v.string()),
    // Typical length in days, start to end.
    days: v.optional(v.number()),
    items: v.array(documentItem),
    tasks: v.array(
      v.object({
        title: v.string(),
        notes: v.optional(v.string()),
        // Days after the project's start the task begins, and how many it runs.
        startOffset: v.optional(v.number()),
        days: v.optional(v.number()),
      }),
    ),
    usageCount: v.number(),
    ...timestamps,
  }).index("by_organization", ["organizationId"]),

  // What the client picked for an allowance line: a link to the product (a Home
  // Depot or Lowe's page, anything), its name and price as they saw it. The
  // company approves it at a price, which becomes the line's price.
  selections: defineTable({
    organizationId: v.id("organizations"),
    estimateId: v.id("estimates"),
    // The allowance line's _id in the estimate's items.
    itemId: v.string(),
    // What was picked; absent while the client is only asked.
    url: v.optional(v.string()),
    name: v.optional(v.string()),
    // Per unit of the line (each, per sq ft), as the client typed it.
    unitPrice: v.optional(v.number()),
    note: v.optional(v.string()),
    // asked: the company asked the client to pick (it shows in their portal);
    // picked: the client sent their pick; approved: the line has its price.
    status: v.union(v.literal("asked"), v.literal("picked"), v.literal("approved")),
    askedAt: v.optional(v.string()),
    // Asked, but waiting for the next "Send to client": the portal doesn't show it until then.
    queuedAt: v.optional(v.string()),
    // The company entered the pick itself (from the showroom, a text, a call).
    enteredBy: v.optional(v.id("users")),
    approvedUnitPrice: v.optional(v.number()),
    approvedAt: v.optional(v.string()),
    approvedBy: v.optional(v.id("users")),
    pickedAt: v.optional(v.string()),
    updatedAt: v.string(),
  }).index("by_estimate", ["estimateId"]),

  // A change order or the affidavit of completion, sent to the client for
  // their signature after the estimate was signed (convex/signoffs.ts).
  signoffs: defineTable({
    organizationId: v.id("organizations"),
    estimateId: v.id("estimates"),
    kind: v.union(v.literal("change_order"), v.literal("affidavit")),
    number: v.string(),
    // The secret in its link (/share/signoff/:token).
    token: v.string(),
    status: v.union(v.literal("sent"), v.literal("signed"), v.literal("cancelled")),
    // Change order: what changed since the contract was signed, and the new scope as sent.
    changes: v.optional(v.array(v.object({ description: v.string(), before: v.optional(v.number()), after: v.optional(v.number()) }))),
    items: v.optional(v.array(documentItem)),
    previousTotal: v.optional(v.number()),
    subtotal: v.optional(v.number()),
    taxAmount: v.optional(v.number()),
    newTotal: v.optional(v.number()),
    // Affidavit: when the work was finished.
    completionDate: v.optional(v.string()),
    // The document signed: the company's PDF (with its fingerprint) or Webb Leads'.
    document: signedDocument,
    signerName: v.optional(v.string()),
    signature: v.optional(v.string()),
    signedAt: v.optional(v.string()),
    acknowledgedAt: v.optional(v.string()),
    createdBy: v.id("users"),
    createdAt: v.string(),
    updatedAt: v.string(),
  })
    .index("by_token", ["token"])
    .index("by_estimate", ["estimateId"]),

  // Job photos: before and after, progress, what the client showed. On an
  // estimate or a project (a project also shows its estimates' photos).
  jobPhotos: defineTable({
    organizationId: v.id("organizations"),
    estimateId: v.optional(v.id("estimates")),
    projectId: v.optional(v.id("projects")),
    storageId: v.id("_storage"),
    fileName: v.string(),
    contentType: v.string(),
    size: v.number(),
    caption: v.optional(v.string()),
    // On an estimate: goes on its contract with the agreement the client signs.
    inContract: v.optional(v.boolean()),
    uploadedBy: v.id("users"),
    createdAt: v.string(),
  })
    .index("by_estimate", ["estimateId"])
    .index("by_project", ["projectId"]),

  // The people a company sends to its jobs: its own crew and the subs it
  // uses. They don't sign in; they're who a task is assigned to (convex/crew.ts).
  crew: defineTable({
    organizationId: v.id("organizations"),
    name: v.string(),
    phone: v.optional(v.string()),
    email: v.optional(v.string()),
    // What they do: "Framer", "Electrician (sub)".
    trade: v.optional(v.string()),
    language: languageField,
    // Taken off the list; kept so past tasks still show who did them.
    archivedAt: v.optional(v.string()),
    createdAt: v.string(),
    updatedAt: v.string(),
  }).index("by_organization", ["organizationId"]),

  // The work on a project, with its days and who's on it (convex/tasks.ts).
  projectTasks: defineTable({
    organizationId: v.id("organizations"),
    projectId: v.id("projects"),
    title: v.string(),
    notes: v.optional(v.string()),
    // Days, YYYY-MM-DD; a one-day task has only a start.
    startDate: v.optional(v.string()),
    endDate: v.optional(v.string()),
    crewIds: v.array(v.id("crew")),
    doneAt: v.optional(v.string()),
    order: v.number(),
    // Sent by the client from their portal ("Request warranty service"): kept
    // off the job's timeline there and listed under its warranty instead.
    warrantyRequest: v.optional(v.object({ note: v.string(), requestedAt: v.string() })),
    createdBy: v.id("users"),
    createdAt: v.string(),
    updatedAt: v.string(),
  })
    .index("by_project", ["projectId"])
    .index("by_organization_and_start", ["organizationId", "startDate"]),

  // The office line's asks: what the agent would do that goes out or spends,
  // waiting on the owner's YES. YES runs exactly the stored tool and args.
  agentAsks: defineTable({
    organizationId: v.id("organizations"),
    userId: v.id("users"),
    number: v.number(),
    tool: v.string(),
    args: v.any(),
    summary: v.string(),
    status: v.union(v.literal("pending"), v.literal("done"), v.literal("declined"), v.literal("expired"), v.literal("failed")),
    result: v.optional(v.string()),
    createdAt: v.string(),
    expiresAt: v.string(),
    answeredAt: v.optional(v.string()),
  }).index("by_org_status", ["organizationId", "status"]),

  // Everything the office line heard, said and did: its memory of the
  // conversation and the "did / asked" list in Settings.
  agentLog: defineTable({
    organizationId: v.id("organizations"),
    userId: v.optional(v.id("users")),
    direction: v.union(v.literal("in"), v.literal("out"), v.literal("internal")),
    kind: v.union(v.literal("message"), v.literal("action"), v.literal("ask"), v.literal("brief"), v.literal("error")),
    text: v.string(),
    tool: v.optional(v.string()),
    askId: v.optional(v.id("agentAsks")),
    at: v.string(),
  }).index("by_org_at", ["organizationId", "at"]),

  // Purchase orders on a project (convex/purchaseOrders.ts): what's bought
  // from a supplier or a sub, at the company's cost. Pre-built from the
  // project's package or estimate (lib/purchaseOrders.ts); sent to the
  // vendor as a link (shareToken); received, it becomes an expense.
  purchaseOrders: defineTable({
    organizationId: v.id("organizations"),
    projectId: v.id("projects"),
    number: v.string(),
    // Who it's for, e.g. "Cabinet supplier" or "Electrician".
    title: v.string(),
    vendor: v.optional(v.object({ name: v.string(), phone: v.optional(v.string()), email: v.optional(v.string()) })),
    lines: v.array(
      v.object({
        _id: v.string(),
        description: v.string(),
        quantity: v.number(),
        unit: v.optional(v.string()),
        unitCost: v.number(),
        kind: v.union(v.literal("material"), v.literal("labor")),
      }),
    ),
    status: v.union(v.literal("draft"), v.literal("ordered"), v.literal("received"), v.literal("cancelled")),
    neededBy: v.optional(v.string()),
    deliverTo: v.optional(v.string()),
    notes: v.optional(v.string()),
    shareToken: v.optional(v.string()),
    orderedAt: v.optional(v.string()),
    receivedAt: v.optional(v.string()),
    receivedAmount: v.optional(v.number()),
    expenseId: v.optional(v.id("expenses")),
    order: v.number(),
    createdBy: v.id("users"),
    createdAt: v.string(),
    updatedAt: v.string(),
  })
    .index("by_project", ["projectId"])
    .index("by_share_token", ["shareToken"]),

  // Contract PDFs a company uploaded: its library (no estimateId) or one
  // job's own. Signed files are kept for good; see convex/contractDocs.ts.
  contractDocs: defineTable({
    organizationId: v.id("organizations"),
    kind: contractDocKind,
    name: v.string(),
    fileName: v.string(),
    storageId: v.id("_storage"),
    size: v.number(),
    sha256: v.string(),
    estimateId: v.optional(v.id("estimates")),
    // The company's default for its kind; for attachments, sent with every estimate.
    active: v.boolean(),
    archivedAt: v.optional(v.string()),
    signedAt: v.optional(v.string()),
    uploadedBy: v.id("users"),
    uploadedAt: v.string(),
  })
    .index("by_organization_and_kind", ["organizationId", "kind"])
    .index("by_estimate", ["estimateId"]),

  estimates: defineTable({
    ...estimateFields,
    organizationId: v.id("organizations"),
    userId: v.id("users"),
    ...timestamps,
  })
    .index("by_organization_and_issue_date", ["organizationId", "issueDate"])
    .index("by_client", ["clientId"])
    .index("by_project", ["projectId"])
    .index("by_share_token", ["shareToken"])
    .index("by_status", ["status"]),

  // Invoicing was removed from the app (no payments are taken here). The table
  // stays defined so any rows saved earlier don't block a deploy; nothing reads
  // or writes it any more.
  invoices: defineTable({
    ...invoiceFields,
    organizationId: v.id("organizations"),
    userId: v.id("users"),
    ...timestamps,
  })
    .index("by_organization_and_issue_date", ["organizationId", "issueDate"])
    .index("by_client", ["clientId"])
    .index("by_estimate", ["estimateId"]),

  // Price book. organization_id is absent for shared industry items.
  lineItems: defineTable({
    ...lineItemFields,
    organization_id: v.optional(v.id("organizations")),
    // Who created it; absent for seeded shared catalog items.
    user_id: v.optional(v.id("users")),
    // "starter" for rows loaded by seed:catalog (replaceable by a real export).
    catalog_source: v.optional(v.string()),
    ...snakeTimestamps,
  })
    .index("by_organization", ["organization_id"])
    .index("by_cost_code", ["cost_code_id"]),

  // Cost codes. organization_id is absent for shared industry codes.
  costCodes: defineTable({
    ...costCodeFields,
    organization_id: v.optional(v.id("organizations")),
    catalog_source: v.optional(v.string()),
    ...snakeTimestamps,
  })
    .index("by_organization", ["organization_id"])
    .index("by_industry", ["industry_id"]),

  // People who asked for a quote, from first call to won or lost.
  leads: defineTable({
    ...leadFields,
    clientId: v.optional(v.id("clients")),
    estimateId: v.optional(v.id("estimates")),
    // Sent by a past client's referral link; when they were given their reward.
    referredByClientId: v.optional(v.id("clients")),
    referralRewardPaidAt: v.optional(v.string()),
    // Example data added from the empty Leads page; removable in one click.
    isSample: v.optional(v.boolean()),
    // When the city was last worked out automatically, so it isn't looked up again.
    cityCheckedAt: v.optional(v.string()),
    // When the company last called, texted or noted the lead, and how many
    // calls and texts so far (server-set by leads.logContact).
    lastContactAt: v.optional(v.string()),
    // The newest public record about an Outreach lead's property since it was
    // sent (a code violation, a stalled permit), from the nightly records pass.
    newSignal: v.optional(v.object({ kind: v.string(), detail: v.string(), date: v.string(), at: v.string() })),
    contacts: v.optional(v.number()),
    texts: v.optional(v.number()),
    // County, as the Lead Market knew it when it sold the lead (server-set).
    // Leads without one get it from their town when listed.
    county: v.optional(v.string()),
    // Carried over from the Lead Market: when Webb Leads confirmed the lead
    // with the homeowner, and what they said.
    verified: v.optional(
      v.object({ at: v.string(), note: v.optional(v.string()) }),
    ),
    // Bought from the Lead Market (server-set, not in leadFields).
    marketplaceLeadId: v.optional(v.id("marketplaceLeads")),
    // Kept from Intake for our own company, with no sale (lib/keep.ts): the Intake lead it came from.
    intakeLeadId: v.optional(v.id("intakeLeads")),
    pricePaidCents: v.optional(v.number()),
    assignedAt: v.optional(v.string()),
    // When someone at the company tapped "Got it" on the alert.
    acknowledgedAt: v.optional(v.string()),
    // How it reached this company: a standing bid won it, a buy order
    // filled, they bought it in the Marketplace, or an admin sent it.
    wonVia: v.optional(
      v.union(
        v.literal("bid"),
        v.literal("order"),
        v.literal("buy"),
        v.literal("sent"),
        v.literal("claim"),
      ),
    ),
    creditRequest: v.optional(
      v.object({
        reason: v.string(),
        note: v.optional(v.string()),
        requestedAt: v.string(),
        status: v.union(
          v.literal("pending"),
          v.literal("approved"),
          v.literal("denied"),
        ),
        reviewedAt: v.optional(v.string()),
      }),
    ),
    organizationId: v.id("organizations"),
    userId: v.id("users"),
    ...timestamps,
  })
    .index("by_organization", ["organizationId"])
    .index("by_referrer", ["referredByClientId"]),

  expenses: defineTable({
    ...expenseFields,
    organizationId: v.id("organizations"),
    userId: v.id("users"),
    ...timestamps,
  })
    .index("by_organization", ["organizationId"])
    .index("by_project", ["projectId"]),

  // Trades. Cost codes refer to them by slug (costCodes.industry_id).
  industries: defineTable({
    slug: v.string(),
    name: v.string(),
    description: v.optional(v.string()),
    icon: v.optional(v.string()),
    color: v.optional(v.string()),
    display_order: v.number(),
    is_active: v.boolean(),
    catalog_source: v.optional(v.string()),
    ...snakeTimestamps,
  }).index("by_slug", ["slug"]),

  // Old home of a company's Price Book trade picks; folded into
  // organizations.leadTrades by industries.mergeChosenTrades and no longer
  // read. Kept so rows still validate until the merge has run.
  organizationIndustries: defineTable({
    organizationId: v.id("organizations"),
    industrySlug: v.string(),
    createdAt: v.string(),
  }).index("by_organization", ["organizationId"]),

  // Pricing modes. Presets have is_preset true and no organization_id.
  pricingModes: defineTable({
    ...pricingModeFields,
    is_preset: v.boolean(),
    usage_count: v.number(),
    successful_estimates: v.number(),
    total_estimates: v.number(),
    organization_id: v.optional(v.id("organizations")),
    ...snakeTimestamps,
  })
    .index("by_preset", ["is_preset"])
    .index("by_organization", ["organization_id"]),

  activityLogs: defineTable({
    organizationId: v.id("organizations"),
    userId: v.id("users"),
    action: v.string(),
    resourceType: v.string(),
    resourceId: v.optional(v.string()),
    details: v.optional(v.any()),
    metadata: v.optional(v.any()),
    createdAt: v.string(),
  })
    .index("by_organization", ["organizationId"])
    .index("by_organization_and_resource_type", [
      "organizationId",
      "resourceType",
    ]),

  // Companies that applied, from the landing page or (signed in) an owner adding another. The owner approves one
  // into a company (with an invite for the applicant) or declines it.
  companyApplications: defineTable({
    companyName: v.string(),
    contactName: v.string(),
    email: v.string(),
    phone: v.string(),
    trades: v.array(v.string()),
    county: v.string(),
    jobsPerMonth: v.optional(v.string()),
    notes: v.optional(v.string()),
    status: v.union(v.literal("new"), v.literal("approved"), v.literal("declined")),
    createdAt: v.string(),
    decidedAt: v.optional(v.string()),
    decidedBy: v.optional(v.id("users")),
    organizationId: v.optional(v.id("organizations")),
    // Sent from inside the app by someone who already has a company ("Add another company").
    appliedBy: v.optional(v.id("users")),
    // Reminders sent to an approved company stuck at a step (funnel.ts): at most two per step.
    reminders: v.optional(v.array(v.object({ stage: v.string(), at: v.string(), channels: v.array(v.string()) }))),
  })
    .index("by_status", ["status"])
    .index("by_email", ["email"])
    .index("by_phone", ["phone"]),

  // Stripe and Twilio keys pasted in Ops → Companies (funnel.ts), sealed (lib/secretBox.ts). One row. The deployment's
  // environment variables, when set, win over these.
  platformKeys: defineTable({
    stripeKeyEnc: v.optional(v.string()),
    stripeKeyHint: v.optional(v.string()),
    stripeLive: v.optional(v.boolean()),
    stripeWebhookEnc: v.optional(v.string()),
    stripeWebhookId: v.optional(v.string()),
    twilioSid: v.optional(v.string()),
    twilioTokenEnc: v.optional(v.string()),
    twilioTokenHint: v.optional(v.string()),
    twilioFrom: v.optional(v.string()),
    updatedAt: v.string(),
  }),

  // Separate from full assistant sign-in. A research agent can submit
  // businesses for one trade. The raw bearer key never enters the database.
  researchAgents: defineTable({
    organizationId: v.id("organizations"),
    owner: v.id("users"),
    label: v.string(),
    trade: v.string(),
    digest: v.string(),
    expiresAt: v.number(),
    revokedAt: v.optional(v.number()),
    day: v.string(),
    submitted: v.number(),
    last: v.optional(v.object({ at: v.number(), added: v.number(), filled: v.number(), skipped: v.number() })),
  })
    .index("by_digest", ["digest"])
    .index("by_active", ["organizationId", "revokedAt", "expiresAt"]),

  // No contact data. A retry returns the original counts, even if a staff
  // member has subsequently changed or removed a submitted company.
  researchImportReceipts: defineTable({
    agentId: v.id("researchAgents"),
    batchHash: v.string(),
    bodyHash: v.string(),
    added: v.number(),
    filled: v.number(),
    skippedRows: v.array(v.number()),
  }).index("by_batch", ["agentId", "batchHash"]),

  // Assistants (Claude, ChatGPT) that may sign in to the connector. A client
  // either registered itself (dcr) or is known by the URL of its metadata
  // document (cimd), which is fetched and kept here.
  oauthClients: defineTable({
    clientId: v.string(),
    kind: v.union(v.literal("dcr"), v.literal("cimd")),
    name: v.optional(v.string()),
    redirectUris: v.array(v.string()),
    createdAt: v.string(),
    updatedAt: v.string(),
  }).index("by_clientId", ["clientId"]),

  // One-use codes handed back after the person approves, swapped for tokens within 10 minutes.
  oauthCodes: defineTable({
    codeHash: v.string(),
    clientId: v.string(),
    userId: v.id("users"),
    organizationId: v.id("organizations"),
    redirectUri: v.string(),
    codeChallenge: v.string(),
    scopes: v.array(v.string()),
    resource: v.optional(v.string()),
    dailyCapCents: v.number(),
    expiresAt: v.number(),
    usedAt: v.optional(v.number()),
  }).index("by_codeHash", ["codeHash"]),

  // A connected assistant: who it acts for, in which company, what it may do,
  // and its current tokens (hashes only). Disconnecting stamps revokedAt.
  aiConnections: defineTable({
    userId: v.id("users"),
    organizationId: v.id("organizations"),
    clientId: v.string(),
    app: v.union(v.literal("claude"), v.literal("chatgpt"), v.literal("other")),
    clientName: v.optional(v.string()),
    scopes: v.array(v.string()),
    dailyCapCents: v.number(),
    spendDay: v.optional(v.string()),
    spentTodayCents: v.optional(v.number()),
    accessHash: v.string(),
    accessExpiresAt: v.number(),
    refreshHash: v.string(),
    refreshExpiresAt: v.number(),
    createdAt: v.string(),
    lastUsedAt: v.optional(v.number()),
    // Where "what's new" last left off.
    lastCheckedAt: v.optional(v.number()),
    revokedAt: v.optional(v.number()),
  })
    .index("by_access", ["accessHash"])
    .index("by_refresh", ["refreshHash"])
    .index("by_user", ["userId"])
    .index("by_organization", ["organizationId"]),

  // Ads on autopilot (ads.ts, lib/ads.ts): the photos and clips the ads are
  // cut from, the hooks they open with, each Monday's batch of creatives,
  // what Meta reports on them, and the account they go to. Staff-only.
  adAssets: defineTable({
    // The trade it belongs to (lib/ads.ts AD_TRADES). Absent on everything from when painting was the only one.
    trade: v.optional(v.string()),
    storageId: v.id("_storage"),
    kind: v.union(v.literal("photo"), v.literal("video")),
    fileName: v.string(),
    contentType: v.string(),
    size: v.number(),
    durationSec: v.optional(v.number()),
    // Scope (interior, exterior, cabinets, crew, process), before/after, trade slug.
    tags: v.array(v.string()),
    // Links a before and an after of the same spot (ads.ts Pairs): Claude's match, or a person's (pairSetBy).
    pairKey: v.optional(v.string()),
    pairSetBy: v.optional(v.literal("person")),
    // Photos a person said aren't its pair ("Not a pair"): Claude never pairs them with it.
    notPairs: v.optional(v.array(v.id("adAssets"))),
    // When Claude last looked for its match; cleared when its tags or job change, so it is looked at again.
    pairLookedAt: v.optional(v.string()),
    // Where it was shot and whose permission we have.
    note: v.optional(v.string()),
    // A JPEG still made in the browser at upload: what Claude looks at, the
    // render source for HEIC photos, and the poster for video ads.
    posterStorageId: v.optional(v.id("_storage")),
    // A small JPEG (about 480 pixels) the library grid shows, so the page loads fast; the still is for the big view.
    // A clip looked through for editing (footage.ts): frames taken every `every` seconds, laid out on contact sheets
    // (`cols` across, `per` to a sheet), each `tileW` by `tileH`. What the app and the owner choose the good parts from.
    scan: v.optional(
      v.object({
        every: v.number(),
        frames: v.number(),
        cols: v.number(),
        per: v.number(),
        tileW: v.number(),
        tileH: v.number(),
        sheets: v.array(v.id("_storage")),
        at: v.string(),
        // Measured per frame by the scan: how blurred it is (higher is blurrier) and how much the picture changed
        // from the frame before (a swinging camera changes it a lot). Used to leave shaky seconds out of the edit.
        blur: v.optional(v.array(v.number())),
        motion: v.optional(v.array(v.number())),
      }),
    ),
    // What each frame shows, as the app labelled it ("S3F2O0…": spraying, finish, other work, leave out, each with a
    // 0 to 3 score), and what that makes the clip: good, thin or with nothing to use, and the seconds of each found.
    labels: v.optional(v.string()),
    rating: v.optional(v.union(v.literal("good"), v.literal("thin"), v.literal("none"))),
    spraySec: v.optional(v.number()),
    finishSec: v.optional(v.number()),
    scanAskedAt: v.optional(v.string()),
    // The parts of the clip an ad is made from, in the order shown (the opener first), in seconds. Proposed by the
    // app from the scan, then the owner's once they change them.
    cuts: v.optional(v.array(v.object({ from: v.number(), to: v.number() }))),
    cutsBy: v.optional(v.union(v.literal("app"), v.literal("person"))),
    cutsNote: v.optional(v.string()),
    cutsError: v.optional(v.string()),
    // A clip stored the wrong way up (a phone filming straight up tags it wrong): how far to turn it clockwise so it
    // plays upright. Applied when it is looked through, shown and drawn.
    turn: v.optional(v.union(v.literal(90), v.literal(180), v.literal(270))),
    turnBy: v.optional(v.union(v.literal("app"), v.literal("person"))),
    // A video made with AI from one of our own real photos (a camera move or a light sweep, nothing invented): the photo
    // it came from. Its ad's words never pass it off as footage of the crew at work (lib/footage.ts), and Live tags it.
    animatedFrom: v.optional(v.id("adAssets")),
    // A video's work in the owner's own words ("lacquer finish, kitchen cabinets"): an ad made from it names the work
    // from this, never from a guess at what the clip shows.
    whatItIs: v.optional(v.string()),
    // What the app saw when it checked which way up the clip is, and when (checked once).
    turnNote: v.optional(v.string()),
    turnCheckedAt: v.optional(v.string()),
    thumbStorageId: v.optional(v.id("_storage")),
    // What it shows in detail, from the trade's list (doors, trim, front door...): Claude's, or as a person fixed them.
    items: v.optional(v.array(v.string())),
    itemsSetByPerson: v.optional(v.boolean()),
    // What Claude saw in it, and the tags it would give it.
    description: v.optional(v.string()),
    suggestedTags: v.optional(v.array(v.string())),
    // How many ads it has been cut into, so the library rotates.
    uses: v.optional(v.number()),
    lastUsedAt: v.optional(v.string()),
    // One of the owner's best shots (the star in the Library): ads lead with these, rotated by use.
    best: v.optional(v.boolean()),
    // A short clip an AI video model made from this photo: the same room, the camera moving. It can get a room wrong
    // (bent lines, a changed colour), so a person watches it; only an approved clip may go in an ad.
    motion: v.optional(
      v.object({
        status: v.union(v.literal("making"), v.literal("ready"), v.literal("failed")),
        model: v.string(),
        durationSec: v.number(),
        startedAt: v.string(),
        statusUrl: v.optional(v.string()),
        responseUrl: v.optional(v.string()),
        storageId: v.optional(v.id("_storage")),
        error: v.optional(v.string()),
        finishedAt: v.optional(v.string()),
        approvedAt: v.optional(v.string()),
      }),
    ),
    // The job it was shot on, so a story can show that one job from start to finish.
    jobId: v.optional(v.id("adJobs")),
    // The project photo it was copied from (a project's "Use these photos for ads"), so it isn't copied twice.
    jobPhotoId: v.optional(v.id("jobPhotos")),
    uploadedBy: v.id("users"),
    createdAt: v.string(),
  })
    .index("by_kind", ["kind"])
    .index("by_pair", ["pairKey"])
    .index("by_job", ["jobId"]),

  // One job's photos in the ad library: the problem, the work and the finish of one real job. The name is the
  // owner's own, to find it by ("Smith kitchen cabinets"); it can say where the job was, so it never goes in an ad.
  adJobs: defineTable({
    trade: v.optional(v.string()),
    name: v.string(),
    // The project it came from, when its photos were sent from there.
    projectId: v.optional(v.id("projects")),
    createdBy: v.optional(v.id("users")),
    // No longer used: pairs are asked for per pool (adPairing).
    pairAskedAt: v.optional(v.string()),
    createdAt: v.string(),
  }).index("by_project", ["projectId"]),

  // When each pool of befores and afters (ads.ts pairPoolOf: a trade and a type of work) was last asked to be
  // matched: only the latest ask runs.
  adPairing: defineTable({ pool: v.string(), askedAt: v.string() }).index("by_pool", ["pool"]),

  adHooks: defineTable({
    family: v.union(
      v.literal("owner_story"),
      v.literal("before_after"),
      v.literal("proof"),
      v.literal("education"),
      v.literal("objection"),
      v.literal("seasonal"),
    ),
    scope: v.string(),
    trade: v.string(),
    textEn: v.string(),
    active: v.boolean(),
    lastUsedAt: v.optional(v.string()),
    uses: v.number(),
    wins: v.number(),
    losses: v.number(),
    createdAt: v.string(),
    // The competitor ad this idea is built around (ads.ideasFromResearch); none on one written by hand.
    swipeId: v.optional(v.id("adSwipes")),
    // On a hook made from an idea card the owner kept: the first words they chose.
    opening: v.optional(v.string()),
    // On a hook made for one job's photo: that photo, offered to the writer first.
    photoId: v.optional(v.id("adAssets")),
  }).index("by_active", ["active"]),

  // Idea cards. Before anything is made, a few writers each offer ideas in one
  // line (ads.proposeIdeas); the owner keeps or kills each, and only kept ones
  // are written, voiced and drawn (ads.makeKept).
  adIdeas: defineTable({
    // The trade it belongs to (lib/ads.ts AD_TRADES). Absent on everything from when painting was the only one.
    trade: v.optional(v.string()),
    // The ideas offered together: when they were asked for.
    round: v.string(),
    line: v.string(),
    opening: v.string(),
    family: v.union(
      v.literal("owner_story"),
      v.literal("before_after"),
      v.literal("proof"),
      v.literal("education"),
      v.literal("objection"),
      v.literal("seasonal"),
    ),
    scope: v.string(),
    // The competitor ad it builds on, when it builds on one.
    swipeId: v.optional(v.id("adSwipes")),
    // Which writer offered it (lib/ads.ts IDEA_WRITERS).
    writer: v.string(),
    // "passed": shown, and still undecided when the next set came. It is remembered so it isn't offered again.
    status: v.union(v.literal("new"), v.literal("kept"), v.literal("killed"), v.literal("made"), v.literal("passed")),
    decidedAt: v.optional(v.string()),
    // The hook it became when it was made.
    hookId: v.optional(v.id("adHooks")),
    // Why a kept idea's ad couldn't be made, when one couldn't.
    note: v.optional(v.string()),
    createdAt: v.string(),
  }).index("by_status", ["status"]),

  // One row per ask for ideas, so the page can say they're being written or why they weren't.
  adIdeaRounds: defineTable({
    // The trade it belongs to (lib/ads.ts AD_TRADES). Absent on everything from when painting was the only one.
    trade: v.optional(v.string()),
    startedAt: v.string(),
    status: v.union(v.literal("writing"), v.literal("ready"), v.literal("failed")),
    error: v.optional(v.string()),
    offered: v.optional(v.number()),
    // What each writer gave: how many ideas, or why none.
    notes: v.optional(v.array(v.string())),
    startedBy: v.optional(v.id("users")),
  }),

  // Music an ad may play under the voice. The file is kept here, not with the renderer's code, which is public.
  adMusic: defineTable({
    name: v.string(),
    storageId: v.id("_storage"),
    // Seconds into the file where an ad starts it, past a quiet opening.
    from: v.optional(v.number()),
    // Where its beats fall, in seconds from there, so a cut can land on one.
    beats: v.optional(v.array(v.number())),
    active: v.boolean(),
    createdAt: v.string(),
  }),

  // What the keeps and kills say about the owner's taste, in a few sentences (ads.learnTaste). The idea writers read it.
  adTaste: defineTable({
    note: v.string(),
    kept: v.number(),
    killed: v.number(),
    writtenAt: v.string(),
  }),

  adBatches: defineTable({
    // The trade it belongs to (lib/ads.ts AD_TRADES). Absent on everything from when painting was the only one.
    trade: v.optional(v.string()),
    weekOf: v.string(),
    status: v.union(v.literal("drafting"), v.literal("rendering"), v.literal("ready"), v.literal("done"), v.literal("failed")),
    error: v.optional(v.string()),
    summary: v.optional(v.string()),
    // Hooks passed over this week, and why ("the footage shows exteriors only").
    skipped: v.optional(v.array(v.string())),
    startedBy: v.optional(v.id("users")),
    createdAt: v.string(),
    // On a batch made for one "make an ad for…" request (ads.makeFor): that request.
    requestId: v.optional(v.id("adRequests")),
  })
    .index("by_week", ["weekOf"])
    .index("by_request", ["requestId"]),

  // "Make an ad for cabinet painting in Odessa": one line from the owner (Ops → Ads, or Claude), read into a trade,
  // a kind of job and a town, made as a few versions of the same offer, and watched at /ads/<token> with no login.
  adRequests: defineTable({
    ask: v.string(),
    // The long random key in the private link.
    token: v.string(),
    // What the line was read as (ads.readRequest); absent until then.
    trade: v.optional(v.string()),
    scope: v.optional(v.string()),
    town: v.optional(v.string()),
    idea: v.optional(v.string()),
    hookIds: v.optional(v.array(v.id("adHooks"))),
    // The job the line asked for by name: every version is made from its photos only.
    jobId: v.optional(v.id("adJobs")),
    // Reading, then made (its batch says the rest), or failed with why.
    status: v.union(v.literal("reading"), v.literal("made"), v.literal("failed")),
    error: v.optional(v.string()),
    startedBy: v.optional(v.id("users")),
    createdAt: v.string(),
  }).index("by_token", ["token"]),

  adCreatives: defineTable({
    batchId: v.id("adBatches"),
    hookId: v.id("adHooks"),
    ratio: v.union(v.literal("9x16"), v.literal("4x5")),
    // Only on ads from before every ad was drawn with Remotion: a Shotstack video (or absent), an image, a checklist.
    kind: v.optional(v.union(v.literal("video"), v.literal("image"), v.literal("graphic"))),
    // How the ad moves and what the renderer shows beyond the script (lib/ads.ts Design). Absent on those older ads.
    design: v.optional(
      v.object({
        // "footage": a job site video run as it was shot (footage.ts).
        style: v.union(v.literal("reel"), v.literal("lightUp"), v.literal("beforeAfter"), v.literal("counter"), v.literal("explainer"), v.literal("footage")),
        title: v.string(),
        stats: v.optional(v.array(v.object({ value: v.number(), label: v.string() }))),
        revealOn: v.optional(v.string()),
        // In a reel, for each line: where on its photo it is about, and which part of the photo to show (lib/ads.ts Design).
        // `more`: the other photos shown while the line is said.
        frames: v.optional(
          v.array(
            v.object({
              x: v.optional(v.number()),
              y: v.optional(v.number()),
              from: v.optional(v.number()),
              to: v.optional(v.number()),
              down: v.optional(v.boolean()),
              before: v.optional(v.boolean()),
              more: v.optional(v.array(v.id("adAssets"))),
              mark: v.optional(v.union(v.literal("check"), v.literal("cross"))),
              skip: v.optional(v.string()),
            }),
          ),
        ),
        // Photos offered for a reel that no line uses, for its opening and closing.
        spare: v.optional(v.array(v.id("adAssets"))),
        // In an explainer, the few words above its title naming the subject.
        tag: v.optional(v.string()),
        look: v.optional(v.union(v.literal("collage"), v.literal("markup"), v.literal("versus"))),
        // Drawn with Tesseract instead of Remotion (ads-video/scripts/tesseract.mjs): job site videos, side by side.
        engine: v.optional(v.literal("tesseract")),
        // A job site video whose own sound is a song or radio: played silent, with our music instead.
        // A job site clip stored the wrong way up: how far it is turned clockwise when drawn.
        turn: v.optional(v.union(v.literal(90), v.literal(180), v.literal(270))),
        // A job site clip cut to its good parts: the parts drawn, in order.
        cuts: v.optional(v.array(v.object({ from: v.number(), to: v.number() }))),
        muteClip: v.optional(v.boolean()),
        // An AI showcase (footage.ts): a clip made with AI from our own photos, played silent under music with one short
        // line per scene, never passed off as footage of the work.
        showcase: v.optional(v.boolean()),
        // An AI effects ad (effects.ts): a showcase made of several scenes Higgsfield made from our photos, joined in
        // this order when drawn (the first is also audioStorageId).
        effects: v.optional(v.boolean()),
        clips: v.optional(v.array(v.id("_storage"))),
        // A quick offer: about 9 seconds, one job, a local hook, then the free quote.
        quick: v.optional(v.boolean()),
        // How the first reel stored where to look, by photo. No longer written or read.
        focus: v.optional(v.array(v.object({ assetId: v.id("adAssets"), points: v.array(v.object({ x: v.number(), y: v.number() })) }))),
      }),
    ),
    // A static image ad made on its own (Create an ad): its type, how its photos are laid out (assetIds, in order)
    // and the line under the headline. The headline is script.onScreen[0]. No voice and no video.
    still: v.optional(
      v.object({
        type: v.string(),
        layout: v.union(v.literal("single"), v.literal("pair"), v.literal("grid")),
        sub: v.string(),
        // Where the words sit (the renderer's four looks), so ads don't all look alike.
        variant: v.optional(v.number()),
        // The brand guide rules (lib/ads BRAND_GUIDE ids) it was checked against and kept when it was made.
        guide: v.optional(v.array(v.string())),
        // Nothing printed on the picture but the small mark (the plain kinds).
        clean: v.optional(v.boolean()),
        // A pair made from one joined image (assetIds holds just it): where it is cut, and which half is the before.
        cut: v.optional(v.object({ at: v.number(), down: v.boolean(), beforeFirst: v.boolean() })),
      }),
    ),
    // Also the ad's name in Meta, so a lead's adName joins back here.
    name: v.string(),
    // An image ad has no voice: script.onScreen is its printed headline and support line.
    script: adScript,
    // Shot order; the same assets as script.shots.
    assetIds: v.array(v.id("adAssets")),
    audioStorageId: v.optional(v.id("_storage")),
    // How long ElevenLabs' read runs; the edit is cut to it.
    audioDurationSec: v.optional(v.number()),
    videoStorageId: v.optional(v.id("_storage")),
    // The finished JPEG of an older image ad, and an older video's Shotstack render id.
    imageStorageId: v.optional(v.id("_storage")),
    renderId: v.optional(v.string()),
    // When the renderer took this ad; one taken long ago with no file is offered again.
    renderStartedAt: v.optional(v.string()),
    status: v.union(
      v.literal("draft"),
      // With a human voice actor (voiceActors.ts): ordered, waiting for the read to come back.
      v.literal("recording"),
      v.literal("voiced"),
      v.literal("rendering"),
      v.literal("rendered"),
      v.literal("paused"),
      v.literal("live"),
      v.literal("retired"),
      v.literal("rejected"),
      v.literal("failed"),
    ),
    error: v.optional(v.string()),
    meta: v.optional(v.object({ videoId: v.optional(v.string()), imageHash: v.optional(v.string()), creativeId: v.optional(v.string()), adId: v.optional(v.string()), adsetId: v.optional(v.string()) })),
    // The voice actor's order at Bunny Studio, shared by the ad's sizes: its project, what it cost, and the reads
    // held back because they didn't follow the script (a redo comes as a new deliverable).
    actor: v.optional(
      v.object({
        projectId: v.string(),
        orderedAt: v.string(),
        price: v.optional(v.number()),
        test: v.optional(v.boolean()),
        deliverableId: v.optional(v.string()),
        heldBack: v.optional(v.array(v.string())),
        checkedAt: v.optional(v.string()),
      }),
    ),
    // An on-camera creator's take (onCamera.ts): a video of them saying the lines in front of a green screen. Its
    // sound is the ad's voice, and the renderer keys out the green and stands them in front of the photos.
    // Written to be spoken on camera: no voice was made, and it waits for a person's take.
    awaitsTake: v.optional(v.boolean()),
    presenter: v.optional(v.object({ storageId: v.id("_storage"), addedAt: v.string() })),
    createdAt: v.string(),
    activatedAt: v.optional(v.string()),
    // Staff approved it and it is on its way into Meta; cleared once it lands or Meta refuses it.
    approvedAt: v.optional(v.string()),
    // When its ad was created in Meta (an ad this new may not be on Meta's list yet).
    landedAt: v.optional(v.string()),
    // A video's 4x5 size, shown by the Meta ad its tall size holds: it has no ad of its own in Meta.
    partOf: v.optional(v.id("adCreatives")),
    retiredAt: v.optional(v.string()),
    // Its hook was scored (win or loss against the batch) from this week's numbers.
    scoredAt: v.optional(v.string()),
    // Why the daily pull suggests retiring this one (over the live target, weakest week).
    suggestRetire: v.optional(v.string()),
    // The last 7 days as Meta reports them (pullInsights), and the first week's CTR to judge fatigue against.
    week: v.optional(v.object({ at: v.string(), spendCents: v.number(), impressions: v.number(), clicks: v.number(), frequency: v.number(), ctr: v.number(), leadsMeta: v.number() })),
    baselineCtr: v.optional(v.number()),
  })
    .index("by_batch", ["batchId"])
    .index("by_name", ["name"])
    .index("by_status", ["status"]),

  adStats: defineTable({
    creativeId: v.id("adCreatives"),
    day: v.string(),
    spendCents: v.number(),
    impressions: v.number(),
    reach: v.number(),
    clicks: v.number(),
    frequency: v.number(),
    ctr: v.number(),
    leadsMeta: v.number(),
  }).index("by_creative_day", ["creativeId", "day"]),

  // The swipe file: competitor ads from Meta's Ad Library, as the VA's
  // research recorded them, to browse for ideas and to show the writer the
  // tone and shape of ads that run in a category (never their claims).
  adSwipes: defineTable({
    // The trade it belongs to (lib/ads.ts AD_TRADES). Absent on everything from when painting was the only one.
    trade: v.optional(v.string()),
    company: v.string(),
    paintingType: v.string(),
    // cabinets / interior / exterior; none for general painting.
    scope: v.optional(v.string()),
    hook: v.string(),
    offer: v.string(),
    creative: v.string(),
    area: v.string(),
    cta: v.string(),
    adaptation: v.string(),
    startedAt: v.optional(v.string()),
    status: v.optional(v.string()),
    pageUrl: v.optional(v.string()),
    destination: v.optional(v.string()),
    metaAdId: v.optional(v.string()),
    adCopy: v.optional(v.string()),
    transcript: v.optional(v.string()),
    durationSec: v.optional(v.number()),
    starred: v.boolean(),
    source: v.string(),
    importedAt: v.string(),
    // From the Ad Library scrape (ads.researchRun).
    pageId: v.optional(v.string()),
    pageLikes: v.optional(v.number()),
    // When the ad stopped running (from the Ad Library), and when a search last saw it.
    endedAt: v.optional(v.string()),
    lastSeenAt: v.optional(v.string()),
    daysRunning: v.optional(v.number()),
    active: v.optional(v.boolean()),
    variants: v.optional(v.number()),
    platforms: v.optional(v.array(v.string())),
    title: v.optional(v.string()),
    landing: v.optional(v.string()),
    imageUrl: v.optional(v.string()),
    videoUrl: v.optional(v.string()),
    posterUrl: v.optional(v.string()),
    mediaType: v.optional(v.string()),
    // When a "make an ad for…" request was last built on it, so the best few take turns (pickRequestSwipes).
    lastUsedAt: v.optional(v.string()),
    // Claude's read of the ad (ads.tagSwipe).
    family: v.optional(v.string()),
    claims: v.optional(v.array(v.string())),
    opening: v.optional(v.string()),
    footage: v.optional(v.array(v.string())),
    quality: v.optional(v.number()),
    local: v.optional(v.boolean()),
    tagError: v.optional(v.string()),
    taggedAt: v.optional(v.string()),
    // The ad idea made from this ad. Kept after that idea is removed, so it isn't made again.
    hookId: v.optional(v.id("adHooks")),
  })
    .index("by_meta_ad", ["metaAdId"])
    .index("by_scope", ["scope"])
    .index("by_page", ["pageId"]),

  // What the long-running ads in a scope have in common, distilled by Claude
  // (ads.rebuildPlaybooks) and shown to the Monday writer. A human edit holds
  // until someone asks for a rewrite.
  adPlaybooks: defineTable({
    // The trade it belongs to (lib/ads.ts AD_TRADES). Absent on everything from when painting was the only one.
    trade: v.optional(v.string()),
    scope: v.string(),
    text: v.string(),
    footagePrefs: v.array(v.string()),
    angleFamilies: v.array(v.string()),
    localCompetitors: v.array(v.object({ company: v.string(), angle: v.string(), daysRunning: v.number() })),
    missingFootage: v.array(v.string()),
    basis: v.object({ ads: v.number(), local: v.number(), oldestDays: v.number() }),
    writtenAt: v.string(),
    editedAt: v.optional(v.string()),
  }).index("by_scope", ["scope"]),

  // One row per niche search (the button or the monthly run).
  adResearchRuns: defineTable({
    startedAt: v.string(),
    finishedAt: v.optional(v.string()),
    keywords: v.array(v.string()),
    scanned: v.number(),
    kept: v.number(),
    added: v.number(),
    junk: v.number(),
    unreadable: v.number(),
    // Ads already in the table that this search found stopped.
    stopped: v.optional(v.number()),
    error: v.optional(v.string()),
    startedBy: v.optional(v.id("users")),
  }),

  // One AI effects ad being made (effects.ts): its scenes, each a Higgsfield request from one real photo to another.
  // Opening close-ups kept ready for AI effects ads (effects.ts addOpener): paint rolling over one door, made from
  // words alone and approved by the owner. An ad of the service opens on one, taken in turn; real photos follow.
  adEffectOpeners: defineTable({
    service: v.string(),
    storageId: v.id("_storage"),
    note: v.optional(v.string()),
    // Shown on the AI effects card in Create ads only, never opened on: an effect the app makes fresh for each ad
    // from a real photo (the paint splash), kept as an example of it.
    exampleOnly: v.optional(v.boolean()),
    createdAt: v.string(),
  }),
  adEffectRuns: defineTable({
    batchId: v.id("adBatches"),
    hookId: v.id("adHooks"),
    service: v.string(),
    trade: v.optional(v.string()),
    scenes: v.array(
      v.object({
        // An eye-catcher opens ("splash", "wave", "ribbons", "sheen", in turn: lib/effects.ts OPENERS), then calm
        // scenes ("reveal", "glide"); "daylight" and "dusk" are no longer made.
        kind: v.union(v.literal("reveal"), v.literal("daylight"), v.literal("glide"), v.literal("dusk"), v.literal("wave"), v.literal("splash"), v.literal("sheen"), v.literal("ribbons"), v.literal("macro")),
        from: v.id("adAssets"),
        to: v.id("adAssets"),
        requestId: v.optional(v.string()),
        statusUrl: v.optional(v.string()),
        clipStorageId: v.optional(v.id("_storage")),
      }),
    ),
    status: v.union(v.literal("making"), v.literal("writing"), v.literal("done"), v.literal("failed")),
    tries: v.number(),
    error: v.optional(v.string()),
    // Which colours the opener's paint passes through (lib/effects.ts PALETTES), taken in turn from ad to ad.
    variant: v.optional(v.number()),
    createdAt: v.string(),
  }).index("by_batch", ["batchId"]),

  adSettings: defineTable({
    // Beside each reel that shows a before and its after from one job, a still of that pair.
    stills: v.optional(v.boolean()),
    adAccountId: v.optional(v.string()),
    pageId: v.optional(v.string()),
    leadFormId: v.optional(v.string()),
    adsetId: v.optional(v.string()),
    // Ads in the ad set that the app didn't make (built by hand in Ads Manager), as Meta last listed them, so the
    // app's count matches Meta's. Shown, never changed.
    outsideAds: v.optional(v.array(v.object({ adId: v.string(), name: v.string(), status: v.string(), createdAt: v.optional(v.string()) }))),
    metaCheckedAt: v.optional(v.string()),
    // The Meta token pasted in Settings, sealed (lib/secretBox.ts); META_ACCESS_TOKEN on the deployment wins when set.
    // Never sent back: only its last four characters and when it was saved.
    // The competitor search key (ScrapeCreators), pasted in Settings: sealed, only its last four shown.
    scrapeKeyEnc: v.optional(v.string()),
    scrapeKeyHint: v.optional(v.string()),
    scrapeKeySetAt: v.optional(v.string()),
    // The Higgsfield developer API key ("KEY_ID:KEY_SECRET") for AI effects ads (effects.ts), pasted in Settings:
    // sealed, only its last four shown. HIGGSFIELD_API_KEY on the deployment wins when set.
    higgsfieldKeyEnc: v.optional(v.string()),
    higgsfieldKeyHint: v.optional(v.string()),
    higgsfieldKeySetAt: v.optional(v.string()),
    metaTokenEnc: v.optional(v.string()),
    metaTokenHint: v.optional(v.string()),
    metaTokenSetAt: v.optional(v.string()),
    // The newest Meta form lead taken into intake (metaLeads.pull), so each look asks only for newer ones.
    metaLeadsSince: v.optional(v.string()),
    primaryColor: v.optional(v.string()),
    accentColor: v.optional(v.string()),
    voiceId: v.optional(v.string()),
    // Who reads the ads: the ElevenLabs voice above (the default), or a real voice actor ordered from Bunny Studio.
    voiceSource: v.optional(v.union(v.literal("elevenlabs"), v.literal("actor"))),
    // For a voice actor: who reads (Bunny Studio's genderAndAge), the language, and notes on how to read.
    actorVoice: v.optional(v.string()),
    actorLanguage: v.optional(v.string()),
    actorNotes: v.optional(v.string()),
    weeklyEnabled: v.boolean(),
    // Niche research: Ad Library keywords, the owner's markets, the longevity bar, the monthly switch.
    researchKeywords: v.optional(v.array(v.string())),
    researchMarkets: v.optional(v.array(v.string())),
    researchMinDays: v.optional(v.number()),
    researchMonthly: v.optional(v.boolean()),
    hooksPerWeek: v.number(),
    liveTarget: v.number(),
    // Each week also a quick offer on one job from the week's story. On unless switched off.
    quickOffer: v.optional(v.boolean()),
    // Each job site video is also drawn with Tesseract, beside the Remotion one, to compare. On unless switched off.
    tesseractFootage: v.optional(v.boolean()),
    // From when a batch could make several kinds of ad. No longer read.
    kinds: v.optional(v.object({ video: v.boolean(), image: v.boolean(), graphic: v.boolean() })),
    updatedAt: v.string(),
  }),
});
