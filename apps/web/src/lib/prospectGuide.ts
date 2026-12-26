/** Presentation only. A call-list suggestion can be a role, never proof of a person's identity. */
export function prospectGuide(notes?: string) {
  // Accept the daily list's quoted opening, including names with initials. Leave other imports as written.
  const match = notes?.match(/^(?:(\d{1,2} · .+?\.) )?Ask for (.+?)\. ([“"][^”"]+\?[”"])(?: (.*))?$/);
  return match ? { priority: match[1], ask: match[2], question: match[3], detail: match[4] } : undefined;
}
