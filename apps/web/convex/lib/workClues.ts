// Stored LeadOcean employers and the sign at a parcel are leads for a local
// comparison only. Neither is a confirmed operating name or a search term.
import { brand } from "./freeDiscovery";
import type { Portfolio } from "./investorDiscovery";
import { assessLeadOcean } from "./leadOceanMatch";
import { readEvidence, type EvidenceScope } from "./oceanEvidence";
import { officerPlan } from "./officerSearch";
import type { TraceInput } from "./skipTrace";

function safeCompany(raw: unknown) {
  if (typeof raw !== "string" || !/^[\p{L} .,'’&()-]{3,110}$/u.test(raw)) return;
  const key = brand(raw);
  if (
    key.length < 4 ||
    /^(?:REAL ESTATE|PROPERTIES|HOLDINGS|INVESTMENTS|MANAGEMENT|UNKNOWN|NONE|REDACTED|SELF EMPLOYED)$/.test(key)
  )
    return;
  return raw.trim();
}

export async function savedEmployerClues(
  input: TraceInput,
  portfolio: Portfolio,
  scope: EvidenceScope,
  box: string,
): Promise<string[]> {
  const saved = await readEvidence(scope, box).catch(() => undefined);
  if (!saved || !Array.isArray(saved.rows)) return [];
  // Reapply the existing name, place, suppression and identity-conflict
  // checks to the original facts. Never promote a probable profile.
  const { decisions, ambiguous } = assessLeadOcean(input, portfolio, saved.rows, saved.thin);
  if (ambiguous) return [];
  const names = new Map<string, string>();
  for (const [i, d] of decisions.entries()) {
    if (d.confidence === "rejected" || !d.signals?.some((s) => s === "fullName" || s === "partialName")) continue;
    const row = saved.rows[i] as {
      contact_data?: {
        contact_current_experiences?: { company_name?: unknown; job_title?: string; current?: boolean; end_date?: string }[];
      };
    };
    const jobs = row.contact_data?.contact_current_experiences;
    if (!Array.isArray(jobs)) continue;
    for (const job of jobs) {
      const name = safeCompany(job?.company_name);
      if (
        !name ||
        job.end_date ||
        (job.current != null && job.current !== true) ||
        /\b(former|retired|previous|agent|attorney|assistant|counsel|nominee)\b/i.test(job.job_title ?? "")
      )
        continue;
      names.set(brand(name), name);
    }
  }
  // Too many possible employers is ambiguous. Don't choose by order.
  return names.size <= 4 ? [...names.values()] : [];
}

// Two operating-name searches at most, plus one public profile search.
// The allowlist excludes addresses, phones, URLs and search operators.
// Use independently linked filings only, never send private profile facts.
export function workQueries(input: TraceInput, portfolio: Portfolio) {
  const plan = officerPlan(input, portfolio);
  if (!plan) return [];
  const names = new Map<string, string>();
  const linked = [input.person?.via, ...(portfolio.aliases ?? []), ...portfolio.peers, input.company];
  for (const name of linked) {
    // Search the trade name on its own, not a quoted legal-name-plus-DBA phrase.
    const parts = name?.split(/\b(?:d[./ ]*b[./ ]*a|doing business as)\b\.?/i) ?? [];
    for (const raw of parts.reverse()) {
      const company = safeCompany(raw);
      if (company) names.set(brand(company), company);
      if (names.size === 2) break;
    }
    if (names.size === 2) break;
  }
  const queries = [...names.values()].map((name) => '"' + plan.short + '" "' + name + '" leadership team owner');
  if (names.size) queries.push('site:linkedin.com/in/ "' + plan.short + '" "' + [...names.values()][0] + '"');
  return queries;
}
