import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import { randomToken, sha256 } from "./lib/oauth";
import { setup, signUp } from "./test.setup";

const rest = "/agent-import";
const mcp = "/agent-import/mcp";
const row = {
  company: "Example Air", person: "Avery Example", title: "Owner", email: "office@air.example",
  phone: "4325550123", sources: ["https://air.example/team"], emailKind: "company",
  research: "Maintains offices", notes: "Ask who manages renewals",
};
const payload = { batchId: "batch-100", rows: [row] };
const rpc = (method: string, params?: unknown) => ({ jsonrpc: "2.0", id: 1, method, params });
const call = (args: unknown) => rpc("tools/call", { name: "import_companies", arguments: args });

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async () => { throw Error("Unexpected outbound request"); }));
});
afterEach(() => {
  const requests = vi.mocked(fetch).mock.calls.length;
  vi.unstubAllGlobals();
  expect(requests).toBe(0);
});

async function fixture() {
  const t = setup();
  const { organizationId, as } = await signUp(t, "test@example.com", { role: "staff" });
  await t.run(ctx => ctx.db.patch(organizationId, { toolsUnlockedAt: new Date().toISOString(), walletBalanceCents: 5000 }));
  const key = "wli_" + randomToken();
  const bearer = { authorization: "Bearer " + key };
  const id = await as.mutation(api.agentImports.create, {
    organizationId, trade: "commercial hvac", label: "Sample research", digest: await sha256(key),
  });
  const post = (path: string, body: unknown, headers: Record<string, string> = bearer) => t.fetch(path, {
    method: "POST", body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
  });
  const checkEmpty = async () => {
    expect(await t.run(ctx => ctx.db.query("outreachContacts").collect())).toHaveLength(0);
    expect((await as.query(api.agentImports.connections, { organizationId })).agents[0].usedToday).toEqual(0);
  };
  return { t, as, organizationId, key, bearer, id, post, checkEmpty };
}

test("both endpoints require one valid key and reject cross-origin calls and revoked keys", async () => {
  const s = await fixture();
  for (const [path, body] of [[rest, payload], [mcp, call(payload)]] as const) {
    for (const auth of [{}, { authorization: "Bearer bad" }, { authorization: "Basic " + s.key },
      { "x-webb-leads-key": "wli_" + randomToken() }, { ...s.bearer, "x-webb-leads-key": s.key }]) {
      const response = await s.post(path, body, auth as Record<string, string>);
      expect(response.status).toBe(401);
      expect(response.headers.get("www-authenticate")).toContain("Bearer");
      expect(await response.text()).not.toContain(s.key);
    }
    for (const header of [{ origin: "null" }, { origin: "https://other.example" }, { "sec-fetch-site": "cross-site" }]) {
      const response = await s.post(path, body, { ...s.bearer, ...header });
      expect(response.status).toBe(403);
      expect(response.headers.has("access-control-allow-origin")).toBe(false);
    }
    expect((await s.post(path + "?key=" + s.key, body, {})).status).toBe(400);
    for (const method of ["GET", "OPTIONS", "DELETE"]) {
      const response = await s.t.fetch(path, { method, headers: s.bearer });
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toEqual("POST");
      expect(response.headers.has("access-control-allow-origin")).toBe(false);
    }
  }
  expect((await s.post("/mcp", rpc("tools/list"))).status).toBe(401);
  await s.checkEmpty();
  await s.as.mutation(api.agentImports.revoke, { id: s.id, organizationId: s.organizationId });
  expect((await s.post(rest, payload)).status).toBe(401);
  expect((await s.post(mcp, rpc("tools/list"))).status).toBe(401);
  expect((await s.post(mcp, call(payload))).status).toBe(401);
});

test("MCP negotiates JSON transport and exposes only the import tool", async () => {
  const s = await fixture();
  const protocolVersion = "2025-06-18";
  const init = await s.post(mcp, rpc("initialize", { protocolVersion, clientInfo: { name: "agent", version: "1" }, capabilities: {} }));
  expect(init.status).toBe(200);
  expect(init.headers.get("content-type")).toMatch(/^application\/json/);
  expect(init.headers.get("cache-control")).toBe("no-store");
  expect(init.headers.get("mcp-protocol-version")).toBe(protocolVersion);
  expect(await init.json()).toMatchObject({ jsonrpc: "2.0", id: 1, result: {
    protocolVersion, capabilities: { tools: { listChanged: false } }, serverInfo: { name: "webb-leads-import" },
  } });
  const notice = await s.post(mcp, { jsonrpc: "2.0", method: "notifications/initialized" });
  expect(notice.status).toBe(202);
  expect(await notice.text()).toBe("");
  expect(await (await s.post(mcp, rpc("ping"))).json()).toEqual({ jsonrpc: "2.0", id: 1, result: {} });
  const reply = await (await s.post(mcp, rpc("tools/list", { _meta: {} }), { ...s.bearer, "mcp-protocol-version": protocolVersion })).json();
  expect(reply.result.tools).toHaveLength(1);
  expect(reply.result.tools[0]).toMatchObject({
    name: "import_companies", inputSchema: { required: ["batchId", "rows"], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  });
  expect((await s.post(mcp, rpc("ping"), { ...s.bearer, "mcp-protocol-version": "unknown" })).status).toBe(400);
  await s.checkEmpty();
});

test("revocation between HTTP authorization and a streamed write prevents the import", async () => {
  const s = await fixture();
  const send = (auth: string, onRead: () => Promise<void>) => {
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        await onRead();
        controller.enqueue(new TextEncoder().encode(JSON.stringify(payload)));
        controller.close();
      },
    }, { highWaterMark: 0 });
    const init = { method: "POST", body, duplex: "half", headers: { "content-type": "application/json", authorization: auth } };
    return s.t.fetch(rest, init);
  };
  const revoke = vi.fn(async () => {
    await s.as.mutation(api.agentImports.revoke, { organizationId: s.organizationId, id: s.id });
  });
  expect((await send("Bearer wli_" + randomToken(), revoke)).status).toBe(401);
  expect(revoke).not.toHaveBeenCalled();
  expect((await send(s.bearer.authorization, revoke)).status).toBe(401);
  expect(revoke).toHaveBeenCalledOnce();
  expect(await s.t.run(ctx => ctx.db.query("outreachContacts").collect())).toHaveLength(0);
  expect(await s.t.run(ctx => ctx.db.query("researchImportReceipts").collect())).toHaveLength(0);
});

