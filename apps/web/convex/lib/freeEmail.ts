// Only keys explicitly dedicated to accounts without purchases or auto-recharge.
// A small balance alone cannot distinguish free credits from a paid top-up.
import { free } from "./treg";
import { tregToken } from "./skipTrace";

export const providers = ["emailvalidation", "bouncelayer", "zerobounce", "reoon"] as const;
export type Provider = (typeof providers)[number];
export const names = {
  emailvalidation: "Email-Validation.org",
  bouncelayer: "BounceLayer",
  zerobounce: "ZeroBounce",
  reoon: "Reoon",
  treg: "Treg",
};
const keys = {
  emailvalidation: "EMAIL_VALIDATION_FREE_API_KEY",
  bouncelayer: "BOUNCELAYER_FREE_API_KEY",
  zerobounce: "ZEROBOUNCE_FREE_API_KEY",
  reoon: "REOON_FREE_API_KEY",
};
export const limits = { emailvalidation: 500, bouncelayer: 300, zerobounce: 100, reoon: 20, instant: 100 };
type Env = Record<string, string | undefined>;
export function freeKey(id: Provider, env: Env) {
  if (env.OUTREACH_FREE_DISCOVERY === "off") return;
  const allow = env.OUTREACH_FREE_EMAIL_ACCOUNTS?.split(",").map((s) => s.trim().toLowerCase());
  const key = env[keys[id]]?.trim();
  if (!allow?.includes(id) || !key || key === env.ZEROBOUNCE_API_KEY?.trim()) return;
  return key;
}
export function enabledVerifiers(env: Env) {
  const result: string[] = providers.filter((id) => freeKey(id, env)).map((id) => names[id]);
  if (env.OUTREACH_FREE_DISCOVERY !== "off" && tregToken(env)) result.push(names.treg);
  return result;
}

type Row = Record<string, unknown>;
const row = (r: unknown): r is Row => !!r && typeof r === "object" && !Array.isArray(r);
const count = (v: unknown): number => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : -1);
const normalize = (v: unknown) => (typeof v === "string" ? v.trim().toLowerCase() : "");
export type Decision = "valid" | "invalid" | "unsure";
export type Check = { verdict: Decision | "pause"; provider?: Provider | "treg"; reason?: string; suppressBusiness?: boolean };
export type Balance = { remaining: number; instant?: number; claimedGrant?: boolean };
const ev = "https://api.email-validation.org/v1/";
const bl = "https://api.bouncelayer.com/api/v1/";
const zb = "https://api.zerobounce.net/v2/";
const re = "https://emailverifier.reoon.com/api/v1/";

// Don't persist provider errors, request URLs, responses or auth headers.
async function request(url: string, init: RequestInit = {}): Promise<Row | undefined> {
  const controller = new AbortController();
  const stop = setTimeout(() => controller.abort(), init.method ? 15000 : 10000);
  try {
    const r = await fetch(url, { ...init, redirect: "error", signal: controller.signal });
    if (r.status !== 200 || r.redirected) return;
    const data: unknown = await r.json();
    if (row(data) && !data.error && data.success !== false) return data;
  } catch {
    /* A network failure carries no verdict. */
  } finally {
    clearTimeout(stop);
  }
}

export async function balance(id: Provider, key: string): Promise<Balance | undefined> {
  switch (id) {
    case "emailvalidation": {
      const r = await request(ev + "credits", { headers: { Authorization: "Bearer " + key } });
      if (!r || r.debt !== 0 || r.pending !== 0 || !Array.isArray(r.lots)) return;
      const n = count(r.balance);
      if (n < 0 || n > limits.emailvalidation || r.lots.length > 1 || (n > 0 && r.lots[0]?.remaining !== n)) return;
      return { remaining: n };
    }
    case "bouncelayer": {
      const r = await request(bl + "credits", { headers: { "X-API-Key": key } });
      // The agent API returns two counters instead of the dashboard plan.
      // Require a dedicated, explicitly enabled key and an exact free grant.
      // Do not accept arbitrary balances or ignore additional billing fields.
      if (r && Object.keys(r).length === 2 && "balance" in r && "lifetime_used" in r) {
        if (key !== freeKey(id, process.env)) return;
        const left = count(r.balance), spent = count(r.lifetime_used);
        if (left < 0 || spent < 0 || left > limits.bouncelayer) return;
        const grant = left + spent;
        if (grant === 25 && process.env.BOUNCELAYER_CLAIM_URL) return { remaining: left };
        if (grant === limits.bouncelayer) return { remaining: left, claimedGrant: true };
        return;
      }
      if (r?.success !== true || normalize(r.plan_tier) !== "free") return;
      const cap = count(r.free_monthly_credits),
        used = count(r.credits_used_this_month),
        n = count(r.credit_balance);
      if (cap < 0 || cap > limits.bouncelayer || used < 0 || n < 0 || n > cap - used) return;
      return { remaining: n };
    }
    case "zerobounce": {
      const r = await request(zb + "getcredits?api_key=" + encodeURIComponent(key));
      const raw = r?.Credits ?? r?.credits;
      const n = count(typeof raw === "string" && /^\d+$/.test(raw) ? Number(raw) : raw);
      if (n < 0 || n > limits.zerobounce) return;
      return { remaining: n };
    }
    case "reoon": {
      const r = await request(re + "check-account-balance/?key=" + encodeURIComponent(key));
      if (r?.status !== "success" || r.api_status !== "active") return;
      const daily = count(r.remaining_daily_credits),
        instant = count(r.remaining_instant_credits);
      if (daily < 0 || daily > limits.reoon || instant < 0 || instant > limits.instant) return;
      return { remaining: daily, instant };
    }
  }
}

