import { expect, test } from "vitest";
import { setup } from "./test.setup";
import { agentInputSchema, parseAgentPayload } from "./lib/agentPayload";
import { prepareSmartRow } from "./lib/smartImport";
import { apiOrigin } from "./lib/oauth";

test("the public action description contains only the single authenticated write and shared MCP schema", async () => {
  const t = setup();
  const response = await t.fetch("/agent-import/openapi.json");
  expect(response.status).toBe(200);
  const doc = await response.json();
  expect(doc.servers).toEqual([{ url: apiOrigin() }]);
  expect(Object.keys(doc.paths)).toEqual(["/agent-import"]);
  expect(Object.keys(doc.paths["/agent-import"])).toEqual(["post"]);
  const action = doc.paths["/agent-import"].post;
  expect(action.security).toEqual([{ bearer: [] }]);
  expect(action.requestBody.content["application/json"].schema).toEqual(agentInputSchema);
  expect(action.operationId).toBe("import_companies");
  expect(JSON.stringify(doc)).not.toMatch(/wli_|organizationId|digest|ownerId/);
});

test("unrecognized scope, commands or fields are rejected even inside a batch", () => {
  const row = { company: "Example HVAC", website: "example.com", sources: ["https://example.com/about"] };
  const valid = { batchId: "research-001", rows: [row] };
  expect(parseAgentPayload(valid)).toEqual(valid);
  for (const addition of [{ trade: "roofing" }, { listId: "external" }, { status: "ready" },
    { origin: "another agent" }, { recipient: "example@example.com" }, { runWaterfall: true }, { send: false }]) {
    expect(parseAgentPayload({ ...valid, ...addition })).toBeNull();
    expect(parseAgentPayload({ ...valid, rows: [row, { ...row, ...addition }] })).toBeNull();
  }
});

test("keys cannot be submitted as research in either import path", () => {
  const example = "wli_" + "x".repeat(43);
  const row = { company: "Example Co", website: "example.com", sources: ["https://example.com"] };
  expect(parseAgentPayload({ batchId: example, rows: [row] })).toBeNull();
  for (const value of [{ notes: "secret " + example }, { sources: [row.sources[0] + "/" + example] }]) {
    const misplaced = { ...row, ...value };
    expect(parseAgentPayload({ batchId: "test-batch-02", rows: [misplaced] })).toBeNull();
    expect(prepareSmartRow({ ...misplaced, trade: "commercial hvac" }).issues).toContain("Remove the agent key before importing.");
  }
});

test("a suggestion cannot occupy the saved decision maker field", () => {
  const row = { company: "Example Co", phone: "4325550112", sources: ["https://example.com"] };
  const submit = (person: string) => parseAgentPayload({ batchId: "test-batch-03", rows: [{ ...row, person }] });
  for (const name of ["Avery", "Sales Team", "Director of Operations", "Not listed", "Company Owner"]) {
    expect(submit(name)).toBeNull();
  }
  expect(submit("Jean-Luc O’Connor")).not.toBeNull();
});
