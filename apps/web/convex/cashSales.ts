// Cash sales: homes whose last purchase was cash, and the agents who represented those buyers, to bring off-market
// homes to. Staff only. The homes come from a paid BatchData search that only the owner starts, one capped page at a
// time; staff read each buyer's agent off the sold home's page and enter it here, and it's checked against the
// state's license records. Rules: lib/cashSales.ts.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalMutation, mutation, query } from "./_generated/server";
import { ask } from "./batchParcels";
import { fail, isSuperAdmin, nowIso, requireStaff, requireSuperAdmin } from "./lib/access";
import { searchResults } from "./lib/batchProperty";
import { CASH_COUNTIES, LOOK_BACK_DAYS, MAX_TAKE, agentName, cashSale, cashSearchBody, lastNames, rankAgents, rankBuyers, sameAgent, whyAgent, whyBuyer } from "./lib/cashSales";
import { displayName } from "./lib/outreach";
import { isCompanyOwner } from "./lib/parcels";
import { addRows, foundOnLicense, requirePro, roomFor, type ListRow } from "./outreach";

const county = v.union(v.literal("Midland"), v.literal("Ector"));
/** The most sales the page reads, newest first. */
const SHOWN = 1000;
/** A search that hasn't answered by now never will. */
const STUCK_MS = 10 * 60 * 1000;
/** How long after a sale its deed can still turn up. */
const LATE_DAYS = 30;
const DAY_MS = 86_400_000;
/** The counties whose license holders are read (realtors.ts): an agent may be licensed in one and sell in the next. */
const LICENSED_IN = ["Midland", "Ector", "Lubbock", "Taylor"];

const running = (p: Doc<"cashSalePulls"> | null) => p?.status === "running" && Date.now() - Date.parse(p.at) < STUCK_MS;

export const overview = query({
  args: { county },
  handler: async (ctx, { county }) => {
    const user = await requireStaff(ctx);
    const rows = await ctx.db.query("cashSales").withIndex("by_county_and_sold", (q) => q.eq("county", county)).order("desc").take(SHOWN);
    const pull = await ctx.db.query("cashSalePulls").withIndex("by_county", (q) => q.eq("county", county)).order("desc").first();
    const buyers = rankBuyers(rows);
    const homes = new Map(buyers.map((b) => [b.key, b.homes]));
    return {
      canSearch: isSuperAdmin(user),
      search: pull && { status: running(pull) ? ("running" as const) : pull.status === "running" ? ("failed" as const) : pull.status, returned: pull.returned, added: pull.added, found: pull.found, error: pull.error ?? (pull.status === "running" && !running(pull) ? "It never answered." : undefined), at: pull.at },
      // Repeat buyers' homes first: their agents are the ones to know. Then the newest.
      sales: rows
        .map((s) => ({ id: s._id, address: s.address, city: s.city, zip: s.zip, soldOn: s.soldOn, buyer: displayName(s.buyer), buyerHomes: homes.get(s.buyerKey) ?? 1, agent: s.agent && { name: s.agent.name, licenseNumber: s.agent.licenseNumber, brokerage: s.agent.brokerage } }))
        .sort((a, b) => b.buyerHomes - a.buyerHomes || b.soldOn.localeCompare(a.soldOn)),
      agents: rankAgents(rows),
      buyers: buyers.slice(0, 100).map((b) => ({ ...b, buyer: displayName(b.buyer) })),
      buyerCount: buyers.length,
    };
  },
});

/** The next page of a county's cash sales. Paid: BatchData bills for each home it returns, `take` at most. */
export const search = mutation({
  args: { county, take: v.number() },
  handler: async (ctx, { county, take }) => {
    const user = await requireSuperAdmin(ctx);
    if (!Number.isInteger(take) || take < 1 || take > MAX_TAKE) fail("INVALID", `Ask for 1 to ${MAX_TAKE} homes`);
    if (!process.env.BATCHDATA_API_KEY) fail("INVALID", "BatchData isn't connected yet, so nothing was searched or charged.");
    const pulls = await ctx.db.query("cashSalePulls").withIndex("by_county", (q) => q.eq("county", county)).order("desc").take(50);
    if (running(pulls[0] ?? null)) fail("INVALID", "A search is already running");
    // Carries on where the last answered search stopped. Once that window is read through, looks for what has sold
    // since it was opened, and the month before it: deeds take weeks to be recorded.
    const last = pulls.find((p) => p.status === "done");
    const read = last ? last.skip + (last.returned ?? 0) : 0;
    const more = last && (last.returned ?? 0) === last.take && (last.found === undefined || read < last.found);
    const opened = last && pulls.filter((p) => p.since === last.since).at(-1)!.at;
    const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
    const since = !last ? day(Date.now() - LOOK_BACK_DAYS * DAY_MS) : more ? last.since : day(Date.parse(opened!) - LATE_DAYS * DAY_MS);
    const skip = more ? read : 0;
    const id = await ctx.db.insert("cashSalePulls", { county, since, skip, take, status: "running", by: user._id, at: nowIso() });
    await ctx.scheduler.runAfter(0, internal.cashSales.run, { id, county, since, skip, take });
    return null;
  },
});

