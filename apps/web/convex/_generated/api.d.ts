/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";
import type * as followUps from "../followUps.js";
import type * as opsAutomations from "../opsAutomations.js";
import type * as lib_automationRules from "../lib/automationRules.js";
import type * as lib_automationCandidates from "../lib/automationCandidates.js";
import type * as lib_hvacPool from "../lib/hvacPool.js";
import type * as lib_webbLeads from "../lib/webbLeads.js";
import type * as lib_sourceFlow from "../lib/sourceFlow.js";
import type * as lib_sourceStages from "../lib/sourceStages.js";
import type * as recruiting_adAgent from "../recruiting/adAgent.js";
import type * as recruiting_ads from "../recruiting/ads.js";
import type * as recruiting_agent from "../recruiting/agent.js";
import type * as recruiting_applicants from "../recruiting/applicants.js";
import type * as recruiting_billing from "../recruiting/billing.js";
import type * as recruiting_clients from "../recruiting/clients.js";
import type * as recruiting_demo from "../recruiting/demo.js";
import type * as recruiting_followups from "../recruiting/followups.js";
import type * as recruiting_ops from "../recruiting/ops.js";
import type * as recruiting_lib_adChecks from "../recruiting/lib/adChecks.js";
import type * as recruiting_lib_briefs from "../recruiting/lib/briefs.js";
import type * as recruiting_lib_calcom from "../recruiting/lib/calcom.js";
import type * as recruiting_lib_claude from "../recruiting/lib/claude.js";
import type * as recruiting_lib_texts from "../recruiting/lib/texts.js";
import type * as recruiting_lib_time from "../recruiting/lib/time.js";
import type * as recruiting_people from "../recruiting/people.js";
import type * as recruiting_public from "../recruiting/public.js";
import type * as recruiting_reports from "../recruiting/reports.js";
import type * as recruiting_routes from "../recruiting/routes.js";
import type * as recruiting_tables from "../recruiting/tables.js";
import type * as recruiting_tools from "../recruiting/tools.js";
import type * as activityLogs from "../activityLogs.js";
import type * as auth from "../auth.js";
import type * as bids from "../bids.js";
import type * as catalog_starterCatalog from "../catalog/starterCatalog.js";
import type * as clients from "../clients.js";
import type * as costCodes from "../costCodes.js";
import type * as crons from "../crons.js";
import type * as estimates from "../estimates.js";
import type * as expenses from "../expenses.js";
import type * as funding from "../funding.js";
import type * as http from "../http.js";
import type * as industries from "../industries.js";
import type * as content_ideas from "../content/ideas.js";
import type * as content_growth from "../content/growth.js";
import type * as content_trends from "../content/trends.js";
import type * as sites_sites from "../sites/sites.js";
import type * as effects from "../effects.js";
import type * as funnel from "../funnel.js";
import type * as signInCodes from "../signInCodes.js";
import type * as signInLinks from "../signInLinks.js";
import type * as lib_keys from "../lib/keys.js";
import type * as content_tables from "../content/tables.js";
import type * as leadAgent_agent from "../leadAgent/agent.js";
import type * as leadAgent_brief from "../leadAgent/brief.js";
import type * as leadAgent_claude from "../leadAgent/claude.js";
import type * as leadAgent_email from "../leadAgent/email.js";
import type * as leadAgent_followups from "../leadAgent/followups.js";
import type * as leadAgent_send from "../leadAgent/send.js";
import type * as leadAgent_settings from "../leadAgent/settings.js";
import type * as leadAgent_staff from "../leadAgent/staff.js";
import type * as leadAgent_tables from "../leadAgent/tables.js";
import type * as leadAgent_threads from "../leadAgent/threads.js";
import type * as leadAgent_tools from "../leadAgent/tools.js";
import type * as lib_leadAgent from "../lib/leadAgent.js";
import type * as leadCity from "../leadCity.js";
import type * as landDeals from "../landDeals.js";
import type * as landHazardRows from "../landHazardRows.js";
import type * as landHazards from "../landHazards.js";
import type * as landScreening from "../landScreening.js";
import type * as lib_landCoverage from "../lib/landCoverage.js";
import type * as lib_landDeals from "../lib/landDeals.js";
import type * as lib_ownerText from "../lib/ownerText.js";
import type * as lib_landHazards from "../lib/landHazards.js";
import type * as lib_landMap from "../lib/landMap.js";
import type * as individualPass from "../individualPass.js";
import type * as ageChecks from "../ageChecks.js";
import type * as sourceBalance from "../sourceBalance.js";
import type * as usaLists from "../usaLists.js";
import type * as usaTraceGate from "../usaTraceGate.js";
import type * as waterfallDiscovery from "../waterfallDiscovery.js";
import type * as waterfallOcean from "../waterfallOcean.js";
import type * as freePass from "../freePass.js";
import type * as outreachReceipts from "../outreachReceipts.js";
import type * as savedContactEvidence from "../savedContactEvidence.js";
import type * as alternatePeople from "../alternatePeople.js";
import type * as outreachCosts from "../outreachCosts.js";
import type * as outreachDnc from "../outreachDnc.js";
import type * as permits from "../permits.js";
import type * as tracerfyBalance from "../tracerfyBalance.js";
import type * as skipTrace from "../skipTrace.js";
import type * as outreach from "../outreach.js";
import type * as moveLists from "../moveLists.js";
import type * as ownerTexts from "../ownerTexts.js";
import type * as outreachRebuild from "../outreachRebuild.js";
import type * as districtRoll from "../districtRoll.js";
import type * as parcels from "../parcels.js";
import type * as lib_outreach from "../lib/outreach.js";
import type * as lib_districtRoll from "../lib/districtRoll.js";
import type * as lib_parcels from "../lib/parcels.js";
import type * as leads from "../leads.js";
import type * as lib_access from "../lib/access.js";
import type * as lib_auction from "../lib/auction.js";
import type * as lib_awards from "../lib/awards.js";
import type * as lib_categories from "../lib/categories.js";
import type * as lib_cleanup from "../lib/cleanup.js";
import type * as lib_contract from "../lib/contract.js";
import type * as lib_contractDefaults from "../lib/contractDefaults.js";
import type * as lib_counties from "../lib/counties.js";
import type * as lib_documents from "../lib/documents.js";
import type * as lib_funding from "../lib/funding.js";
import type * as lib_leadCity from "../lib/leadCity.js";
import type * as lib_organizations from "../lib/organizations.js";
import type * as lib_plan from "../lib/plan.js";
import type * as lib_priceBook from "../lib/priceBook.js";
import type * as lib_sales from "../lib/sales.js";
import type * as lib_wallet from "../lib/wallet.js";
import type * as lineItems from "../lineItems.js";
import type * as marketplace from "../marketplace.js";
import type * as organizations from "../organizations.js";
import type * as pricingModes from "../pricingModes.js";
import type * as projects from "../projects.js";
import type * as publicEstimates from "../publicEstimates.js";
import type * as agentImports from "../agentImports.js";
import type * as prospects from "../prospects.js";
import type * as webbSales from "../webbSales.js";
import type * as scoutWeekly from "../scoutWeekly.js";
import type * as emailOutreach from "../emailOutreach.js";
import type * as seed from "../seed.js";
import type * as users from "../users.js";

