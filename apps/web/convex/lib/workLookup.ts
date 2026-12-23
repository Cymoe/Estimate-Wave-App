// Evidence stays in this worker. Only the selected request goes to the
// finder and its encrypted receipt. A related company never replaces the
// owner on the contact, on a skip trace, or in another field.
import type { TraceInput, Vendor } from "./skipTrace";
import { workName, type WorkIdentity } from "./workIdentity";
import { sha256 } from "./oauth";

export const isWorkFinder = (source: string) => source === "leadmagic" || source === "hunter";

export function workLookup(allowed: (identity: string, address: string) => Promise<boolean>) {
  let matched: WorkIdentity | undefined;
  let stamp: string | undefined;
  function record(value: WorkIdentity, identity: string) {
    matched = value;
    stamp = identity;
  }

  function prepare(input: TraceInput, source: string) {
    const name = workName(input.person);
    if (!input.company || !name)
      return "Confirm the decision maker’s full name and role first";
    if (!matched || !stamp || matched.person !== input.person?.name)
      return "No confirmed business website for this person";
    return {
      first: name.first, last: name.last, domain: matched.domain, company: matched.company,
      ...(source === "leadmagic" && matched.profileUrl ? { profileUrl: matched.profileUrl } : {}),
    };
  }

  function protect(finder: Vendor): Vendor {
    if (!isWorkFinder(finder.name)) return finder;
    return {
      ...finder,
      applies(input) {
        const target = prepare(input, finder.name);
        return typeof target === "string" ? target : undefined;
      },
      async trace(input, field) {
        const target = prepare(input, finder.name);
        if (typeof target === "string" || !stamp) return {};
        const result = await finder.trace({ ...input, workEmail: target }, field);
        const address = result.emails?.[0]?.email;
        if (address && !await allowed(stamp, address.trim().toLowerCase())) return {};
        return result;
      },
    };
  }

  async function attempt(source: string, input: TraceInput) {
    if (!isWorkFinder(source)) return;
    const target = input.workEmail;
    if (!target || !stamp) throw new Error("Work email evidence is missing.");
    // Key the actual finder input, regardless of contact, list, budget,
    // or legal suffix on the owner. A profile improves a
    // name search. Losing the profile must not buy a weaker search later.
    const digest = (parts: string[]) => sha256(JSON.stringify([source, target.domain, ...parts].map(v => v.trim().toLowerCase())));
    const nameKey = await digest(["name", target.first, target.last]);
    const key = target.profileUrl ? await digest(["profile", target.profileUrl]) : nameKey;
    return { identity: stamp, key, nameKey };
  }
  return { record, protect, attempt };
}
