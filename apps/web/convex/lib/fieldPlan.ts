// Shared by the worker and the read-only explanation under Data sources.
// A rate here is a minimum safe reservation, never permission to call.
export const contactOrder = [
  { id: "leadmagic", label: "LeadMagic", needs: "Work email · verified company site", micros: 19_800 },
  { id: "usaskips", label: "USASkips", needs: "Personal phone or email", micros: 20_000 },
  { id: "usaskips-search", label: "USASkips candidate search", needs: "Optional · missing street", micros: 5_000 },
  { id: "skipreach", label: "Skipreach", needs: "Personal phone or email", micros: 50_000 },
  { id: "millionphones", label: "MillionPhones via Treg", needs: "Name and company", micros: 75_000 },
  { id: "tracerfy", label: "Tracerfy", needs: "Name and street address", micros: 100_000 },
  { id: "fastappend", label: "FastAppend", needs: "Optional · bulk terms only", micros: 100_000 },
  { id: "enformion", label: "EnformionGO", needs: "Name and corroborated address", micros: 250_000 },
  { id: "skipmatch", label: "Skipmatch", needs: "Name with a mailing or rental address", micros: 100_000 },
] as const;

export const contactSource = (name: string) => contactOrder.find(s => s.id === name);
export const extraSource = (name: string) =>
  !!contactSource(name) && !["leadmagic", "tracerfy", "enformion"].includes(name);
export const personalSource = (name: string) => name !== "leadmagic" && !!contactSource(name);

// Each of these buys one reply for a person and address, independent of
// the requested fields. MillionPhones bills by field. A candidate search
// cannot prove who owns a number or mailbox.
export const bundledSources = ["tracerfy", "enformion", "usaskips", "skipreach", "fastappend", "skipmatch"];
/** Bought only for the platform's own lookups, never for a client's. */
export const ownerOnly = (name: string) => name === "skipmatch";

export function orderedContacts<T extends { name: string }>(vendors: T[]): T[] {
  return contactOrder.flatMap(({ id }) => vendors.filter(v => v.name === id));
}
