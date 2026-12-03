// "Find what's working" in Ops → Content: the most-viewed recent videos on a topic, from YouTube (its own API, a free
// key) and TikTok and Instagram (Apify's scrapers, paid per result). Results are kept so a search isn't paid twice,
// and any one can be saved as a video worth copying.
import { v } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import { action, internalMutation, internalQuery, mutation, query } from "../_generated/server";
import { fail, nowIso, requireStaff } from "../lib/access";
import { platformOf } from "../lib/content";
import { open as openSealed, seal } from "../lib/secretBox";
import { APIFY_SYNC, INSTAGRAM_ACTOR, TIKTOK_ACTOR, TREND_RESULTS, fromInstagram, fromTiktok, fromYoutube, igKeyword, tidy, viewsPerDay, type Trend } from "../lib/trends";

const platform = v.union(v.literal("youtube"), v.literal("tiktok"), v.literal("instagram"));
const YOUTUBE_API = "https://www.googleapis.com/youtube/v3";

const settingsRow = async (ctx: { db: { query: (t: "contentSettings") => { take: (n: number) => Promise<Doc<"contentSettings">[]> } } }) => (await ctx.db.query("contentSettings").take(1))[0] ?? null;

export const staffOnly = internalQuery({ args: {}, handler: async (ctx) => (await requireStaff(ctx), true) });

export const sealedKeys = internalQuery({
  args: {},
  handler: async (ctx) => {
    const s = await settingsRow(ctx);
    return { youtube: s?.youtubeKeyEnc ?? null, apify: s?.apifyKeyEnc ?? null };
  },
});

export const storeKey = internalMutation({
  args: { which: v.union(v.literal("youtube"), v.literal("apify")), enc: v.optional(v.string()), hint: v.optional(v.string()) },
  handler: async (ctx, { which, enc, hint }) => {
    const s = await settingsRow(ctx);
    const fields = which === "youtube" ? { youtubeKeyEnc: enc, youtubeKeyHint: enc ? hint : undefined } : { apifyKeyEnc: enc, apifyKeyHint: enc ? hint : undefined };
    if (s) await ctx.db.patch(s._id, { ...fields, updatedAt: nowIso() });
    else await ctx.db.insert("contentSettings", { showNumbers: false, ...fields, updatedAt: nowIso() });
  },
});

async function said(res: Response, who: string): Promise<unknown> {
  const text = await res.text();
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  if (!res.ok) {
    const b = (body ?? {}) as { error?: { message?: string } | string };
    const why = typeof b.error === "string" ? b.error : (b.error?.message ?? text.slice(0, 200));
    throw new Error(`${who} said ${res.status}: ${why}`);
  }
  return body;
}

/** Saves a key after one free check with its service (a wrong key is turned away with the service's reason). */
export const saveKey = action({
  args: { which: v.union(v.literal("youtube"), v.literal("apify")), key: v.string() },
  handler: async (ctx, { which, key }) => {
    await ctx.runQuery(internal.content.trends.staffOnly, {});
    const clean = key.trim();
    if (clean.length < 10 || /\s/.test(clean)) fail("INVALID", "That doesn't look like a key. Copy the whole key and paste it again.");
    try {
      if (which === "youtube") await said(await fetch(`${YOUTUBE_API}/videos?part=id&id=dQw4w9WgXcQ&key=${encodeURIComponent(clean)}`), "YouTube");
      else await said(await fetch("https://api.apify.com/v2/users/me", { headers: { Authorization: `Bearer ${clean}` } }), "Apify");
    } catch (e) {
      fail("INVALID", `${which === "youtube" ? "YouTube" : "Apify"} didn't accept that key. ${e instanceof Error ? e.message : ""}`.trim());
    }
    await ctx.runMutation(internal.content.trends.storeKey, { which, enc: await seal(clean), hint: clean.slice(-4) });
    return null;
  },
});

export const removeKey = mutation({
  args: { which: v.union(v.literal("youtube"), v.literal("apify")) },
  handler: async (ctx, { which }) => {
    await requireStaff(ctx);
    const s = await settingsRow(ctx);
    if (!s) return null;
    await ctx.db.patch(s._id, which === "youtube" ? { youtubeKeyEnc: undefined, youtubeKeyHint: undefined } : { apifyKeyEnc: undefined, apifyKeyHint: undefined });
    return null;
  },
});

async function youtube(key: string, topic: string, days: number): Promise<Trend[]> {
  const after = new Date(Date.now() - days * 86_400_000).toISOString();
  const q = new URLSearchParams({ part: "id", q: topic, type: "video", order: "viewCount", publishedAfter: after, maxResults: String(TREND_RESULTS), key });
  const found = (await said(await fetch(`${YOUTUBE_API}/search?${q}`), "YouTube")) as { items?: Array<{ id?: { videoId?: string } }> };
  const ids = (found.items ?? []).map((i) => i.id?.videoId).filter((x): x is string => Boolean(x));
  if (!ids.length) return [];
  const detail = (await said(await fetch(`${YOUTUBE_API}/videos?${new URLSearchParams({ part: "snippet,statistics", id: ids.join(","), key })}`), "YouTube")) as { items?: unknown[] };
  return fromYoutube(detail.items ?? []);
}