test("an exhausted credential returns HTTP 429 or a tool error without importing", async () => {
  const s = await fixture();
  await s.t.run(ctx => ctx.db.patch(s.id, { submitted: 100 }));
  expect((await s.post(rest, payload)).status).toBe(429);
  expect(await (await s.post(mcp, call(payload))).json()).toMatchObject({ result: { isError: true } });
  expect((await s.t.run(ctx => ctx.db.get(s.id)))?.submitted).toBe(100);
  expect(await s.t.run(ctx => ctx.db.query("outreachContacts").collect())).toHaveLength(0);
});

test("other import keys embedded in IDs or rows are rejected without being echoed", async () => {
  const s = await fixture();
  const other = "wli_" + randomToken();
  const leaked = { ...payload, rows: [{ ...row, notes: "A different credential " + other + " was pasted here" }] };
  const response = await s.post(rest, leaked);
  expect(response.status).toBe(400);
  expect(await response.text()).not.toContain(other);
  for (const message of [{ ...call(payload), id: "unsafe-" + other }, call(leaked)]) {
    const reply = await (await s.post(mcp, message)).json();
    expect(reply.error).toBeDefined();
    expect(JSON.stringify(reply)).not.toContain(other);
  }
  await s.checkEmpty();
});

test("malformed requests, other tools, missing IDs and extra arguments never invoke an import", async () => {
  const s = await fixture();
  for (const [body, code] of [
    ["{", -32700], [[call(payload)], -32600], [{ ...call(payload), id: undefined }, -32600],
    [{ ...call(payload), jsonrpc: "1.0" }, -32600], [{ ...call(payload), id: s.key }, -32600],
    [rpc("resources/list"), -32601], [rpc("tools/call", { name: "send_estimate", arguments: payload }), -32602],
    [rpc("tools/call", { name: "import_companies", arguments: payload, send: true }), -32602],
  ] as const) {
    const result = await (await s.post(mcp, body)).json();
    expect(result.error.code).toBe(code);
    expect(JSON.stringify(result)).not.toContain(s.key);
  }
  for (const invalid of [{ ...payload, organizationId: s.organizationId }, { ...payload, rows: [{ ...row, trade: "other" }] },
    { ...payload, rows: [{ ...row, notes: s.key }] }, { ...payload, rows: [{ ...row, sources: [] }] }]) {
    expect((await s.post(rest, invalid)).status).toBe(400);
    expect(await (await s.post(mcp, call(invalid))).json()).toMatchObject({ error: { code: -32602 } });
  }
  for (const path of [rest, mcp]) {
    expect((await s.post(path, payload, { ...s.bearer, "content-type": "text/plain" })).status).toBe(415);
    expect((await s.post(path, payload, { ...s.bearer, accept: "text/event-stream" })).status).toBe(406);
    expect((await s.post(path, payload, { ...s.bearer, "content-length": "131073" })).status).toBe(413);
    expect((await s.post(path, JSON.stringify("é".repeat(65536)))).status).toBe(413);
  }
  await s.checkEmpty();
});

test.each([rest, mcp])("a first import via %s is stored once, replays on either endpoint, and returns no contact data", async first => {
  const s = await fixture();
  const send = (path: string, input: unknown) => path === mcp ? s.post(mcp, call(input)) : s.post(rest, input, { "X-Webb-Leads-Key": s.key });
  const other = first === mcp ? rest : mcp;
  for (const path of [first, other]) {
    const response = await send(path, payload);
    expect(response.status).toBe(200);
    const receipt = { ok: true, added: 1, filled: 0, skipped: 0, verified: 1, skippedRows: [], replayed: path !== first };
    const reply = await response.json();
    if (path === mcp) {
      expect(reply).toEqual({
        jsonrpc: "2.0", id: 1, result: { structuredContent: receipt, content: [{ type: "text", text: expect.any(String) }] },
      });
      expect(JSON.parse(reply.result.content[0].text)).toEqual(receipt);
    } else expect(reply).toEqual(receipt);
  }
  const conflict = { ...payload, rows: [{ ...row, title: "Director" }] };
  expect((await send(rest, conflict)).status).toBe(409);
  expect(await (await send(mcp, conflict)).json()).toMatchObject({ result: { isError: true } });
  const contacts = await s.t.run(ctx => ctx.db.query("outreachContacts").collect());
  expect(contacts).toHaveLength(1);
  expect(contacts[0]).toMatchObject({ organizationId: s.organizationId, person: { name: row.person, title: row.title }, research: { answer: row.research } });
  expect(await s.t.run(ctx => ctx.db.query("prospects").collect())).toMatchObject([{ trade: "commercial hvac", phone: row.phone, notes: row.notes }]);
  expect(await s.t.run(ctx => ctx.db.query("outreachQueue").collect())).toHaveLength(0);
  expect(await s.t.run(ctx => ctx.db.query("outreachEmails").collect())).toHaveLength(0);
  expect(await s.t.run(ctx => ctx.db.query("walletTransactions").collect())).toHaveLength(0);
});