/** Asks once. Never retried by itself: a lost answer may already have been billed. */
export const run = internalAction({
  args: { id: v.id("cashSalePulls"), county, since: v.string(), skip: v.number(), take: v.number() },
  handler: async (ctx, { id, county, since, skip, take }) => {
    try {
      const answer = await ask(cashSearchBody(county, since, skip, take));
      if ("error" in answer) await ctx.runMutation(internal.cashSales.finish, { id, rows: [], returned: 0, error: answer.error });
      else {
        const { properties, found } = searchResults(answer.body);
        await ctx.runMutation(internal.cashSales.finish, { id, rows: properties.flatMap((p) => cashSale(p) ?? []), returned: properties.length, found });
      }
    } catch (e) {
      await ctx.runMutation(internal.cashSales.finish, { id, rows: [], returned: 0, error: e instanceof Error ? e.message : String(e) });
    }
    return null;
  },
});

const text = v.optional(v.string());
export const finish = internalMutation({
  args: {
    id: v.id("cashSalePulls"),
    rows: v.array(v.object({ homeId: v.string(), address: v.string(), city: text, zip: text, soldOn: v.string(), buyer: v.string(), buyerKey: v.string(), mailing: v.object({ address: text, city: text, state: text, zip: text }) })),
    returned: v.number(),
    found: v.optional(v.number()),
    error: text,
  },
  handler: async (ctx, { id, rows, returned, found, error }) => {
    const pull = await ctx.db.get(id);
    if (!pull || pull.status !== "running") return null;
    let added = 0;
    for (const row of rows) {
      const here = await ctx.db.query("cashSales").withIndex("by_home", (q) => q.eq("homeId", row.homeId)).unique();
      if (!here) {
        await ctx.db.insert("cashSales", { county: pull.county, ...row, importedAt: nowIso() });
        added++;
      }
      // Sold again since: a new buyer, whose agent isn't known.
      else if (row.soldOn > here.soldOn) await ctx.db.patch(here._id, { ...row, agent: undefined, importedAt: nowIso() });
    }
    await ctx.db.patch(id, { status: error ? "failed" : "done", returned, found, added, error });
    return null;
  },
});

/**
 * Who represented the buyer, as the sold home's page has it: "" when it names nobody, null to clear. A name that
 * could be more than one license holder isn't saved: the choices come back, to be sent again with the one picked or
 * with `unlicensed` for none of them.
 */
export const setAgent = mutation({
  args: { id: v.id("cashSales"), name: v.union(v.string(), v.null()), licenseNumber: text, unlicensed: v.optional(v.boolean()) },
  handler: async (ctx, { id, name: typed, licenseNumber, unlicensed }) => {
    const user = await requireStaff(ctx);
    if (!(await ctx.db.get(id))) fail("NOT_FOUND", "That sale isn't here any more");
    const done = { options: [] as Array<{ licenseNumber: string; name: string; brokerage?: string }> };
    const name = typed?.replace(/\s+/g, " ").trim();
    const mark = { by: user._id, at: nowIso() };
    if (!name) {
      await ctx.db.patch(id, { agent: name === undefined ? undefined : { name: "", ...mark } });
      return done;
    }
    if (name.length > 100 || !lastNames(name).length) fail("INVALID", "Enter the agent's first and last name");
    const near: Array<{ r: Doc<"realtors">; sure: "same" | "maybe" }> = [];
    if (!unlicensed)
      for (const place of LICENSED_IN)
        for (const last of lastNames(name))
          for (const r of await ctx.db.query("realtors").withIndex("by_county_and_last", (q) => q.eq("county", place).eq("last", last)).take(200)) {
            const sure = r.type !== "brokerage" && sameAgent(name, r);
            if (sure) near.push({ r, sure });
          }
    const same = near.filter((n) => n.sure === "same");
    const pick = licenseNumber ? near.find((n) => n.r.licenseNumber === licenseNumber) : same.length === 1 ? same[0] : undefined;
    if (licenseNumber && !pick) fail("INVALID", "That license doesn't match the name");
    if (!pick && near.length) return { options: (same.length ? same : near).slice(0, 8).map(({ r }) => ({ licenseNumber: r.licenseNumber, name: agentName(r), brokerage: r.brokerage && displayName(r.brokerage.name) })) };
    await ctx.db.patch(id, { agent: { ...(pick ? { name: agentName(pick.r), licenseNumber: pick.r.licenseNumber, brokerage: pick.r.brokerage && displayName(pick.r.brokerage.name) } : { name }), ...mark } });
    return done;
  },
});

