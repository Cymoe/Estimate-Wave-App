// Read-only Midland inventory. Convex returns aggregate numbers and pagination
// cursors only. Never query customers' saved lists or contact information.
import { spawnSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";

function run(...args) {
  const key = process.env.CONVEX_DEPLOY_KEY?.replace(/%7c/gi, "|");
  if (!key) throw new Error("Missing Convex deployment key");
  const result = spawnSync("npx", ["--no-install", "convex", "run", ...args], {
    env: { ...process.env, CONVEX_DEPLOY_KEY: key }, encoding: "utf8", timeout: 60000,
  });
  if (result.status !== 0) {
    const msg = result.stderr?.replaceAll(key, "***").replaceAll(key.slice(key.indexOf("|") + 1), "***");
    throw new Error("Read-only Convex inventory failed. " + (msg || result.status).toString().slice(0, 600));
  }
  return JSON.parse(result.stdout);
}

const read = source => run("--inline-query", source);
const state = () => read(`
  const sources = {};
  for (const source of ["midland-district-roll", "midland-owners"]) {
    const s = await ctx.db.query("permitSources").withIndex("by_source", q => q.eq("source",source)).unique();
    if (!s) continue;
    const {syncedAt, fetched, added, updated, fieldsVersion, facetCounts: f} = s;
    sources[source] = {syncedAt, fetched, added, updated, fieldsVersion, error: !!s.error,
      rollVersion: s.lastAppliedAt?.match(/^v[0-9]+/)?.[0], land: f?.land, lot: f?.lot, rural: f?.rural};
  }
  const building = await ctx.db.query("rebuildLocks").withIndex("by_county",q=>q.eq("county","Midland")).first();
  return {...sources, rebuilding: !!building};
`);

function scan(index, pageSize, aggregate) {
  const totals = {};
  let cursor = null;
  do {
    const result = read(`
      const {page, isDone, continueCursor} = await ${index}.paginate({numItems: ${pageSize}, cursor: ${JSON.stringify(cursor)}});
      const stats = {};
      function add(k,n=1){stats[k]=(stats[k]??0)+n}
      for(const p of page) { ${aggregate} }
      return {stats, cursor: isDone ? null : continueCursor};
    `);
    for (const [key, value] of Object.entries(result.stats)) totals[key] = (totals[key] ?? 0) + value;
    if (result.cursor && result.cursor === cursor) throw new Error("Pagination stalled");
    cursor = result.cursor;
  } while (cursor);
  return totals;
}

// A successful deployment only schedules the import. Wait for a clean
// rebuild after the latest roll before comparing the actual list queries.
if (process.argv.includes("--wait")) {
  const deadline = Date.now() + 29*60_000;
  let previous;
  for (;;) {
    const snapshot = state();
    const roll = snapshot["midland-district-roll"];
    const owners = snapshot["midland-owners"];
    const marker = JSON.stringify(snapshot);
    if (previous !== marker) console.log("Midland sources", marker);
    previous = marker;
    // A build that read the previous roll may finish just after the new
    // import. Its lock disappears briefly before the queued rebuild starts.
    if (!snapshot.rebuilding && !roll?.error && !owners?.error &&
      Number(roll?.rollVersion?.slice(1)) >= 4 && owners?.fieldsVersion >= 20 &&
      owners.syncedAt >= roll.syncedAt && owners.fetched >= roll.added + roll.updated) {
      await sleep(5000);
      if (JSON.stringify(state()) === marker) break;
    }
    if (Date.now() >= deadline) throw new Error("Midland import or grouping has not completed cleanly yet.");
    await sleep(30000);
  }
  process.exit(0);
}

const before = state();
console.log("Midland sources", JSON.stringify(before));
const owners = scan('ctx.db.query("ownerFacets").withIndex("by_facet_and_sort", q=>q.eq("county","Midland").eq("facet","land"))', 3500, `
  add("owners");
  if (!p.landFacts) add("legacy");
  if (!p.tracts) { add("noTractIndex"); continue; }
  add("indexedTracts",p.tracts.length);
  for (const t of p.tracts) {
    if (/^C/.test(t.useCode)) add("classC");
    if (/^[CO]/.test(t.useCode)) add("lot");
    else add("rural");
    if (!t.improved) add("bare");
  }
  if(p.landFacts?.region==="outside") add("outside");
  const hits = p.tracts.filter(t => (t.tractAcres??t.acres)>=5 && (t.tractAcres??t.acres)<=50 && !t.improved);
  if(hits.length) { add("ownersBare5to50"); add("tractsBare5to50",hits.length); }
`);
console.log("Midland index", JSON.stringify(owners));
const parcels = scan('ctx.db.query("parcels").withIndex("by_county_and_address_key", q=>q.eq("county","Midland"))', 4000, `
  if (p.retiredAt) { add("retired"); continue; }
  add("active");
  if (p.rollAt) add("onRoll");
  if(!/^[CDEO][0-9]?$/.test(p.useCode)) continue;
  add("code"+p.useCode);
  if (/^C/.test(p.useCode)) {
    add("classC");
    add("classCAccounts", p.accounts?.length || 1);
  }
  if(p.buildings?.some(b=>["RES","RES2","MH","COMM","OFC","WHSE"].includes(b))) {add("codedBuilding"); continue;}
  add("land");
  if (!p.ownerKey) add("unfiled");
  const size = p.tractAcres??p.acres;
  if (!size) add("missingSize");
  if (p.tractAcres && p.tractAcres!==p.acres) add("shared");
  if (p.buildingValueCents || p.buildings?.length || p.useCode==="D2") { add("otherImprovement"); continue; }
  add("bare");
  if(size>=5 && size<=50) {
    add("bare5to50");
    if (!(p.acres>=5 && p.acres<=50)) add("newlyInRangeByTract");
  } else if (p.acres>=5 && p.acres<=50) add("outOfRangeByTract");
`);
console.log("Midland parcels", JSON.stringify(parcels));
const after = state();
assert.equal(before.rebuilding, false, "A new rebuild started before the audit");
assert.deepEqual(after, before, "Midland sources changed during the audit");
assert.equal(before["midland-owners"].fetched, parcels.active, "Owner grouping used a different parcel count");

const counts = {};
for (const view of ["all", "lot", "rural", "bare", "bare5to50", "outside"]) {
  const result = run("outreach:landCoverage", JSON.stringify({view}));
  console.log("Midland list", JSON.stringify(result));
  assert.ok(result.complete, "Expected a full page without truncation for " + view);
  counts[view] = result;
}
assert.equal(counts.all.owners, owners.owners);
if (!owners.noTractIndex) {
  assert.equal(owners.legacy ?? 0, 0);
  assert.equal(counts.all.parcels, owners.indexedTracts);
  assert.equal(counts.bare5to50.owners, owners.ownersBare5to50);
  assert.equal(counts.bare5to50.parcels, owners.tractsBare5to50);
  assert.equal(counts.outside.owners, owners.outside);
  for (const view of ["lot","rural","bare"]) assert.equal(counts[view].parcels, owners[view]);
}
assert.equal(counts.lot.parcels + counts.rural.parcels, counts.all.parcels);
assert.ok(counts.all.parcels <= parcels.land && counts.bare5to50.parcels <= parcels.bare5to50);
