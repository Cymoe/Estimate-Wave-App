import { httpAction } from "../_generated/server";
import { apiOrigin } from "./oauth";
import { agentInputSchema } from "./agentPayload";

// A public, account-independent description for agents that import actions
// by URL. The browser and MCP clients use the same server-side validation.
const count = { type: "integer", minimum: 0 };
const output = {
  type: "object",
  required: ["ok", "added", "filled", "skipped", "verified", "skippedRows", "replayed"],
  properties: {
    ok: { type: "boolean" }, added: count, filled: count, skipped: count,
    verified: { ...count, description: "Rows saved and read back. This does not verify the claims on source pages." },
    skippedRows: { type: "array", items: { type: "integer", minimum: 1 }, description: "One-based positions. Leave skipped records for review." },
    replayed: { type: "boolean", description: "True for a retry. Count the original save only once." },
  },
};
export const agentSpec = httpAction(async () => Response.json({
  openapi: "3.1.0",
  info: { title: "Webb Leads research import", version: "1.0.0" },
  servers: [{ url: apiOrigin() }],
  components: { securitySchemes: { bearer: { type: "http", scheme: "bearer" } }, schemas: {} },
  paths: {
    "/agent-import": { post: {
      operationId: "import_companies",
      summary: "Import sourced businesses into the authorized Outreach list",
      description: "Submit up to 25 rows per batch, 100 per Central day. Save new companies and fill empty fields. " +
        "Do not include contact restrictions, credentials or guessed details. No outreach or paid lookups. " +
        "Reuse the same batch ID and rows only for retries. Report skipped rows without guessing why.",
      security: [{ bearer: [] }],
      requestBody: { required: true, content: { "application/json": { schema: agentInputSchema } } },
      responses: {
        200: { description: "Import receipt", content: { "application/json": { schema: output } } },
        400: { description: "Invalid submission. Fix the input before sending." },
        401: { description: "The import key is missing, expired or invalid." },
        409: { description: "Batch ID already used with other data. Stop for review." },
        413: { description: "Reduce the request to at most 128 KiB." },
        429: { description: "Daily submission limit reached." },
        500: { description: "Import unconfirmed. Retry only with the identical request." },
      },
    } },
  },
}, { headers: { "access-control-allow-origin": "*", "cache-control": "public, max-age=300" } }));
