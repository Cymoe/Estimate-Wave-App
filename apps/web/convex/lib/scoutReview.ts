import { validEmail, validPhone } from "./individualProviders";
import { mailboxChecks } from "./contactWaterfall";
import { names, type Check } from "./freeEmail";

export type BusinessPhone = { number: string; kind: "office" | "leasing" | "work"; source: string };
export type Candidate = { email: string; source: string };
export type Evidence = {
  phone?: BusinessPhone;
  alternate?: Candidate;
  hold?: "risk" | "unsure" | "invalid" | "blocked";
};
export type ScoutInput = { name: string; email: string; why: string; county: string };
export type Review = {
  status: "pending" | "valid" | "invalid" | "unsure" | "blocked" | "unavailable";
  provider?: string;
  checkedAt?: number;
  score: number;
  reason: string;
  alternate?: Candidate & { provider: string };
  phone?: BusinessPhone;
};

export function publicSource(s: string) {
  if (s.length > 1024 || !/^https?:\/\//i.test(s) || /[\s\\]/.test(s)) return false;
  try {
    const u = new URL(s);
    return !u.username && !u.password && !u.port && /^[a-z0-9.-]+\.[a-z]{2,}$/.test(u.hostname)
      && !/\.(local|internal|localhost)$/.test(u.hostname);
  } catch { return false; }
}

export function businessPhone(raw: string) {
  const n = validPhone(raw);
  return n && "+1" + n;
}

// Only evidence from an organization's own website can be auto-extracted.
// Directory and shared webmail matches require separate human/agent research.
// Never request a user-provided URL. Search text is data only.
export function businessEvidence(input: ScoutInput, pages: { url: string; title: string; text: string }[]): Evidence {
  const host = input.email.split("@")[1]?.toLowerCase();
  if (!host || /^(gmail|aol|outlook|hotmail|yahoo|icloud|live|protonmail)\./.test(host)) return {};
  const words = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g," ").trim();
  const name = words(input.name.split(/ [–—-] /)[0]);
  if (name.length < 4) return {};
  const result: Evidence = {};
  for (const { url, title, text } of pages) {
    if (!publicSource(url) || new URL(url).hostname.replace(/^www\./,"") !== host ||
        !(" " + words(title + " " + text) + " ").includes(" " + name + " ")) continue;
    for (const line of text.split(/\n/)) {
      if (/emergency|after hours|fax|cell|mobile|personal|recruit|hiring|career|privacy|abuse|human resources|unsubscribe/i.test(line)) continue;
      const office = line.match(/\b(main (?:office|line)|office(?: phone)?|leasing(?: office)?|business phone)\s*[:–-]?\s*((?:\+?1[-. ]?)?\(?\d{3}\)?[. -]\d{3}[. -]\d{4})\b/i);
      const number = office && businessPhone(office[2]);
      if (!result.phone && office && number)
        result.phone = { number, kind: /leasing/i.test(office[1]) ? "leasing" : "office", source: url };
      if (!/leasing|property manag|maintenance|operations|vendor|business inquir|general manager/i.test(line)) continue;
      for (const m of line.matchAll(/[\w.+%-]+@[\w.-]+\.[a-z]{2,}/gi)) {
        const email = validEmail(m[0]);
        if (!result.alternate && email && email !== input.email && email.split("@")[1] === host &&
            !/^(?:info|admin|support|noreply|no-reply|office|sales|hr|billing|press)@/.test(email))
          result.alternate = { email, source: url };
      }
    }
  }
  return result;
}

// This is a review order, not a prediction of response or a confidence percentage.
// Alternate recipients stay separate so a personalized message cannot silently change addressee.
function priority(input: ScoutInput, valid: boolean, phone: boolean, alternate: boolean) {
  if (!valid) return { score: alternate ? 25 : phone ? 10 : 0,
    reason: alternate ? "Check the alternative and rewrite the greeting before changing recipients."
      : phone ? "Confirm vendor routing with the business. Hold this email." : "Hold for review." };
  const fit = (input.name + " " + input.why).replace(/https?:\/\/\S+/g,"");
  const [base, reason] =
    /director of operations|maintenance director|vendor coordinator|facilities manager/i.test(fit)
      ? [90, "Named operations or facilities role"] :
    /\bproperty management\b|manages? (?:\w+ ){0,3}(?:rental|homes|properties)|rental management/i.test(fit)
      ? [82, "Rental management contact"] :
    /on.site maintenance|turnovers?|make.ready|move.outs?/i.test(fit)
      ? [75, "Maintenance or turnover work mentioned"] :
    /apartments?|furnished|lease|lodg(e|ing)|rental/i.test(fit)
      ? [65, "Rental activity. Confirm who hires vendors"] : [50, "Verified address. Review the business fit"];
  const caution = /reconfirm|older records|different operator|directory address|referral only|guest services|former operator/i.test(fit);
  return { score: base + (phone ? 4 : 0) - (caution ? 12 : 0),
    reason: reason + (caution ? ". Confirm current routing." : ".") };
}

export type ReviewTools = {
  verify: (email: string) => Promise<Check>;
  discover: () => Promise<Evidence>;
  eligible: (email: string) => Promise<boolean>;
  now: () => number;
};

export async function reviewScout(input: ScoutInput, hints: Evidence, tools: ReviewTools): Promise<Review> {
  const blocked: Review = { status: "blocked", score: 0, reason: "Excluded from contact research. Keep on hold." };
  if (hints.hold === "blocked" || validEmail(input.email) !== input.email || !await tools.eligible(input.email)) return blocked;
  // Same normalized, cached mailbox path as Find phones & emails. No paid
  // fallback or personal skip trace, even on a quota or network failure.
  const checks = mailboxChecks(tools.verify, { connected: false, name: "off", verify: async () => "unknown" }, async () => true);
  const check = async (email: string): Promise<Check> => {
    try { return await checks.verify(email); } catch { return { verdict: "pause" }; }
  };
  const saved = hints.hold ? undefined : await check(input.email);
  if (saved?.suppressBusiness) return { ...blocked, provider: saved.provider && names[saved.provider], checkedAt: tools.now() };
  const status = hints.hold === "invalid" ? "invalid" : hints.hold ? "unsure" :
    saved?.verdict === "pause" || !saved?.provider ? "unavailable" : saved.verdict;
  const valid = status === "valid";
  let found: Evidence = {};
  if (!hints.phone || (!valid && !hints.alternate)) {
    try { found = await tools.discover(); } catch { /* the original verdict still stands */ }
  }
  const route = hints.phone ?? found.phone;
  const phone = route && publicSource(route.source) && businessPhone(route.number) === route.number ? route : undefined;
  const alt = hints.alternate ?? found.alternate;
  let alternate: Review["alternate"];
  if (!valid && alt && validEmail(alt.email) === alt.email && alt.email !== input.email &&
      publicSource(alt.source) && await tools.eligible(alt.email)) {
    const other = await check(alt.email);
    if (!other.suppressBusiness && other.verdict === "valid" && other.provider) alternate = { ...alt, provider: names[other.provider] };
  }
  return { status, provider: saved?.provider ? names[saved.provider] : hints.hold ? "Prior safety hold" : undefined,
    checkedAt: saved?.provider ? tools.now() : undefined, phone, alternate,
    ...priority(input, valid, !!phone, !!alternate) };
}
