import { CALL_TIMEOUT_MS, normalizePhone } from "./skipTrace";

// Respect a sandbox deployment. A test configured for mock traces must never incur a real scrub.
function apiBase(): string {
  const mock = process.env.TRACERFY_API_BASE?.startsWith("https://mock.tracerfy.com/");
  const base = process.env.TRACERFY_DNC_API_BASE?.replace(/\/$/, "") || (mock ? "https://mock.tracerfy.com/v2/api" : "https://tracerfy.com/v2/api");
  if (!/^https:\/\/(?:(?:www|mock)\.)?tracerfy\.com\/v2\/api$/.test(base)) throw new BulkDncError("Invalid Tracerfy DNC endpoint.");
  return base + "/dnc";
}
const DOWNLOAD_HOSTS = new Set([
  "tracerfy.com",
  "www.tracerfy.com",
  "tracerfy.nyc3.cdn.digitaloceanspaces.com",
  "tracerfy.nyc3.digitaloceanspaces.com",
]);

export class BulkDncError extends Error {
  constructor(message: string, readonly retryable = false, readonly status?: number) {
    super(message);
    this.name = "BulkDncError";
  }
}

// One attempt, including the response body. A submission may have been charged
// even if it timed out. Only reads are ever marked safe to repeat.
async function request(fetchFn: typeof fetch, url: string, init: RequestInit): Promise<string> {
  const read = init.method === "GET";
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CALL_TIMEOUT_MS);
  try {
    const response = await fetchFn(url, { ...init, redirect: "error", signal: controller.signal });
    if (!response.ok) {
      const status = response.status;
      const retryable = read && (status === 408 || status === 429 || status >= 500);
      const reason = status === 402 ? " Insufficient credits." : "";
      throw new BulkDncError(`Tracerfy bulk DNC: HTTP ${status}.${reason}`, retryable, status);
    }
    return await response.text();
  } catch (error) {
    if (error instanceof BulkDncError) throw error;
    // Never persist underlying fetch errors, signed URLs, or vendor bodies.
    throw new BulkDncError(read ? "Could not read Tracerfy bulk DNC results." : "Submission unconfirmed. Check Tracerfy before resubmitting.", read);
  } finally {
    clearTimeout(timer);
  }
}

async function api(fetchFn: typeof fetch, key: string, path: string, phones?: string[]): Promise<Record<string, unknown>> {
  if (!key.trim()) throw new BulkDncError("Tracerfy is not connected.");
  const text = await request(fetchFn, apiBase() + path, {
    method: phones ? "POST" : "GET",
    headers: { Authorization: `Bearer ${key.trim()}`, Accept: "application/json", ...(phones && { "Content-Type": "application/json" }) },
    ...(phones && { body: JSON.stringify({ phones }) }),
  });
  try {
    const body = JSON.parse(text);
    if (body && typeof body === "object" && !Array.isArray(body)) return body;
  } catch {
    // JSON parser errors can include the original response.
  }
  throw new BulkDncError("Invalid Tracerfy bulk DNC response.", !phones);
}

function phoneNumber(raw: string): string {
  const number = /^\+?[\d ().-]+$/.test(raw) && normalizePhone(raw);
  if (!number) throw new BulkDncError("Invalid phone in bulk DNC batch.");
  return number;
}

export async function submitBulkDnc(key: string, phones: string[], fetchFn = fetch): Promise<number> {
  if (!phones.length) throw new BulkDncError("No phones to screen.");
  const batch = [...new Set(phones.map(phoneNumber))];
  const { dnc_queue_id: id } = await api(fetchFn, key, "/scrub/", batch);
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 1) {
    throw new BulkDncError("Missing bulk DNC job ID. Check Tracerfy before resubmitting.");
  }
  return id;
}

function downloadUrl(raw: unknown): string {
  if (typeof raw === "string") {
    try {
      const url = new URL(raw);
      const sandbox = url.host === "mock.tracerfy.com" && apiBase().startsWith("https://mock.tracerfy.com/");
      if (url.protocol === "https:" && (DOWNLOAD_HOSTS.has(url.host) || sandbox) && !url.username && !url.password) return url.href;
    } catch {
      // A malformed URL can contain a signed download token.
    }
  }
  throw new BulkDncError("Missing or untrusted Tracerfy bulk DNC download URL.");
}

type Result = { number: string; dnc: boolean; litigator: boolean };

export const INVALID_DNC_REPORT = "Incomplete or inconsistent Tracerfy bulk DNC results.";

function invalidCsv(): never {
  throw new BulkDncError(INVALID_DNC_REPORT);
}

// Read exactly one field at the current offset. Labels and state lists may
// contain commas. Reject broken quoting instead of shifting a flag column.
function parseResults(text: string): Result[] {
  const field = /("(?:""|[^"])*"|[^,"\r\n]*)(,|\r\n?|\n|$)/y;
  const csv = text.replace(/^\uFEFF/, "");
  const results: Result[] = [];
  const seen = new Set<string>();
  let headers: string[] | undefined;
  while (field.lastIndex < csv.length) {
    const row: string[] = [];
    let match;
    do {
      match = field.exec(csv);
      if (!match) invalidCsv();
      const value = match[1];
      row.push((value.startsWith('"') ? value.slice(1, -1).replace(/""/g, '"') : value).trim());
    } while (match[2] === ",");
    if (row.length === 1 && !row[0]) continue;
    if (!headers) {
      headers = row.map((name) => name.toLowerCase());
      if (new Set(headers).size !== headers.length || !headers.includes("state_dnc_list")) invalidCsv();
      continue;
    }
    if (row.length !== headers.length) invalidCsv();
    const cells = Object.fromEntries(headers.map((name, i) => [name, row[i]]));
    const flag = (name: string) => {
      // Tracerfy sometimes spells out only the combined clean flag.
      if (name === "is_clean" && (cells[name] === "Yes" || cells[name] === "No")) return cells[name] === "Yes";
      if (cells[name] !== "Y" && cells[name] !== "N") invalidCsv();
      return cells[name] === "Y";
    };
    const number = phoneNumber(cells.phone);
    const national = flag("national_dnc");
    const state = flag("state_dnc");
    const litigator = flag("litigator");
    const dnc = national || state || Boolean(cells.state_dnc_list);
    if (seen.has(number) || flag("is_clean") !== (!dnc && !litigator)) invalidCsv();
    seen.add(number);
    results.push({ number, dnc, litigator });
  }
  if (!results.length) invalidCsv();
  return results;
}

/** The caller matches the returned numbers to the submitted set before applying them. */
export async function pollBulkDnc(key: string, jobId: number, fetchFn = fetch): Promise<Result[] | null> {
  if (!Number.isSafeInteger(jobId) || jobId < 1) throw new BulkDncError("Invalid bulk DNC job ID.");
  const job = await api(fetchFn, key, `/queue/${jobId}`);
  if (job.id !== jobId || typeof job.pending !== "boolean") throw new BulkDncError("Unexpected Tracerfy bulk DNC job.");
  if (job.pending) return null;
  // The clean-only file omits blocked phones. Never send the API key to storage.
  const csv = await request(fetchFn, downloadUrl(job.download_url), { method: "GET" });
  const results = parseResults(csv);
  if (job.phones_checked !== undefined && job.phones_checked !== results.length) invalidCsv();
  if (job.phones_clean !== undefined && job.phones_clean !== results.filter((r) => !r.dnc && !r.litigator).length) invalidCsv();
  return results;
}