/**
 * The licensed agents, or the buyers, as an Outreach list in the open company, so their phones and emails can be
 * looked up like anyone's. Again adds who is new and brings each count up to date. Looks nobody up and sends nothing.
 */
export const makeList = mutation({
  args: { organizationId: v.id("organizations"), county, of: v.union(v.literal("agents"), v.literal("buyers")) },
  handler: async (ctx, { organizationId, county, of }): Promise<{ listId: Id<"outreachLists">; added: number; count: number }> => {
    await requireStaff(ctx);
    const { user } = await requirePro(ctx, organizationId);
    const sales = await ctx.db.query("cashSales").withIndex("by_county_and_sold", (q) => q.eq("county", county)).order("desc").take(SHOWN);
    const rows: ListRow[] = [];
    if (of === "agents") {
      for (const a of rankAgents(sales)) {
        // Checked again now: a license can lapse after the agent was entered.
        const r = a.licenseNumber && (await ctx.db.query("realtors").withIndex("by_license", (q) => q.eq("licenseNumber", a.licenseNumber!)).unique());
        if (!r || r.type === "brokerage") continue;
        const name = agentName(r);
        rows.push({
          key: `realtor:${r.licenseNumber}`,
          name,
          company: r.brokerage && displayName(r.brokerage.name),
          mailing: { city: r.county === "Ector" ? "Odessa" : r.county === "Taylor" ? "Abilene" : r.county, state: "TX" },
          properties: 0,
          totalValueCents: 0,
          why: whyAgent(a),
          found: foundOnLicense({ name, license: { number: r.licenseNumber, type: r.type, supervisor: r.supervisor } }),
        });
      }
    } else {
      const latest = new Map([...sales].reverse().map((s) => [s.buyerKey, s]));
      for (const b of rankBuyers(sales)) {
        const name = displayName(b.buyer);
        rows.push({ key: b.key, name, ...(isCompanyOwner(b.buyer) ? { company: name } : {}), mailing: latest.get(b.key)!.mailing, properties: b.homes, totalValueCents: 0, why: whyBuyer(b) });
      }
    }
    if (!rows.length) fail("INVALID", of === "agents" ? "No licensed agents yet. Enter who represented a buyer first." : "No cash sales yet.");
    const who = of === "agents" ? ("realtor" as const) : ("custom" as const);
    const lists = await ctx.db.query("outreachLists").withIndex("by_organization", (q) => q.eq("organizationId", organizationId)).collect();
    const here = lists.find((l) => l.cashSales === of && l.definition.county === county && !l.removing);
    await roomFor(ctx, organizationId, rows.length - (here?.rowCount ?? 0));
    const now = nowIso();
    const listId =
      here?._id ??
      (await ctx.db.insert("outreachLists", {
        organizationId,
        cashSales: of,
        title: of === "agents" ? `Agents with cash buyers, ${CASH_COUNTIES[county]}` : `Cash buyers, ${CASH_COUNTIES[county]}`,
        definition: { county, who },
        rowCount: 0,
        total: 0,
        done: 0,
        truncated: false,
        createdBy: user._id,
        createdAt: now,
      }));
    const joined = { count: 0 };
    await addRows(ctx, organizationId, listId, who, rows, now, { joined });
    for (const row of rows) {
      const c = await ctx.db.query("outreachContacts").withIndex("by_organization_and_key", (q) => q.eq("organizationId", organizationId).eq("key", row.key)).unique();
      if (c && c.listIds.length === 1 && c.listIds[0] === listId && c.why !== row.why) await ctx.db.patch(c._id, { why: row.why, updatedAt: now });
    }
    const count = (here?.rowCount ?? 0) + joined.count;
    await ctx.db.patch(listId, { rowCount: count, total: count });
    return { listId, added: joined.count, count };
  },
});
