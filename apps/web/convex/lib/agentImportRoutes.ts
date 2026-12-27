import type { HttpRouter } from "convex/server";
import { internal } from "../_generated/api";
import { httpAction, type ActionCtx } from "../_generated/server";
import { sha256 } from "./oauth";
import { agentInputSchema, parseAgentPayload } from "./agentPayload";
import { containsImportKey } from "./smartImport";

// A separate, write-only import credential. Never route a call to the OAuth
// connector's registry or accept an account, trade or operation from the client.
const versions = ["2025-11-25", "2025-06-18", "2025-03-26"];
const tool = {
  name: "import_companies",
  title: "Import companies into Outreach",
  description: "Save up to 25 sourced businesses to the configured list. Fill missing fields only. Use a new batchId for new data and repeat the identical request for retries. Skipped row numbers start at 1. No calls, emails or paid lookups.",
  inputSchema: agentInputSchema,
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
};

const maxBytes = 128 * 1024;
const headers = { "cache-control": "no-store", "x-content-type-options": "nosniff" };
function json(data: unknown, status = 200, extra: Record<string, string> = {}) {
  return new Response(JSON.stringify(data), {
    status, headers: { ...headers, "content-type": "application/json; charset=utf-8", ...extra },
  });
}
const unauthorized = () => json({ ok: false, error: "unauthorized" }, 401, { "www-authenticate": 'Bearer realm="Webb Leads import"' });

async function readBody(request: Request) {
  if (!request.body) return "";
  if (Number(request.headers.get("content-length")) > maxBytes) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      size += value.byteLength;
      if (size > maxBytes) return null;
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
}

type ObjectValue = Record<string, unknown>;
const object = (v: unknown): v is ObjectValue => !!v && typeof v === "object" && !Array.isArray(v);
const only = (v: ObjectValue, allowed: string[]) => Object.keys(v).every(k => allowed.includes(k));
const rpcError = (id: number | string | null, code: number, message: string, status = 200) =>
  json({ jsonrpc: "2.0", id, error: { code, message } }, status);