async function apify(token: string, actor: string, input: Record<string, unknown>, who: string): Promise<unknown[]> {
  const res = await fetch(`${APIFY_SYNC}/${actor}/run-sync-get-dataset-items?timeout=240`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  const items = await said(res, who);
  return Array.isArray(items) ? items : [];
}

/** One search: each chosen platform asked once, the results kept, and why any platform came back empty said plainly. */
export const search = action({
  args: { topic: v.string(), platforms: v.array(platform), days: v.optional(v.number()) },
  handler: async (ctx, { topic, platforms, days = 30 }): Promise<{ found: number; problems: string[] }> => {
    await ctx.runQuery(internal.content.trends.staffOnly, {});
    const clean = topic.trim().replace(/\s+/g, " ").slice(0, 80);
    if (!clean) fail("INVALID", "Type a topic to search");
    if (!platforms.length) fail("INVALID", "Pick at least one platform");
    const sealed = await ctx.runQuery(internal.content.trends.sealedKeys, {});
    const youtubeKey = process.env.YOUTUBE_API_KEY || (sealed.youtube ? await openSealed(sealed.youtube) : undefined);
    const apifyKey = process.env.APIFY_TOKEN || (sealed.apify ? await openSealed(sealed.apify) : undefined);
    const problems: string[] = [];
    const found: Trend[] = [];
    for (const p of [...new Set(platforms)]) {
      try {
        if (p === "youtube") {
          if (!youtubeKey) throw new Error("No YouTube key: add it below");
          found.push(...(await youtube(youtubeKey, clean, days)));
        } else if (p === "tiktok") {
          if (!apifyKey) throw new Error("No Apify key: add it below");
          found.push(...fromTiktok(await apify(apifyKey, TIKTOK_ACTOR, { searchQueries: [clean], resultsPerPage: TREND_RESULTS }, "Apify (TikTok)")));
        } else {
          if (!apifyKey) throw new Error("No Apify key: add it below");
          found.push(...fromInstagram(await apify(apifyKey, INSTAGRAM_ACTOR, { hashtags: [igKeyword(clean)], keywordSearch: true, resultsLimit: TREND_RESULTS }, "Apify (Instagram)")));
        }
      } catch (e) {
        problems.push(`${p === "youtube" ? "YouTube" : p === "tiktok" ? "TikTok" : "Instagram"}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    const kept = tidy(found, days);
    await ctx.runMutation(internal.content.trends.keep, { topic: clean.toLowerCase(), trends: kept });
    return { found: kept.length, problems };
  },
});

export const keep = internalMutation({
  args: {
    topic: v.string(),
    trends: v.array(v.object({ platform, url: v.string(), creator: v.optional(v.string()), views: v.number(), likes: v.optional(v.number()), postedAt: v.optional(v.string()), hook: v.string() })),
  },
  handler: async (ctx, { topic, trends }) => {
    const now = nowIso();
    for (const t of trends) {
      const seen = await ctx.db.query("contentTrends").withIndex("by_url", (q) => q.eq("url", t.url)).first();
      if (seen) await ctx.db.patch(seen._id, { ...t, topic, foundAt: now });
      else await ctx.db.insert("contentTrends", { ...t, topic, foundAt: now });
    }
  },
});

/** The kept results: the topics searched, and the videos of the one asked for (the newest search's when none), most viewed first. */
export const list = query({
  args: { topic: v.optional(v.string()) },
  handler: async (ctx, { topic }) => {
    await requireStaff(ctx);
    const s = await settingsRow(ctx);
    const recent = await ctx.db.query("contentTrends").order("desc").take(600);
    const topics = [...new Set(recent.sort((a, b) => b.foundAt.localeCompare(a.foundAt)).map((r) => r.topic))].slice(0, 20);
    const shown = topic?.trim().toLowerCase() || topics[0];
    const rows = shown ? await ctx.db.query("contentTrends").withIndex("by_topic", (q) => q.eq("topic", shown)).take(300) : [];
    return {
      keys: {
        youtube: process.env.YOUTUBE_API_KEY ? { fromServer: true } : s?.youtubeKeyEnc ? { hint: s.youtubeKeyHint ?? "", fromServer: false } : null,
        apify: process.env.APIFY_TOKEN ? { fromServer: true } : s?.apifyKeyEnc ? { hint: s.apifyKeyHint ?? "", fromServer: false } : null,
      },
      topics,
      topic: shown ?? null,
      videos: rows
        .map((r) => ({ id: r._id, platform: r.platform, url: r.url, creator: r.creator ?? null, views: r.views, likes: r.likes ?? null, postedAt: r.postedAt ?? null, hook: r.hook, perDay: viewsPerDay(r) }))
        .sort((a, b) => b.views - a.views),
    };
  },
});

/** One found video saved as a video worth copying, its hook filled in. */
export const saveAsExample = mutation({
  args: { id: v.id("contentTrends") },
  handler: async (ctx, { id }) => {
    const me = await requireStaff(ctx);
    const t = await ctx.db.get(id);
    if (!t) fail("NOT_FOUND", "That video is gone from the results");
    const existing = (await ctx.db.query("contentExamples").take(500)).find((e) => e.url === t!.url);
    if (existing) return existing._id;
    return await ctx.db.insert("contentExamples", {
      url: t!.url,
      platform: platformOf(t!.url),
      hook: t!.hook || "(no caption)",
      why: `${t!.views.toLocaleString("en-US")} views${t!.creator ? ` · @${t!.creator}` : ""}`,
      addedBy: me._id,
      createdAt: nowIso(),
    });
  },
});
