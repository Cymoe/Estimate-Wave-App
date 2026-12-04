import { afterEach, describe, expect, test, vi } from "vitest";
import { api } from "../_generated/api";
import { setup, signUp } from "../test.setup";
import { fromInstagram, fromTiktok, fromYoutube, hookOf, tidy, viewsPerDay } from "../lib/trends";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const NOW = Date.parse("2026-12-03T12:00:00.000Z");
const daysAgo = (n: number) => new Date(NOW - n * 86_400_000).toISOString();

describe("the services' answers", () => {
  test("TikTok, Instagram and YouTube items read into one shape; errors and items without a count are left out", () => {
    expect(
      fromTiktok([
        { webVideoUrl: "https://www.tiktok.com/@a/video/1", playCount: 120000, diggCount: 9000, text: "I let AI answer my leads for a week\n#contractor #ai", createTimeISO: daysAgo(3), authorMeta: { name: "a" } },
        { error: "not found", errorCode: "SEARCH_QUERY_NOT_FOUND" },
        { webVideoUrl: "https://www.tiktok.com/@b/video/2", text: "no count" },
      ]),
    ).toEqual([{ platform: "tiktok", url: "https://www.tiktok.com/@a/video/1", creator: "a", views: 120000, likes: 9000, postedAt: daysAgo(3), hook: "I let AI answer my leads for a week" }]);
    expect(
      fromInstagram([
        { url: "https://www.instagram.com/reel/x/", videoPlayCount: 50000, likesCount: -1, caption: "Painters: stop doing this #painting", timestamp: daysAgo(2), ownerUsername: "pro" },
        { url: "https://www.instagram.com/p/photo/", type: "Image", likesCount: 30 },
      ]),
    ).toEqual([{ platform: "instagram", url: "https://www.instagram.com/reel/x/", creator: "pro", views: 50000, likes: undefined, postedAt: daysAgo(2), hook: "Painters: stop doing this" }]);
    expect(fromYoutube([{ id: "abc", snippet: { title: "How I book 20 estimates a week", channelTitle: "Chan", publishedAt: daysAgo(10) }, statistics: { viewCount: "88000", likeCount: "1200" } }])).toEqual([
      { platform: "youtube", url: "https://www.youtube.com/watch?v=abc", creator: "Chan", views: 88000, likes: 1200, postedAt: daysAgo(10), hook: "How I book 20 estimates a week" },
    ]);
    expect(hookOf("\n\n  First line here #tag #two\nsecond")).toBe("First line here");
  });

  test("only what's recent, each link once, most viewed first; views a day lifts a new video", () => {
    const t = (url: string, views: number, age: number) => ({ platform: "tiktok" as const, url, views, postedAt: daysAgo(age), hook: "" });
    expect(tidy([t("a", 10, 1), t("b", 500, 5), t("a", 10, 1), t("old", 9999, 60)], 30, NOW).map((x) => x.url)).toEqual(["b", "a"]);
    expect(viewsPerDay({ views: 1000, postedAt: daysAgo(10) }, NOW)).toBe(100);
    expect(viewsPerDay({ views: 1000, postedAt: daysAgo(0.2) }, NOW)).toBe(1000);
    expect(viewsPerDay({ views: 1000 }, NOW)).toBe(0);
  });
});