async function handle(ctx: ActionCtx, request: Request, mcp: boolean): Promise<Response> {
  const url = new URL(request.url);
  const h = request.headers;
  const site = h.get("sec-fetch-site");
  if ((h.has("origin") && h.get("origin") !== url.origin) || (site && site !== "same-origin")) {
    return json({ ok: false, error: "forbidden" }, 403);
  }
  if (url.search) return json({ ok: false, error: "invalid" }, 400);
  const auth = h.get("authorization");
  if (auth !== null && h.has("x-webb-leads-key")) return unauthorized();
  const key = auth === null ? h.get("x-webb-leads-key") : /^Bearer +([^ ]+)$/i.exec(auth)?.[1];
  if (!key || !/^wli_[A-Za-z0-9_-]{43}$/.test(key)) return unauthorized();
  const digest = await sha256(key);
  if (!await ctx.runQuery(internal.agentImports.authorized, { digest })) return unauthorized();

  if (!/^application\/json(?:\s*;|$)/i.test(h.get("content-type") ?? "") ||
      (h.has("content-encoding") && h.get("content-encoding") !== "identity")) {
    return json({ ok: false, error: "json_required" }, 415);
  }
  const version = h.get("mcp-protocol-version");
  if (mcp && version !== null && !versions.includes(version)) return json({ ok: false, error: "unsupported_version" }, 400);
  const accept = h.get("accept");
  if (accept && !accept.split(",").some(item => /^(?:application\/(?:json|\*)|\*\/\*)(?:\s*;|$)/i.test(item.trim()))) {
    return json({ ok: false, error: "json_required" }, 406);
  }

  let input: unknown;
  try {
    const raw = await readBody(request);
    if (raw === null) return json({ ok: false, error: "too_large" }, 413);
    input = JSON.parse(raw);
  } catch {
    return mcp ? rpcError(null, -32700, "Invalid JSON", 400) : json({ ok: false, error: "invalid" }, 400);
  }

  let id: number | string | null = null;
  const result = (data: unknown, protocol = version) =>
    json({ jsonrpc: "2.0", id, result: data }, 200, protocol ? { "mcp-protocol-version": protocol } : {});
  const invalid = () => rpcError(id, -32602, "Check the import tool and its arguments");
  if (mcp) {
    if (!object(input) || !only(input, ["jsonrpc", "method", "id", "params"]) ||
        input.jsonrpc !== "2.0" || typeof input.method !== "string") {
      return rpcError(null, -32600, "Expected one JSON-RPC request", 400);
    }
    const { method, params = {} } = input;
    if (input.id === undefined && (method === "notifications/initialized" || method === "notifications/cancelled") && object(params)) {
      return new Response(null, { status: 202, headers });
    }
    if (typeof input.id === "string" && input.id.length <= 128 && !containsImportKey(input.id)) id = input.id;
    else if (typeof input.id === "number" && Number.isSafeInteger(input.id)) id = input.id;
    else return rpcError(null, -32600, "A request ID is required", 400);
    if (!object(params) || (params._meta !== undefined && !object(params._meta))) return invalid();
    switch (method) {
      case "initialize": {
        if (!only(params, ["_meta", "protocolVersion", "capabilities", "clientInfo"]) ||
            typeof params.protocolVersion !== "string" || (params.capabilities !== undefined && !object(params.capabilities)) ||
            (params.clientInfo !== undefined && !object(params.clientInfo))) return invalid();
        const protocolVersion = versions.includes(params.protocolVersion) ? params.protocolVersion : versions[0];
        return result({
          protocolVersion, capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "webb-leads-import", title: "Webb Leads Import", version: "1.0.0" },
          instructions: "Only import businesses the user asked to save. Keep the key in the authorization header.",
        }, protocolVersion);
      }
      case "ping":
        return only(params, ["_meta"]) ? result({}) : invalid();
      case "tools/list":
        return only(params, ["_meta"]) ? result({ tools: [tool] }) : invalid();
      case "tools/call":
        if (!only(params, ["_meta", "name", "arguments"]) || params.name !== tool.name) return invalid();
        input = params.arguments;
        break;
      default:
        return rpcError(id, -32601, "Unknown method");
    }
  }

  // Only validated rows and the credential digest cross into storage. The
  // mutation independently checks authorization in the write transaction.
  const payload = parseAgentPayload(input);
  if (!payload || containsImportKey(JSON.stringify(payload))) return mcp ? invalid() : json({ ok: false, error: "invalid" }, 400);
  const receipt = await ctx.runMutation(internal.agentImports.ingest, { digest, ...payload });
  if (!receipt.ok) {
    if (receipt.error === "unauthorized") return unauthorized();
    if (!mcp) return json({ ok: false, error: receipt.error }, receipt.error === "limit" ? 429 : receipt.error === "batch_conflict" ? 409 : 400);
    if (receipt.error === "invalid") return invalid();
    const text = receipt.error === "limit" ? "Daily import limit reached." : "This batchId was used for different data.";
    return result({ isError: true, content: [{ type: "text", text }] });
  }
  const { added, filled, skipped, verified, replayed, skippedRows } = receipt;
  const summary = { ok: true, added, filled, skipped, verified, replayed, skippedRows };
  return mcp ? result({ content: [{ type: "text", text: JSON.stringify(summary) }], structuredContent: summary }) : json(summary);
}

export function addAgentImportRoutes(http: HttpRouter) {
  for (const path of ["/agent-import", "/agent-import/mcp"] as const) {
    http.route({
      path, method: "POST",
      handler: httpAction(async (ctx, request) => {
        try {
          return await handle(ctx, request, path === "/agent-import/mcp");
        } catch {
          // Neither client data nor internal errors belong in the response or logs.
          return json({ ok: false, error: "unavailable" }, 500);
        }
      }),
    });
    // No cross-origin browser access, sessions or server-to-client streams.
    for (const method of ["GET", "DELETE", "OPTIONS"] as const) {
      http.route({ path, method, handler: httpAction(async () => new Response(null, { status: 405, headers: { ...headers, allow: "POST" } })) });
    }
  }
}
