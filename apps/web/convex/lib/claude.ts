// One call to Claude, as the office line and Outreach's interpreter make
// it: a plain fetch, the current Opus, and the server-side fallback so a
// declined request is re-run on another model inside the same call.

import { timedFetch } from "./skipTrace";

export const MODEL = "claude-opus-5-5";
/** How long one call may take, web searches included, before it counts as no answer; Convex stops the whole action at ten minutes. */
export const CLAUDE_TIMEOUT_MS = 150_000;

type Usage = { input_tokens?: number; output_tokens?: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number;
  server_tool_use?: { web_search_requests?: number } };
/** What a reply on MODEL cost, in millionths of a dollar: $4 in, $5 cache write, $0.20 cache read and $20 out per million tokens, $10 per 1,000 searches. */
export const priceOf = (u: Usage) => Math.round((u.input_tokens ?? 0) * 4 + (u.cache_creation_input_tokens ?? 0) * 5 +
  (u.cache_read_input_tokens ?? 0) * 0.2 + (u.output_tokens ?? 0) * 20 + (u.server_tool_use?.web_search_requests ?? 0) * 10_000);

export type Block = { type: string; [key: string]: unknown };

export async function callClaude(body: Record<string, unknown>): Promise<{ content: Block[]; stop_reason: string; micros?: number }> {
  // One clock over headers and body: a stalled answer fails the call instead of holding the action.
  const res = await timedFetch(fetch, CLAUDE_TIMEOUT_MS)("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": process.env.ANTHROPIC_API_KEY!,
      "anthropic-version": "2023-06-01",
      // If the model declines, the same request is re-run on a fallback model.
      "anthropic-beta": "server-side-fallback-2026-07-01",
    },
    body: JSON.stringify({ model: MODEL, fallbacks: "default", ...body }),
  });
  const data = (await res.json().catch(() => ({}))) as { content?: Block[]; stop_reason?: string; usage?: Usage; error?: { message?: string } };
  if (!res.ok) throw new Error(data.error?.message ?? `Claude ${res.status}`);
  return { content: data.content ?? [], stop_reason: data.stop_reason ?? "end_turn", ...(data.usage && { micros: priceOf(data.usage) }) };
}