describe("Find what's working", () => {
  test("a search asks each platform with its key, keeps the results most viewed first, says what's missing, and one is saved as an example", async () => {
    const t = setup();
    const owner = await signUp(t, "owner@webbleads.example", { role: "super_admin" });
    const company = await signUp(t, "painter@elsewhere.example");
    // No keys yet: each platform says which key it needs, nothing is asked.
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    expect(await owner.as.action(api.content.trends.search, { topic: "AI for contractors", platforms: ["youtube", "tiktok"] })).toEqual({ found: 0, problems: ["YouTube: No YouTube key: add it below", "TikTok: No Apify key: add it below"] });
    expect(fetcher).not.toHaveBeenCalled();
    await expect(company.as.action(api.content.trends.search, { topic: "x", platforms: ["youtube"] })).rejects.toThrow();

    vi.stubEnv("YOUTUBE_API_KEY", "yt-key");
    vi.stubEnv("APIFY_TOKEN", "apify-token");
    const recent = new Date(Date.now() - 2 * 86_400_000).toISOString();
    const calls: Array<{ url: string; body?: string; auth?: string }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        calls.push({ url, body: typeof init?.body === "string" ? init.body : undefined, auth: (init?.headers as Record<string, string> | undefined)?.Authorization });
        if (url.includes("/youtube/v3/search")) return new Response(JSON.stringify({ items: [{ id: { videoId: "yt1" } }] }));
        if (url.includes("/youtube/v3/videos")) return new Response(JSON.stringify({ items: [{ id: "yt1", snippet: { title: "AI books my estimates", channelTitle: "Chan", publishedAt: recent }, statistics: { viewCount: "5000" } }] }));
        if (url.includes("clockworks~tiktok-scraper")) return new Response(JSON.stringify([{ webVideoUrl: "https://www.tiktok.com/@a/video/1", playCount: 90000, text: "My AI dispatcher", createTimeISO: recent, authorMeta: { name: "a" } }]));
        return new Response("not stubbed", { status: 500 });
      }),
    );
    expect(await owner.as.action(api.content.trends.search, { topic: "  AI for contractors ", platforms: ["youtube", "tiktok"] })).toEqual({ found: 2, problems: [] });
    expect(calls.find((c) => c.url.includes("/youtube/v3/search"))!.url).toContain("order=viewCount");
    const tiktok = calls.find((c) => c.url.includes("tiktok"))!;
    expect(tiktok.auth).toBe("Bearer apify-token");
    expect(JSON.parse(tiktok.body!)).toMatchObject({ searchQueries: ["AI for contractors"], resultsPerPage: 30 });
    const shown = await owner.as.query(api.content.trends.list, {});
    expect(shown.topics).toEqual(["ai for contractors"]);
    expect(shown.videos.map((x) => [x.platform, x.views, x.hook])).toEqual([["tiktok", 90000, "My AI dispatcher"], ["youtube", 5000, "AI books my estimates"]]);
    expect(shown.keys).toEqual({ youtube: { fromServer: true }, apify: { fromServer: true } });
    // Saved as a video worth copying, with its hook; twice is still one.
    const exampleId = await owner.as.mutation(api.content.trends.saveAsExample, { id: shown.videos[0].id });
    expect(await owner.as.mutation(api.content.trends.saveAsExample, { id: shown.videos[0].id })).toBe(exampleId);
    expect((await owner.as.query(api.content.ideas.list, {})).examples).toMatchObject([{ platform: "TikTok", hook: "My AI dispatcher", why: "90,000 views · @a" }]);
  });

  test("a key is checked with its service before it's kept, sealed, shown by its last four only", async () => {
    const t = setup();
    vi.stubEnv("MAILBOX_KEY", btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, i) => i + 1))));
    const owner = await signUp(t, "owner@webbleads.example", { role: "super_admin" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const auth = (init?.headers as Record<string, string> | undefined)?.Authorization;
        if (String(input).includes("api.apify.com/v2/users/me")) return auth === "Bearer good-apify-token" ? new Response(JSON.stringify({ data: { username: "x" } })) : new Response(JSON.stringify({ error: { message: "User was not found or authentication token is not valid" } }), { status: 401 });
        return new Response("{}", { status: 500 });
      }),
    );
    await expect(owner.as.action(api.content.trends.saveKey, { which: "apify", key: "bad-apify-token" })).rejects.toThrow("Apify didn't accept that key");
    await owner.as.action(api.content.trends.saveKey, { which: "apify", key: "good-apify-token" });
    const shown = await owner.as.query(api.content.trends.list, {});
    expect(shown.keys.apify).toEqual({ hint: "oken", fromServer: false });
    expect(JSON.stringify(shown)).not.toContain("good-apify-token");
    await owner.as.mutation(api.content.trends.removeKey, { which: "apify" });
    expect((await owner.as.query(api.content.trends.list, {})).keys.apify).toBeNull();
  });
});
