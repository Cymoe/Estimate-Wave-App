import test from "node:test";
import assert from "node:assert/strict";
import { issue, seal, unseal } from "./research-envelope.mjs";
test("private input survives a sealed round trip only with the issuing key", async () => {
  const input = { csv: "private@example.com" };
  const payload = await seal(await issue("example"), input);
  assert(!payload.includes(input.csv));
  assert.deepEqual(await unseal("example", payload), input);
  await assert.rejects(unseal("other", payload));
});
