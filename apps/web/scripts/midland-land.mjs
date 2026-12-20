// Read-only Midland inventory. Convex returns aggregate numbers and pagination
// cursors only. Never query customers' saved lists or contact information.
import { spawnSync } from "node:child_process";

function read(source) {
  const key = process.env.CONVEX_DEPLOY_KEY?.replace(/%7c/gi, "|");
  if (!key) throw new Error("Missing Convex deployment key");
  const result = spawnSync("npx", ["--no-install", "convex", "run", "--inline-query", source], {
    env: { ...process.env, CONVEX_DEPLOY_KEY: key }, encoding: "utf8", timeout: 60000,
  });
  if (result.status !== 0) {
    const msg = result.stderr?.replaceAll(key, "***").replaceAll(key.slice(key.indexOf("|") + 1), "***");
    throw new Error("Read-only Convex inventory failed. " + (msg || result.status).toString().slice(0, 600));
  }
  return JSON.parse(result.stdout);
}

const state = () => read(`
  const sources = {};
  for (const source of ["midland-district-roll", "midland-owners"]) {
    const s = await ctx.db.query("permitSources").withIndex("by_source", q => q.eq("source",source)).unique();
    if (!s) continue;
    const {syncedAt, fetched, added, updated, fieldsVersion, facetCounts: f} = s;
    sources[source] = {syncedAt, fetched, added, updated, fieldsVersion, error: !!s.error,
      rollVersion: s.lastAppliedAt?.match(/^v[0-9]+/)?.[0], land: f?.land, lot: f?.lot, rural: f?.rural};
  }
  return sources;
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

const before = state();
console.log("Midland sources", JSON.stringify(before));
const owners = scan('ctx.db.query("ownerFacets").withIndex("by_facet_and_sort", q=>q.eq("county","Midland").eq("facet","land"))', 3500, `
  add("owners");
  if (!p.tracts) { add("noTractIndex"); continue; }
  add("indexedTracts",p.tracts.length);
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
  if(p.buildings?.some(b=>["RES","RES2","MH","COMM","OFC","WHSE"].includes(b))) {add("codedBuilding"); continue;}
  add("land");
  if (!p.ownerKey) add("unfiled");
  const size = p.tractAcres??p.acres;
  if (!size) add("missingSize");
  if (p.tractAcres && p.tractAcres!==p.acres) add("shared");
  if (p.buildingValueCents || p.buildings?.length || p.useCode==="D2") { add("otherImprovement"); continue; }
  add("bare");
  if(size>=5 && size<=50) add("bare5to50");
`);
console.log("Midland parcels", JSON.stringify(parcels));
const after = state();
if (JSON.stringify(before)!==JSON.stringify(after)) console.warn("Midland sources changed during scan", JSON.stringify(after));
