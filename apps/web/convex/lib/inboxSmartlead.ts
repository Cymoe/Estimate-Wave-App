// Campaigns only reads mailbox inventory. The legacy shared sending client
// also includes enrollment and delivery operations, so do not use it here.
// https://api.smartlead.ai/api-reference/email-accounts/get-all
export type Mailbox = { id: number; email: string; cap: number; active: boolean };

const endpoint = "https://server.smartlead.ai/api/v1/email-accounts/";
const pageSize = 100;
const maxPages = 10;

export function dedicatedKey(key: string) {
  return /^[!-~]{1,1024}$/.test(key) && key !== process.env.SMARTLEAD_API_KEY?.trim();
}

export function allowlist(values: string[]) {
  if (!values.length || values.length > 10) return null;
  const emails = values.map((value) => value.trim().toLowerCase());
  if (new Set(emails).size !== emails.length ||
      emails.some((email) => email.length > 254 || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email))) return null;
  return emails;
}

// Only the exact requested addresses may leave this function. The response
// can also include unrelated senders, credentials and nested warmup limits.
// Neither query parameters nor a response-supplied URL may carry our key.
export async function readMailboxes(key: string, emails: string[]): Promise<Map<string, Mailbox> | null> {
  if (!dedicatedKey(key) || !allowlist(emails)) throw Error("Invalid connection");
  const matches = new Map<string, Mailbox>();
  const ids = new Set<number>();
  const signal = AbortSignal.timeout(15000);
  for (let page = 0; page < maxPages; page++) {
    const response = await fetch(endpoint + "?limit=" + pageSize + "&offset=" + page * pageSize, {
      method: "GET", redirect: "error", headers: { Accept: "application/json", "X-API-Key": key }, signal,
    });
    if (response.status === 401 || response.status === 403) return null;
    if (!response.ok || response.redirected) throw Error("Inventory unavailable");
    const rows: unknown = await response.json();
    if (!Array.isArray(rows) || rows.length > pageSize) throw Error("Unexpected inventory");
    for (const row of rows) {
      if (!row || typeof row !== "object" || typeof row.from_email !== "string" ||
          !Number.isSafeInteger(row.id) || row.id <= 0 || ids.has(row.id)) throw Error("Invalid mailbox identity");
      ids.add(row.id);
      const email = row.from_email.trim().toLowerCase();
      if (!emails.includes(email)) continue;
      if (matches.has(email)) throw Error("Ambiguous mailbox");
      const cap = row.message_per_day;
      if (!Number.isSafeInteger(cap) || cap < 0) throw Error("Invalid daily limit");
      const active = row.is_smtp_success === true && row.is_imap_success === true && cap > 0;
      matches.set(email, { id: row.id, email, cap, active });
    }
    // Check the full inventory for duplicate addresses, including later pages.
    if (rows.length < pageSize) return matches;
  }
  throw Error("Inventory incomplete");
}
