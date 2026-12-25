import { expect, test } from "vitest";
import { asTrace, pageRows, readList } from "./usaList";

const hit = { name: "Jane Doe", current_address: "1 Test St, Midland TX 79701", phones: [{ number: "4325550123" }], emails: [] };
test.each([["flat", { id: "a", found: true, ...hit }], ["nested", { id: "a", result: { found: true, ...hit } }], ["echoed", { input: { id: "a" }, ...hit }]])("reads a %s row", (_, r) => {
  const { answers, readable, hits } = readList(["a"], [r]);
  expect({ readable, hits }).toEqual({ readable: true, hits: 1 });
  expect(JSON.parse(answers[0].body)).toEqual({ ...hit, found: true, credits_charged: 1 });
});
test("a miss is free, and what we sent never counts as who was found", () => {
  expect(asTrace({ id: "a", first_name: "Jane", found: false })).toEqual({ found: false, credits_charged: 0 });
  expect(asTrace({ id: "a", first_name: "Jane", last_name: "Doe", phones: hit.phones })).toBeUndefined();
});
test("a missing, repeated, unclear or failed row is never guessed", () => {
  const good = { id: "a", found: false };
  for (const rows of [[good], [good, { id: "b" }], [good, { id: "b", found: false }, { id: "b", found: true, ...hit }], [good, { id: "b", found: false, error: "x" }]]) {
    const { answers, readable } = readList(["a", "b"], rows);
    expect(readable).toBe(false);
    expect(JSON.parse(answers[0].body).found).toBe(false);
    expect(JSON.parse(answers[1].body)).not.toHaveProperty("found");
  }
});
test("finds the rows wherever the reply holds them", () => {
  for (const reply of [[1], { results: [1] }, { rows: [1] }, { data: [1] }]) expect(pageRows(reply)).toEqual([1]);
  expect(pageRows({ message: "no" })).toBeUndefined();
});