export async function checkAddress(id: Provider, key: string, email: string, suppressBusiness?: () => void): Promise<Decision | undefined> {
  const params = new URLSearchParams({ email });
  const body = JSON.stringify({ email });
  switch (id) {
    case "emailvalidation": {
      const r = await request(ev + "validate", {
        method: "POST",
        body,
        headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      });
      if (!r || normalize(r.email) !== email) return;
      if (/spam.?trap|abuse|toxic/i.test(String(r.reason) + " " + r.status)) suppressBusiness?.();
      if (r.status === "invalid" || r.status === "disposable") return "invalid";
      if (
        r.status === "valid" &&
        r.action === "send" &&
        r.reason === "accepted" &&
        r.catch_all_domain === false &&
        r.disposable === false &&
        r.mx_found === true
      )
        return "valid";
      if (["valid", "unknown", "catch_all"].includes(String(r.status))) return "unsure";
      return;
    }
    case "bouncelayer": {
      const data = await request(bl + "verify/single", {
        method: "POST",
        body,
        headers: { "X-API-Key": key, "Content-Type": "application/json" },
      });
      if (data?.success !== true || !row(data.result)) return;
      const r = data.result;
      if (normalize(r.email) !== email) return;
      if (r.is_spamtrap === true || /spam.?trap|abuse|toxic/i.test(String(r.status))) suppressBusiness?.();
      if (["invalid", "disposable", "do_not_mail"].includes(String(r.status))) return "invalid";
      if (
        r.status === "valid" &&
        r.is_valid === true &&
        r.smtp_checked === true &&
        r.is_disposable === false &&
        r.is_catch_all === false
      )
        return "valid";
      if (["valid", "unknown", "catch_all"].includes(String(r.status))) return "unsure";
      return;
    }
    case "zerobounce": {
      params.set("api_key", key);
      params.set("timeout", "8");
      const r = await request(zb + "validate?" + params);
      if (!r || normalize(r.address) !== email) return;
      if (["spamtrap", "abuse"].includes(String(r.status)) || /abuse|spamtrap|toxic/i.test(String(r.sub_status))) suppressBusiness?.();
      if (["invalid", "spamtrap", "abuse", "do_not_mail"].includes(String(r.status))) return "invalid";
      if (r.status === "valid" && !/catch.all|disposable|toxic|abuse|spamtrap|accept.all/i.test(String(r.sub_status)))
        return "valid";
      if (["valid", "unknown", "catch-all"].includes(String(r.status))) return "unsure";
      return;
    }
    case "reoon": {
      params.set("key", key);
      params.set("mode", "power");
      const r = await request(re + "verify?" + params);
      if (!r || normalize(r.email) !== email || r.verification_mode !== "power") return;
      if (r.is_spamtrap === true || r.status === "spamtrap") suppressBusiness?.();
      if (["invalid", "disabled", "spamtrap", "disposable"].includes(String(r.status))) return "invalid";
      if (
        r.status === "safe" &&
        r.is_safe_to_send === true &&
        r.is_deliverable === true &&
        r.is_catch_all === false &&
        r.is_spamtrap === false &&
        r.is_disposable === false
      )
        return "valid";
      if (["safe", "unknown", "role_account", "inbox_full", "catch_all"].includes(String(r.status))) return "unsure";
      return;
    }
  }
}

export async function checkTreg(email: string, token?: string, send = fetch, scout = false): Promise<Check> {
  if (!token) return { verdict: "pause", reason: "No free verifier available" };
  let code = 0;
  const r = await free(token, "people.email.verify", { email }, async (url, options) => {
    const res = await send(url, options);
    code = res.status;
    return res;
  });
  const status = normalize(r?.status);
  if (r?.email && normalize(r.email) !== email) return { verdict: "pause", reason: "Address mismatch" };
  if (scout && (r?.is_spamtrap === true || /spam.?trap|abuse|toxic/i.test(status + " " + r?.sub_status)))
    return { verdict: "invalid", provider: "treg", suppressBusiness: true };
  if (r?.valid === true && /^(valid|deliverable)$/.test(status)) return { verdict: "valid", provider: "treg" };
  if (r?.valid === false && /^(invalid|undeliverable)$/.test(status)) return { verdict: "invalid", provider: "treg" };
  if (r && /^(unknown|catch.all|risky|accept.all)$/.test(status)) return { verdict: "unsure", provider: "treg" };
  return {
    verdict: "pause",
    reason:
      code === 429 || code === 402
        ? "Free verification limit"
        : code === 200
          ? "No confirmed free verdict"
          : code
            ? "Verification unavailable (" + code + ")"
            : "Verification unavailable",
  };
}
