// No network or billing credentials. The provider's own free balance must
// also be checked at handoff. A row reserves the worst case for both fields.
export const providers = [
  {
    id: "leadpost",
    name: "LeadPost",
    cap: 1000,
    perRow: 7,
    monthly: true,
    property: false,
    url: "https://try.leadpost.com/data-enrichment",
    unit: "credits",
    hint: "Use Enrichment with name and mailing address. Select only phone (2 credits) and email (5). Disable overages.",
  },
  {
    id: "spur",
    name: "Spur",
    cap: 100,
    perRow: 3,
    monthly: true,
    property: true,
    url: "https://usespur.com/skip-tracing",
    unit: "credits",
    hint: "Import the CSV. Choose one owner skip trace source at 2–3 credits. Turn off extra lookups, sends and automations.",
  },
  {
    id: "propwire",
    name: "PropWire",
    cap: 10,
    perRow: 1,
    monthly: true,
    property: true,
    url: "https://propwire.com/investors",
    unit: "traces",
    hint: "Find each parcel in PropWire. Confirm the owner and mailing address before using a free Basic trace. Enter the results here.",
  },
  {
    id: "usaskips",
    name: "USASkips",
    cap: 25,
    perRow: 1,
    monthly: false,
    property: false,
    url: "https://usaskips.com/free-skip-tracing/",
    unit: "credits",
    hint: "Upload one CSV job on the free account. Map the owner reference to ID and use the mailing address. No top-ups.",
  },
  {
    id: "leadsbyalex",
    name: "Leads by Alex",
    cap: 500,
    perRow: 20,
    monthly: false,
    property: false,
    url: "https://leadsbyalex.com/docs/skiptrace",
    unit: "bonus cents",
    hint: "Use the signup bonus only ($5 = 500 cents). Upload your CSV at 20 cents per lead. Leave auto-tracing and paid add-ons off.",
  },
] as const;
export type IndividualProvider = (typeof providers)[number];
export type IndividualRow = {
  ref: string;
  first: string;
  last: string;
  address: string;
  city: string;
  state: string;
  zip: string;
  property?: string;
  parcel?: string;
  county?: string;
  phoneNeeded: boolean;
  emailNeeded: boolean;
};
export type ReturnedContact = { ref: string; phone?: string; email?: string; blocked?: boolean };
export function availableRows(p: IndividualProvider, freeUnits: number, reserved: number) {
  return Number.isSafeInteger(freeUnits) && freeUnits > 0 && freeUnits <= p.cap
    ? Math.max(0, Math.floor(Math.min(freeUnits, p.cap - reserved) / p.perRow))
    : 0;
}
export function validPhone(input: string) {
  const n = input.replace(/[\s().-]/g, "").replace(/^\+?1(?=\d{10}$)/, "");
  return /^[2-9]\d{2}[2-9]\d{6}$/.test(n) ? n : undefined;
}
export function validEmail(input: string) {
  const e = input.trim().toLowerCase();
  return e.length <= 254 &&
    /^[a-z0-9][a-z0-9._%+'-]{0,63}@(?:[a-z0-9][a-z0-9-]*\.)+[a-z]{2,63}$/.test(e) &&
    !e.includes("..") &&
    !e.includes(".@")
    ? e
    : undefined;
}
