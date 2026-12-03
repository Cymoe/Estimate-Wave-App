// "Find what's working" (content/trends.ts): what YouTube's API and Apify's TikTok and Instagram scrapers answer,
// turned into one shape, kept apart so each can be tested on sample answers. Field names are the services' own
// (YouTube Data API v3; apify.com/clockworks/tiktok-scraper; apify.com/apify/instagram-hashtag-scraper).

export type TrendPlatform = "youtube" | "tiktok" | "instagram";

export interface Trend {
  platform: TrendPlatform;
  url: string;
  creator?: string;
  views: number;
  likes?: number;
  postedAt?: string;
  /** The first line of the caption or the title: what the video opens with. */
  hook: string;
}

export const APIFY_SYNC = "https://api.apify.com/v2/actors";
export const TIKTOK_ACTOR = "clockworks~tiktok-scraper";
export const INSTAGRAM_ACTOR = "apify~instagram-hashtag-scraper";
/** Results asked for per platform per search: enough to see what's working, a few cents each. */
export const TREND_RESULTS = 30;

const num = (x: unknown): number | undefined => (typeof x === "number" && Number.isFinite(x) && x >= 0 ? x : typeof x === "string" && /^\d+$/.test(x) ? Number(x) : undefined);
const str = (x: unknown): string | undefined => (typeof x === "string" && x.trim() ? x.trim() : undefined);
/** The first line, without hashtags trailing it, at most 160 characters. */
export const hookOf = (text: string | undefined) =>
  (text ?? "")
    .split(/\r?\n/)
    .map((l) => l.replace(/(\s*#[\p{L}\p{N}_]+)+\s*$/u, "").trim())
    .find(Boolean)
    ?.slice(0, 160) ?? "";

/** The TikTok scraper's dataset items. Error items (with "error") and items without a link or a play count are left out. */
export function fromTiktok(items: unknown[]): Trend[] {
  return items.flatMap((raw) => {
    const x = (raw ?? {}) as Record<string, unknown>;
    if (x.error) return [];
    const url = str(x.webVideoUrl);
    const views = num(x.playCount);
    if (!url || views === undefined) return [];
    const author = (x.authorMeta ?? {}) as Record<string, unknown>;
    const iso = str(x.createTimeISO) ?? (num(x.createTime) !== undefined ? new Date(num(x.createTime)! * 1000).toISOString() : undefined);
    return [{ platform: "tiktok" as const, url, creator: str(author.name) ?? str(x["authorMeta.name"]), views, likes: num(x.diggCount), postedAt: iso, hook: hookOf(str(x.text)) }];
  });
}

/** The Instagram scraper's items: reels only (a video with a play or view count); likes hidden (-1) are left blank. */
export function fromInstagram(items: unknown[]): Trend[] {
  return items.flatMap((raw) => {
    const x = (raw ?? {}) as Record<string, unknown>;
    if (x.error) return [];
    const url = str(x.url);
    const views = num(x.videoPlayCount) ?? num(x.igPlayCount) ?? num(x.videoViewCount);
    if (!url || views === undefined) return [];
    const likes = num(x.likesCount);
    return [{ platform: "instagram" as const, url, creator: str(x.ownerUsername), views, likes, postedAt: str(x.timestamp), hook: hookOf(str(x.caption)) }];
  });
}

/** YouTube: the search's video ids, then videos.list's items with their statistics and snippet. */
export function fromYoutube(videos: unknown[]): Trend[] {
  return videos.flatMap((raw) => {
    const x = (raw ?? {}) as { id?: unknown; snippet?: Record<string, unknown>; statistics?: Record<string, unknown> };
    const id = str(x.id);
    const views = num(x.statistics?.viewCount);
    if (!id || views === undefined) return [];
    return [{ platform: "youtube" as const, url: `https://www.youtube.com/watch?v=${id}`, creator: str(x.snippet?.channelTitle), views, likes: num(x.statistics?.likeCount), postedAt: str(x.snippet?.publishedAt), hook: hookOf(str(x.snippet?.title)) }];
  });
}

/** Views a day since it was posted (at least one day), so a new video doing well isn't buried under old ones. */
export function viewsPerDay(t: { views: number; postedAt?: string }, now = Date.now()): number {
  const at = t.postedAt ? Date.parse(t.postedAt) : NaN;
  if (!Number.isFinite(at)) return 0;
  return Math.round(t.views / Math.max(1, (now - at) / 86_400_000));
}

/** Only what was posted within the last `days`, each link once, most viewed first. */
export function tidy(trends: Trend[], days: number, now = Date.now()): Trend[] {
  const since = now - days * 86_400_000;
  const seen = new Set<string>();
  return trends
    .filter((t) => !t.postedAt || Date.parse(t.postedAt) >= since)
    .filter((t) => (seen.has(t.url) ? false : (seen.add(t.url), true)))
    .sort((a, b) => b.views - a.views);
}

/** A topic as Instagram's keyword search takes it: plain words, no #. */
export const igKeyword = (topic: string) => topic.replace(/#/g, "").trim();
