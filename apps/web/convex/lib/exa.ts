// Default, keyless trial transport. No account, API key, OAuth, payment or fallback endpoint.
const endpoint = "https://mcp.exa.ai/mcp";
const versions = ["2025-11-25", "2025-06-18", "2025-03-26"];
const maxBytes = 256 * 1024;
const limitMessage = /rate[ _-]*limit|too many requests|quota exceeded|unauthori[sz]ed|(?:auth(?:entication|orization)?|api[ _-]?key|login|sign[ -]?in)[ _-]*(?:is )?required|requires? (?:an? )?(?:api key|authentication)|please (?:sign in|log in|authenticate)|\b(?:401|402|403|429)\b/i;
class Limited extends Error {}
type Page = { url: string; title: string; text: string; publishedDate?:string };
type RecordValue = Record<string, unknown>;
const record = (value: unknown): RecordValue => value && typeof value === "object" ? value as RecordValue : {};
const str = (value: unknown) => typeof value === "string" ? value.trim() : "";

// Streamable HTTP may keep the SSE connection open after the reply. Stop as
// soon as our request ID arrives, ignoring keepalives and notifications.
async function reply(response: Response, id: number): Promise<RecordValue> {
  if (!response.body || Number(response.headers.get("content-length")) > maxBytes) throw new Error();
  const sse = response.headers.get("content-type")?.includes("text/event-stream");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0, pending = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      bytes += value?.length ?? 0;
      if (bytes > maxBytes) throw new Error();
      pending += decoder.decode(value, { stream: !done });
      if (!done && !sse) continue;
      const events = sse ? pending.split(/\r?\n\r?\n/) : [pending];
      pending = done ? "" : events.pop()!;
      for (const event of events) {
        const body = sse ? event.split(/\r?\n/).filter((s) => s.startsWith("data:")).map((s) => s.slice(5)).join("\n") : event;
        if (!body.trim()) continue;
        const msg = record(JSON.parse(body));
        if (msg.error && limitMessage.test(JSON.stringify(msg.error))) throw new Limited();
        if (msg.id !== id) continue;
        if (msg.error || msg.jsonrpc !== "2.0") throw new Error();
        return record(msg.result);
      }
      if (done) throw new Error();
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
}

function pagesOf(result: RecordValue, separate = false): Page[] {
  const content = Array.isArray(result.content) ? result.content.map((c) => str(record(c).text)).join("\n") : "";
  const structured = record(result.structuredContent);
  const failed = result.isError || result.error || structured.error;
  if ((failed || (!Array.isArray(structured.results) && !/^Title:/m.test(content))) && limitMessage.test(JSON.stringify(result))) throw new Limited();
  if (failed) return [];
  const pages: Page[] = [];
  const add = (url: string, title: string, text: string, publishedDate?:string) => {
    if (pages.length >= 4 || !text || url.length > 2048 || !URL.canParse(url)) return;
    const link = new URL(url);
    if (!/^https?:$/.test(link.protocol) || link.username || link.password || pages.some((p) => p.url === url)) return;
    pages.push({ url, title: title.slice(0, 300), text: text.slice(0, 4000), ...(publishedDate ? {publishedDate}: {}) });
  };
  const results = structured.results;
  if (Array.isArray(results)) {
    for (const item of results) {
      const { url, title, text, highlights, summary } = record(item);
      add(str(url), str(title), str(text) || (Array.isArray(highlights) ? highlights.map(str).join(separate ? "\n\n" : "\n").trim() : str(highlights)) || str(summary),str(record(item).publishedDate));
    }
  }
  if (!pages.length) {
    for (const entry of content.split(/(?=^Title:)/m)) {
      if (!entry.startsWith("Title:")) continue;
      const url = entry.match(/^URL:[ \t]*(\S+)/m)?.[1];
      const text = entry.match(/^(?:Text|Highlights|Summary|Snippet):([\s\S]*)/m)?.[1];
      if (url && text) add(url, str(entry.match(/^Title:(.*)/)?.[1]), text.trim());
    }
  }
  return pages;
}

export async function exaSearch(query: string, fetchFn = fetch, strict = false): Promise<{ pages: Page[]; limited?: boolean }> {
  query = query.trim();
  if (!query || query.length > 512) return { pages: [] };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  const headers: Record<string, string> = { Accept: "application/json, text/event-stream", "Content-Type": "application/json" };
  const send = async (method: string, id?: number, params?: RecordValue) => {
    const res = await fetchFn(endpoint, {
      method: "POST", headers: { ...headers }, signal: controller.signal, credentials: "omit", redirect: "error",
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    });
    if ([401, 402, 403, 429].includes(res.status) || res.headers.has("www-authenticate")) throw new Limited();
    if (!res.ok) throw new Error();
    if (method === "initialize") {
      const session = res.headers.get("mcp-session-id");
      if (session) headers["Mcp-Session-Id"] = session;
    }
    if (!id) {
      void res.body?.cancel().catch(() => {});
      return {};
    }
    return reply(res, id);
  };
  try {
    const hello = await send("initialize", 1, { protocolVersion: versions[0], capabilities: {}, clientInfo: { name: "webb-leads", version: "1" } });
    const version = str(hello.protocolVersion);
    if (!versions.includes(version)) throw new Error();
    headers["MCP-Protocol-Version"] = version;
    await send("notifications/initialized");
    const { tools } = await send("tools/list", 2, {});
    const name = "web_search_exa";
    const tool = Array.isArray(tools) && tools.find((t) => record(t).name === name);
    if (!tool) throw new Error();
    const props = record(record(tool.inputSchema).properties);
    const args = { query, numResults: 4, ...(props.objective ? { objective: "Find relevant public sources." } : {}) };
    const result = await send("tools/call", 3, { name, arguments: args });
    const pages = pagesOf(result, strict);
    if (strict && (result.isError || result.error || record(result.structuredContent).error)) throw new Error();
    return { pages };
  } catch (err) {
    if (strict && !(err instanceof Limited)) throw new Error("Search unavailable");
    return err instanceof Limited ? { pages: [], limited: true } : { pages: [] };
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

// Dedicated Starter credentials only. No Agent, summaries, enrichment or extra pages.
export async function liteSearch(query: string, key: string, request = fetch) {
  const answer = await keyedSearch(query, key, request);
  return typeof answer === "string" ? answer : answer.micros > LITE_MICROS ? "configuration" : answer.pages;
}

/** Exa's price for one Lite search, used when a reply does not state its own. */
export const LITE_MICROS = 4_000;
/** One Lite search on an account, with what Exa says it cost. */
export async function keyedSearch(query: string, key: string, request = fetch) {
  const res = await request("https://api.exa.ai/search", {
    method: "POST", redirect: "error", credentials: "omit", signal: AbortSignal.timeout(12_000),
    headers: { "Content-Type": "application/json", "x-api-key": key },
    body: JSON.stringify({ query, type: "lite", numResults: 4, contents: { highlights: { maxCharacters: 2400 } } }),
  });
  if (res.status === 402) return "exhausted";
  if (res.status === 429) return "limited";
  if ([400, 401, 403].includes(res.status)) return "configuration";
  if (!res.ok || res.redirected || Number(res.headers.get("content-length")) > maxBytes) throw new Error();
  const data = record(await res.json());
  if (!Array.isArray(data.results) || data.error) throw new Error();
  const total = Number(record(data.costDollars).total);
  const micros = Number.isFinite(total) && total >= 0 ? Math.round(total * 1_000_000) : LITE_MICROS;
  return { pages: pagesOf({ structuredContent: data }, true), micros };
}
