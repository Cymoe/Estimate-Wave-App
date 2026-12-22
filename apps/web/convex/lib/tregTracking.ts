// Observations describe one physical request. A provider-reported hit is
// neither a match to the owner nor evidence that Outreach saved a field.
export type TregObservation = {
  provider: string;
  route: string;
  outcome: "hit" | "miss" | "unknown" | "error";
};

// Only these public tool IDs can leave the adapter. Never persist a URL,
// arbitrary header, query, result, contact identifier or exception message.
const routes = new Set([
  "treg.companies.enrich", "treg.companies.search", "treg.people.search",
  "treg.people.email.find", "treg.people.email.verify", "treg.people.phone.find",
  "akta.companies.search", "companyenrich.companies.autocomplete", "forager.companies.autocomplete",
  "jobspipe.companies.suggest", "hunter.domain-finder", "crustdata.companies.identify",
  "dropleads.people.search", "quickenrich.people.search", "hlrlookup.people.phone.validate",
]);

// Treg catalog provider slugs only. Never emit an unreviewed label.
const providers = new Set([
  "aiark", "airscale", "akta", "anymailfinder", "apollo", "aviato", "blitzapi",
  "bounceban", "branddev", "companyenrich", "contactout", "crawl4ai", "crustdata", "datagma",
  "datalegion", "descovo", "dropcontact", "dropleads", "enrichlayer", "enrow", "exa",
  "fiber-ai", "filtrat", "filtrat-finder", "findymail", "firmable", "forager", "getleadsio",
  "harvestapi", "hlrlookup", "hunter", "icypeas", "jobspipe", "leadmagic", "leadocean",
  "leadsforge", "limadata", "lusha", "millionphones", "millionverifier", "moltsets", "oceanio",
  "orbisearch", "parallel", "pdl", "predictleads", "prospeo", "quickenrich", "scrubby",
  "sixtyfour", "sumble", "surfe", "thecompaniesapi", "theirstack", "tomba", "trykitt",
  "upcell", "wiza", "zerobounce",
]);

export function knownTregCall({ route, provider }: TregObservation) {
  return routes.has(route) && (route.startsWith("treg.")
    ? provider === "unknown" || providers.has(provider)
    : provider === route.split(".")[0]);
}

function routeOf(input: Parameters<typeof fetch>[0]): string | undefined {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const id = /^https:\/\/treg\.to\/call\/([a-z0-9.-]+):free(?:\?|$)/.exec(url)?.[1];
  return id && routes.has(id) ? id : undefined;
}

type Row = Record<string, unknown>;
const row = (value: unknown): value is Row => !!value && typeof value === "object" && !Array.isArray(value);

// Direct tools return provider-native rows. Count a recognizable result, not
// the later brand, person, location or deliverability decision in freeCompany.
function nativeResult(route: string, body: unknown): TregObservation["outcome"] {
  const text = (x: unknown) => typeof x === "string" && !!x.trim();
  const site = (x: unknown) => typeof x === "string" && /^(?:https?:\/\/)?[a-z0-9.-]+\.[a-z]{2,}\/?$/i.test(x.trim());
  function results(values: unknown, valid: (item: Row) => boolean) {
    if (!Array.isArray(values)) return "unknown";
    if (!values.length) return "miss";
    return values.some((item) => row(item) && valid(item)) ? "hit" : "unknown";
  }
  if (route === "crustdata.companies.identify") {
    if (!Array.isArray(body) || !body.every((x) => row(x) && !x.error && Array.isArray(x.matches))) return "unknown";
    return results(body.flatMap((x) => x.matches), (x) => {
      const info = row(x.company_data) && x.company_data.basic_info;
      return row(info) && text(info.name) && site(info.primary_domain);
    });
  }
  if (!row(body) || body._treg || body.error || body.success === false ||
      (Array.isArray(body.errors) && body.errors.length)) return "unknown";
  switch (route) {
    case "hunter.domain-finder":
      return results(body.data, (x) => text(x.company_name) && site(x.domain));
    case "quickenrich.people.search":
      return results(body.data, (x) => text(x.company_name) && site(x.company_url));
    case "dropleads.people.search":
      return results(row(body.data) && body.data.leads, (x) => text(x.companyName) && text(x.fullName));
    case "hlrlookup.people.phone.validate":
      return results(body.results, (x) => x.error === "NONE" && x.credits_spent === 0 &&
        text(x.detected_telephone_number) && text(x.telephone_number_type));
    case "akta.companies.search":
    case "companyenrich.companies.autocomplete":
    case "forager.companies.autocomplete":
    case "jobspipe.companies.suggest":
      return results(body.data ?? body.items ?? body.results ?? body.candidates, (x) => {
        const [name, domain] = typeof x.text === "string" ? x.text.split(" - ") : [];
        return (text(x.name) || text(name)) && site(x.domain ?? x.website ?? domain);
      });
    default:
      return "unknown";
  }
}

async function classify(route: string, response: Response, provider: string): Promise<TregObservation> {
  const h = response.headers;
  const unknown = { route, provider, outcome: "unknown" } as const;
  if (response.status !== 200 || response.redirected || h.get("X-Treg-Cost-Micro") !== "0" ||
      h.has("X-Treg-Served-Via") || h.has("X-Treg-Error")) {
    return { route, provider, outcome: "error" };
  }
  if (h.has("X-Treg-Ignored-Filters") || h.get("X-Treg-Route-Incomplete") === "true") return unknown;
  const empty = h.get("X-Treg-Result-State") === "empty";
  const id = h.get("X-Treg-Served-By");
  if (!route.startsWith("treg.")) {
    if (id && id !== provider && id !== route) return unknown;
    const outcome = nativeResult(route, await response.clone().json());
    if (empty) return outcome === "hit" ? unknown : { route, provider, outcome: "miss" };
    return { route, provider, outcome };
  }

  if (!id || id.length > 120 || !/^[a-z0-9-]+(?:\.[a-z0-9-]+)*$/.test(id)) return unknown;
  const name = id.split(".")[0];
  if (!providers.has(name)) return unknown;
  const body: unknown = await response.clone().json();
  if (!row(body) || !row(body._treg)) return unknown;
  const meta = body._treg;
  if (meta.served_by !== id || meta.charged_micro !== 0 || meta.incomplete ||
      (meta.ignored_filters != null && (!Array.isArray(meta.ignored_filters) || meta.ignored_filters.length))) return unknown;
  if (meta.outcome === "miss") return { route, provider: name, outcome: "miss" };
  if (meta.outcome === "hit" && !empty && row(body.output) &&
      (route !== "treg.people.email.find" || meta.domain_match === true)) {
    return { route, provider: name, outcome: "hit" };
  }
  return { route, provider: name, outcome: "unknown" };
}

// Place inside any memoization and after local allowance checks so a cache
// hit or skipped operation cannot be recorded as another network request.
export function trackTreg(send: typeof fetch, observe: (item: TregObservation) => void): typeof fetch {
  const emit = (item: TregObservation) => {
    try { observe(item); } catch { /* Diagnostics must never trigger a retry or discard a response. */ }
  };
  return async (input, init) => {
    const route = routeOf(input);
    if (!route) return send(input, init);
    const provider = route.startsWith("treg.") ? "unknown" : route.split(".")[0];
    let response: Response;
    try {
      response = await send(input, init);
    } catch (error) {
      emit({ route, provider, outcome: "error" });
      throw error;
    }
    try {
      emit(await classify(route, response, provider));
    } catch {
      emit({ route, provider, outcome: "unknown" });
    }
    return response;
  };
}
