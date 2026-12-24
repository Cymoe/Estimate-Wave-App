#!/usr/bin/env node
/**
 * End-to-end check against a deployed Convex backend: checks that an email
 * sign-up gets no session before its code, makes a throwaway verified
 * account (through `npx convex run`, so CONVEX_DEPLOY_KEY must be set),
 * signs in with its password and exercises the main functions as that user.
 *
 *   CONVEX_URL=https://<deployment>.convex.cloud CONVEX_DEPLOY_KEY=… node scripts/convex-smoke-test.mjs
 */
import { execFileSync } from "node:child_process";
import { ConvexHttpClient } from "convex/browser";
import { anyApi } from "convex/server";

const api = anyApi;
const url = process.env.CONVEX_URL;
if (!url) throw new Error("Set CONVEX_URL");

const client = new ConvexHttpClient(url);
const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const email = `smoke-test+${stamp}@fieldquote.test`;
const password = `Smoke-${stamp}-${Math.random().toString(36).slice(2)}`;

function check(condition, message) {
  if (!condition) throw new Error(`FAILED: ${message}`);
  console.log(`ok - ${message}`);
}

// Read-only configuration check. Never run a lookup or print owner data during deploy.
const { bulkDnc, freeDiscovery, freePassHasRuns, individualBatchesExist, automaticPassExists, starterSearch, passStatus } = JSON.parse(execFileSync("npx", ["convex", "run", "outreach:readiness"], { encoding: "utf8" }));
for (const { mode, state, total, screened, submitted, inQueue } of passStatus ?? []) {
  console.log(`Outreach pass mode=${mode} state=${state} total=${total} inQueue=${inQueue ?? "unknown"} screened=${screened} submitted=${submitted}`);
}
check(typeof freeDiscovery?.exa === "boolean" && typeof freeDiscovery.treg === "boolean", "free discovery configuration is available");
console.log(`Free pass has runs=${freePassHasRuns}`);
check(typeof individualBatchesExist === "boolean", "individual owner batches are available");
check(typeof automaticPassExists === "boolean", "automatic waterfall is available");
console.log("Waterfall launched=" + automaticPassExists + " Starter configured=" + starterSearch);
console.log(`Individual batches exist=${individualBatchesExist}`);
console.log(`Free discovery enabled exa=${freeDiscovery.exa} treg=${freeDiscovery.treg}`);
check(typeof bulkDnc?.connected === "boolean", "bulk DNC configuration is available");
console.log(`Bulk DNC configured=${bulkDnc.connected} creditHold=${bulkDnc.creditHold} screening=${bulkDnc.screening} priced=${bulkDnc.priced} twoCentsPerNumber=${bulkDnc.perNumberMicros === 20_000}`);

// Signed out: data functions must refuse.
let refused = false;
try {
  await client.query(api.organizations.list, {});
} catch {
  refused = true;
}
check(refused, "signed-out callers are rejected");

// An email sign-up waits for its code: no session yet (or, without
// RESEND_API_KEY on the deployment, a clear error saying so).
let unproven;
try {
  unproven = await client.action(api.auth.signIn, {
    provider: "password",
    params: { email: `unproven-${email}`, password, flow: "signUp", name: "Smoke Test" },
  });
} catch (err) {
  unproven = { error: String(err?.message ?? err) };
}
check(
  !unproven?.tokens && (unproven?.error === undefined || /RESEND_API_KEY|could not be sent/.test(unproven.error)),
  "an email sign-up gets no session until its code is typed",
);

execFileSync("npx", ["convex", "run", "seed:prepareSmokeAccount", JSON.stringify({ email, password, name: "Smoke Test" })], {
  stdio: ["ignore", "ignore", "inherit"],
});
const result = await client.action(api.auth.signIn, {
  provider: "password",
  params: { email, password, flow: "signIn" },
});
check(result?.tokens?.token, "a verified email account signs in with its password");
client.setAuth(result.tokens.token);

const me = await client.query(api.users.me, {});
check(me?.email === email, "users.me returns the new user");
check(me.organizationId, "a company workspace was created on sign-up");

const orgs = await client.query(api.organizations.list, {});
check(orgs.length === 1 && orgs[0]._id === me.organizationId, "user sees only their own organization");
const organizationId = me.organizationId;

const presets = await client.query(api.pricingModes.presets, {});
check(presets.length >= 3, `pricing presets are seeded (${presets.length})`);

const lineItems = await client.query(api.lineItems.list, { organizationId });
check(lineItems.length >= 15, `shared price book is visible (${lineItems.length} items)`);
check(lineItems.every((item) => item.cost_code), "line items include their cost code");

const costCodes = await client.query(api.costCodes.list, {});
check(costCodes.length >= 5, `cost codes are visible (${costCodes.length})`);

const customer = await client.mutation(api.clients.create, {
  organizationId,
  data: { name: "Smoke Test Customer" },
});
check(customer?._id, "can create a client");

const estimate = await client.mutation(api.estimates.create, {
  organizationId,
  data: {
    clientId: customer._id,
    title: "Roof replacement",
    taxRate: 10,
    items: [
      { description: "Tear-off", quantity: 20, unitPrice: 85 },
      { description: "Architectural shingles", quantity: 20, unitPrice: 185 },
    ],
  },
});
check(estimate.totalAmount === 5940, `estimate totals are computed on the server (${estimate.totalAmount})`);

const signed = await client.mutation(api.estimates.sign, { id: estimate._id, signature: "Smoke Test" });
check(signed.status === "accepted", "estimate can be signed");

const activity = await client.query(api.activityLogs.list, { organizationId });
check(activity.length >= 2, `activity log records changes (${activity.length} entries)`);

// Tidy up the records this run created (the throwaway account remains).
await client.mutation(api.estimates.remove, { id: estimate._id });
await client.mutation(api.clients.remove, { id: customer._id });
await client.mutation(api.organizations.remove, { id: organizationId });

console.log(`\nAll smoke checks passed against ${url}`);
