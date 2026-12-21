import { expect, it, vi } from "vitest";
import { exaSearch } from "./lib/exa";

const rpc = (id: number, result: unknown) => ({ jsonrpc: "2.0", id, result });
const tool = { name: "web_search_exa", inputSchema: { properties: { query: {}, numResults: {}, objective: {} } } };
const handshake = (tools = [tool]) => vi.fn<typeof fetch>()
  .mockResolvedValueOnce(Response.json(rpc(1, { protocolVersion: "2025-06-18" }), { headers: { "mcp-session-id": "example" } }))
  .mockResolvedValueOnce(new Response(null, { status: 202 }))
  .mockResolvedValueOnce(Response.json(rpc(2, { tools })));

it("uses the advertised keyless search once, bounds structured results and never follows links", async () => {
  const results = [
    { url: "javascript:bad()", text: "not a page" },
    { url: "https://me:pass@test.example", text: "credentials" },
    { url: "https://first.example", title: "One", highlights: ["one", "two"] },
    ...Array.from({ length: 7 }, (_, i) => ({ url: `https://test.example/${i}`, title: "Result", text: "x".repeat(6000) })),
  ];
  const request = handshake().mockResolvedValueOnce(Response.json(rpc(3, { structuredContent: { results } })));
  const { pages } = await exaSearch("  example  ", request);
  expect(pages).toHaveLength(4);
  expect(pages[0]).toEqual({ url: "https://first.example", title: "One", text: "one\ntwo" });
  expect(pages[1].text).toHaveLength(4000);
  const messages = request.mock.calls.map(([url, init], i) => {
    expect(url).toBe("https://mcp.exa.ai/mcp");
    expect(init).toMatchObject({ method: "POST", credentials: "omit", redirect: "error" });
    expect(Object.keys(init!.headers!).map((h) => h.toLowerCase()).sort()).toEqual(i
      ? ["accept", "content-type", "mcp-protocol-version", "mcp-session-id"] : ["accept", "content-type"]);
    if (i) expect(init!.headers).toMatchObject({ "Mcp-Session-Id": "example", "MCP-Protocol-Version": "2025-06-18" });
    return JSON.parse(String(init?.body));
  });
  expect(messages.map((m) => m.method)).toEqual(["initialize", "notifications/initialized", "tools/list", "tools/call"]);
  expect(messages[3].params).toEqual({ name: "web_search_exa", arguments: { query: "example", numResults: 4, objective: expect.any(String) } });
});

it("reads Exa text from split SSE frames and stops on the matching reply without waiting for EOF", async () => {
  const text = "Title: A\nURL: https://a.example\nPublished: N/A\nAuthor: N/A\nHighlights:\nFirst\n\nTitle: B\nURL: http://b.example\nText: Second";
  const message = JSON.stringify(rpc(3, { content: [{ type: "text", text }] }));
  const stream = new ReadableStream({
    start(c) {
      const encoder = new TextEncoder();
      c.enqueue(encoder.encode(': ping\r\n\r\ndata: {"method":"notifications/progress"}\r\n\r\nevent: message\r\ndata: ' + message.slice(0, 25)));
      c.enqueue(encoder.encode(message.slice(25) + "\r\n\r\n"));
    },
  });
  const request = handshake().mockResolvedValueOnce(new Response(stream, { headers: { "content-type": "text/event-stream" } }));
  expect(await exaSearch("test", request)).toEqual({ pages: [
    { url: "https://a.example", title: "A", text: "First" }, { url: "http://b.example", title: "B", text: "Second" },
  ] });
});

it.each([401, 402, 403, 429, 503])("stops at HTTP %i without retry or fallback", async (status) => {
  const request = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(null, { status }));
  expect(await exaSearch("test", request)).toEqual(status === 503 ? { pages: [] } : { pages: [], limited: true });
  expect(request).toHaveBeenCalledTimes(1);
});

it.each([
  rpc(3, { content: [{ type: "text", text: "You have hit the free rate limit." }] }),
  rpc(3, { isError: true, content: [{ type: "text", text: "Authentication required" }] }),
  rpc(3, { structuredContent: { error: "RATE_LIMIT_EXCEEDED" } }),
  { id: 3, jsonrpc: "2.0", error: { code: -32001, message: "API_KEY_REQUIRED" } },
])("flags a limit inside an HTTP 200 response %#", async (body) => {
  const request = handshake().mockResolvedValueOnce(Response.json(body));
  expect(await exaSearch("test", request)).toEqual({ pages: [], limited: true });
  expect(request).toHaveBeenCalledTimes(4);
});

it("ignores unlisted tools, malformed, oversized and mismatched replies", async () => {
  const request = handshake([{ ...tool, name: "agent_run" }]);
  expect(await exaSearch("test", request)).toEqual({ pages: [] });
  expect(request).toHaveBeenCalledTimes(3);
  const result = { structuredContent: { results: [{ url: "https://test.example", text: "example" }] } };
  for (const response of [new Response("not json"), Response.json(rpc(3, { ...result, extra: "x".repeat(270_000) })), Response.json(rpc(42, result))]) {
    expect(await exaSearch("test", handshake().mockResolvedValueOnce(response))).toEqual({ pages: [] });
  }
});

it("aborts a stalled search and never retries", async () => {
  vi.useFakeTimers();
  try {
    const request = handshake().mockImplementationOnce((_, init) => new Promise((_, reject) => {
      init!.signal!.addEventListener("abort", () => reject(new Error("timeout")));
    }));
    const pending = exaSearch("test", request);
    await vi.advanceTimersByTimeAsync(12_001);
    expect(await pending).toEqual({ pages: [] });
    expect(request).toHaveBeenCalledTimes(4);
  } finally {
    vi.useRealTimers();
  }
});