/**
 * A utility for referencing Convex functions in your app's API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
declare const fullApi: ApiFromModules<{
  followUps: typeof followUps;
  opsAutomations: typeof opsAutomations;
  "lib/automationRules": typeof lib_automationRules;
  "lib/automationCandidates": typeof lib_automationCandidates;
  "lib/hvacPool": typeof lib_hvacPool;
  "lib/webbLeads": typeof lib_webbLeads;
  "lib/sourceFlow": typeof lib_sourceFlow;
  "lib/sourceStages": typeof lib_sourceStages;
  "recruiting/adAgent": typeof recruiting_adAgent;
  "recruiting/ads": typeof recruiting_ads;
  "recruiting/agent": typeof recruiting_agent;
  "recruiting/applicants": typeof recruiting_applicants;
  "recruiting/billing": typeof recruiting_billing;
  "recruiting/clients": typeof recruiting_clients;
  "recruiting/demo": typeof recruiting_demo;
  "recruiting/followups": typeof recruiting_followups;
  "recruiting/ops": typeof recruiting_ops;
  "recruiting/lib/adChecks": typeof recruiting_lib_adChecks;
  "recruiting/lib/briefs": typeof recruiting_lib_briefs;
  "recruiting/lib/calcom": typeof recruiting_lib_calcom;
  "recruiting/lib/claude": typeof recruiting_lib_claude;
  "recruiting/lib/texts": typeof recruiting_lib_texts;
  "recruiting/lib/time": typeof recruiting_lib_time;
  "recruiting/people": typeof recruiting_people;
  "recruiting/public": typeof recruiting_public;
  "recruiting/reports": typeof recruiting_reports;
  "recruiting/routes": typeof recruiting_routes;
  "recruiting/tables": typeof recruiting_tables;
  "recruiting/tools": typeof recruiting_tools;
  activityLogs: typeof activityLogs;
  auth: typeof auth;
  bids: typeof bids;
  "catalog/starterCatalog": typeof catalog_starterCatalog;
  clients: typeof clients;
  costCodes: typeof costCodes;
  crons: typeof crons;
  estimates: typeof estimates;
  expenses: typeof expenses;
  funding: typeof funding;
  http: typeof http;
  industries: typeof industries;
  "content/ideas": typeof content_ideas;
  "content/growth": typeof content_growth;
  "content/trends": typeof content_trends;
  "sites/sites": typeof sites_sites;
  effects: typeof effects;
  funnel: typeof funnel;
  signInCodes: typeof signInCodes;
  signInLinks: typeof signInLinks;
  "lib/keys": typeof lib_keys;
  "content/tables": typeof content_tables;
  "leadAgent/agent": typeof leadAgent_agent;
  "leadAgent/brief": typeof leadAgent_brief;
  "leadAgent/claude": typeof leadAgent_claude;
  "leadAgent/email": typeof leadAgent_email;
  "leadAgent/followups": typeof leadAgent_followups;
  "leadAgent/send": typeof leadAgent_send;
  "leadAgent/settings": typeof leadAgent_settings;
  "leadAgent/staff": typeof leadAgent_staff;
  "leadAgent/tables": typeof leadAgent_tables;
  "leadAgent/threads": typeof leadAgent_threads;
  "leadAgent/tools": typeof leadAgent_tools;
  "lib/leadAgent": typeof lib_leadAgent;
  leadCity: typeof leadCity;
  landDeals: typeof landDeals;
  landHazardRows: typeof landHazardRows;
  landHazards: typeof landHazards;
  landScreening: typeof landScreening;
  "lib/landCoverage": typeof lib_landCoverage;
  "lib/landDeals": typeof lib_landDeals;
  "lib/ownerText": typeof lib_ownerText;
  "lib/landHazards": typeof lib_landHazards;
  "lib/landMap": typeof lib_landMap;
  outreach: typeof outreach;
  moveLists: typeof moveLists;
  ownerTexts: typeof ownerTexts;
  individualPass: typeof individualPass;
  ageChecks: typeof ageChecks;
  sourceBalance: typeof sourceBalance;
  usaLists: typeof usaLists;
  usaTraceGate: typeof usaTraceGate;
  waterfallDiscovery: typeof waterfallDiscovery;
  waterfallOcean: typeof waterfallOcean;
  freePass: typeof freePass;
  outreachReceipts: typeof outreachReceipts;
  savedContactEvidence: typeof savedContactEvidence;
  alternatePeople: typeof alternatePeople;
  outreachCosts: typeof outreachCosts;
  outreachDnc: typeof outreachDnc;
  permits: typeof permits;
  tracerfyBalance: typeof tracerfyBalance;
  skipTrace: typeof skipTrace;
  outreachRebuild: typeof outreachRebuild;
  districtRoll: typeof districtRoll;
  parcels: typeof parcels;
  "lib/outreach": typeof lib_outreach;
  "lib/districtRoll": typeof lib_districtRoll;
  "lib/parcels": typeof lib_parcels;
  leads: typeof leads;
  "lib/access": typeof lib_access;
  "lib/auction": typeof lib_auction;
  "lib/awards": typeof lib_awards;
  "lib/categories": typeof lib_categories;
  "lib/cleanup": typeof lib_cleanup;
  "lib/contract": typeof lib_contract;
  "lib/contractDefaults": typeof lib_contractDefaults;
  "lib/counties": typeof lib_counties;
  "lib/documents": typeof lib_documents;
  "lib/funding": typeof lib_funding;
  "lib/leadCity": typeof lib_leadCity;
  "lib/organizations": typeof lib_organizations;
  "lib/plan": typeof lib_plan;
  "lib/priceBook": typeof lib_priceBook;
  "lib/sales": typeof lib_sales;
  "lib/wallet": typeof lib_wallet;
  lineItems: typeof lineItems;
  marketplace: typeof marketplace;
  organizations: typeof organizations;
  pricingModes: typeof pricingModes;
  projects: typeof projects;
  publicEstimates: typeof publicEstimates;
  agentImports: typeof agentImports;
  prospects: typeof prospects;
  webbSales: typeof webbSales;
  scoutWeekly: typeof scoutWeekly;
  emailOutreach: typeof emailOutreach;
  seed: typeof seed;
  users: typeof users;
}>;
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;
