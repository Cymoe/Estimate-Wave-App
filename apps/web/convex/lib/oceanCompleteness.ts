// One page can have several warning signs. Only these codes may be saved or
// displayed. Never persist the provider's cursor or metadata object.
export type OceanFlag = "oceanCursor" | "oceanDepth" | "oceanMoreTotal" | "oceanSizeChanged" | "oceanInvalidPage";

export function oceanCompleteness(
  meta: unknown,
  expected: number,
  returned: number,
): { capped: boolean; flags: OceanFlag[] } {
  const flags: OceanFlag[] = [];
  let invalid = !Number.isSafeInteger(expected) || expected < 1 || !Number.isSafeInteger(returned) || returned < 0;
  // Filling the requested page is normal. A different number means that the
  // sizing estimate has changed, even if this page has no continuation token.
  if (!invalid && expected !== returned) flags.push("oceanSizeChanged");
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) {
    invalid = true;
  } else {
    const { nextCursor, depthCapped, total } = meta as Record<string, unknown>;
    // A token is opaque, including a token that looks like a boolean.
    if (nextCursor != null) {
      if (typeof nextCursor === "string" && nextCursor.trim()) flags.push("oceanCursor");
      else invalid = true;
    }

    if (depthCapped === true || depthCapped === "true") flags.push("oceanDepth");
    else if (depthCapped !== undefined && depthCapped !== false && depthCapped !== "false") invalid = true;

    // Total may be absent without count=true. An inconsistent or malformed
    // total cannot prove this is the final page.
    if (total !== undefined) {
      if (typeof total !== "number" || !Number.isSafeInteger(total) || total < 0 || total < returned) invalid = true;
      else if (total > returned) flags.push("oceanMoreTotal");
    }
  }
  if (invalid) flags.push("oceanInvalidPage");
  return { capped: flags.length > 0, flags };
}
