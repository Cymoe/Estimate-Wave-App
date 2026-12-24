import { expect, test } from "vitest";
import { oceanCompleteness } from "./lib/oceanCompleteness";

test("a full page alone is not a warning, including a one-profile result", () => {
  for (const size of [1, 2, 3, 4, 5]) {
    for (const meta of [{}, { nextCursor: null, total: size, depthCapped: false }, { depthCapped: "false" }]) {
      expect(oceanCompleteness(meta, size, size)).toEqual({ capped: false, flags: [] });
    }
  }
});

test("each completeness signal independently holds the page, even if the requested size was met", () => {
  for (const nextCursor of ["more", "false"]) {
    expect(oceanCompleteness({ nextCursor, total: 1 }, 1, 1)).toEqual({ capped: true, flags: ["oceanCursor"] });
  }
  for (const depthCapped of [true, "true"]) {
    expect(oceanCompleteness({ depthCapped }, 2, 2)).toEqual({ capped: true, flags: ["oceanDepth"] });
  }
  expect(oceanCompleteness({ total: 6 }, 5, 5)).toEqual({ capped: true, flags: ["oceanMoreTotal"] });
  for (const returned of [0, 2, 4]) {
    expect(oceanCompleteness({ total: returned }, 3, returned)).toEqual({ capped: true, flags: ["oceanSizeChanged"] });
  }
});

test("preserve all simultaneous causes once without exposing cursor, totals or raw metadata", () => {
  const meta = { nextCursor: "sensitive-token", depthCapped: true, total: 123, arbitrary: "private" };
  expect(oceanCompleteness(meta, 3, 1)).toEqual({
    capped: true,
    flags: ["oceanSizeChanged", "oceanCursor", "oceanDepth", "oceanMoreTotal"],
  });
  expect(oceanCompleteness({ ...meta, depthCapped: {}, total: -1 }, 1, 1)).toEqual({
    capped: true,
    flags: ["oceanCursor", "oceanInvalidPage"],
  });
});

test("malformed metadata, counts and contradictory totals fail closed", () => {
  for (const meta of [
    null, undefined, [], "error", false,
    ...[false, "", " ", 0, {}, []].map((nextCursor) => ({ nextCursor })),
    ...[0, 1, null, "0", "no", "", {}, []].map((depthCapped) => ({ depthCapped })),
    ...[null, "1", {}, true, 0, -1, 1.2, Infinity, Number.MAX_SAFE_INTEGER + 1].map((total) => ({ total })),
  ]) {
    expect(oceanCompleteness(meta, 1, 1)).toEqual({ capped: true, flags: ["oceanInvalidPage"] });
  }
  for (const [expected, returned] of [[0, 0], [1, -1], [1.5, 1], [1, NaN], [Infinity, 1]]) {
    expect(oceanCompleteness({}, expected, returned)).toEqual({ capped: true, flags: ["oceanInvalidPage"] });
  }
});
