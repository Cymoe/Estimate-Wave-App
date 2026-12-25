// Homes bought with cash, and the agents who represented the buyers. BatchData says which homes' last purchase was
// all cash (a deed with no loan recorded, so now and then it is wrong); who the buyer's agent was is on the sold
// home's page, which a person opens and reads. Pure: no Convex.
import { realtorName, OwnerGrouper } from "./outreach";
import { BATCH_COUNTIES, isoDay, type BatchCounty } from "./batchProperty";
import { isCompanyOwner, nameKey } from "./parcels";

/** The counties on the page, by what people call them. */
export const CASH_COUNTIES = { Midland: "Midland", Ector: "Odessa" } as const;
export type CashCounty = keyof typeof CASH_COUNTIES;

/** The most homes one search may return, and so bill for. */
export const MAX_TAKE = 100;
/** How far back a first search looks. */
export const LOOK_BACK_DAYS = 365;

/** Homes whose last purchase was cash, sold since a day ("quicklists" and "Time-window prompts" in BatchData's reference). */
export const cashSearchBody = (county: BatchCounty, since: string, skip: number, take: number) => ({
  searchCriteria: {
    query: BATCH_COUNTIES[county],
    general: { propertyTypeCategory: { equals: "Residential" } },
    sale: { lastSaleDate: { minDate: since } },
    quickLists: ["cash-buyer"],
  },
  options: { skip, take },
});

export type CashSaleRow = {
  homeId: string;
  address: string;
  city?: string;
  zip?: string;
  soldOn: string;
  buyer: string;
  buyerKey: string;
  mailing: { address?: string; city?: string; state?: string; zip?: string };
};

const obj = (x: unknown): Record<string, unknown> => (x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : {});
const upper = (x: unknown) => (typeof x === "string" && x.trim() ? x.replace(/\s+/g, " ").trim().toUpperCase() : undefined);
const present = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v)) as T;

/** The buyer as the county's roll writes people, last name first, which is how the lookups read an owner's name. */
function buyerName(owner: Record<string, unknown>): string | undefined {
  const names = (Array.isArray(owner.names) ? owner.names : []).map(obj);
  const full = upper(owner.fullName) ?? upper(names[0]?.full);
  if (!full || isCompanyOwner(full)) return full;
  const people = names.flatMap((n) => {
    const [first, last] = [upper(n.first), upper(n.last)];
    return first && last ? [[last, first, upper(n.middle)].filter(Boolean).join(" ")] : [];
  });
  return people.length ? [...new Set(people)].join(" & ") : full;
}

/** One home a search returned. Nothing without an address, a buyer and a sale date, or when BatchData says it wasn't cash. */
export function cashSale(property: unknown, now = Date.now()): CashSaleRow | undefined {
  const p = obj(property);
  const at = obj(p.address);
  const owner = obj(p.owner);
  const mail = obj(owner.mailingAddress);
  const sale = obj(obj(p.sale).lastSale);
  const id = typeof p._id === "string" ? p._id : undefined;
  const address = upper(at.street);
  const buyer = buyerName(owner);
  const soldOn = isoDay(sale.saleDate, now) ?? isoDay(sale.recordingDate, now);
  if (!id || !address || !buyer || !soldOn || obj(p.quickLists).cashBuyer === false) return undefined;
  const zip = (x: unknown) => (typeof x === "string" ? x.match(/^\d{5}/)?.[0] : undefined);
  const mailing = present({ address: upper(mail.street), city: upper(mail.city), state: upper(mail.state), zip: zip(mail.zip) });
  return present({ homeId: `bd:${id}`, address, city: upper(at.city), zip: zip(at.zip), soldOn, buyer, buyerKey: OwnerGrouper.keyFor({ owner: buyer, mailing }) ?? nameKey(buyer), mailing });
}

/** Zillow's page for an address, for a person to open. */
export const zillowUrl = (s: { address: string; city?: string; zip?: string }) =>
  `https://www.zillow.com/homes/${encodeURIComponent([s.address, s.city, `TX ${s.zip ?? ""}`.trim()].filter(Boolean).join(", ")).replace(/%20/g, "-").replace(/%2C/g, ",")}_rb/`;

/** The last names a typed name could have: "Ana De Leon Jr." is LEON or DE LEON. */
export function lastNames(name: string): string[] {
  const words = nameWords(name);
  return words.length < 2 ? [] : [words[words.length - 1], ...(words.length > 2 ? [words.slice(-2).join(" ")] : [])];
}
const nameWords = (name: string) => name.toUpperCase().replace(/\./g, "").replace(/[^A-Z' -]+/g, " ").replace(/\b(JR|SR|II|III|IV)\s*$/, "").split(/\s+/).filter(Boolean);

type Licensed = { name: string; first?: string; last?: string };
/** How sure a license holder is the person typed: "same" first and last name, "maybe" when only the first letter agrees (Mike and Michael). */
export function sameAgent(typed: string, r: Licensed): "same" | "maybe" | undefined {
  const words = nameWords(typed);
  if (words.length < 2 || !r.first || !r.last || !lastNames(typed).includes(r.last.toUpperCase())) return undefined;
  const first = r.first.toUpperCase();
  return first.split(" ")[0] === words[0] ? "same" : first[0] === words[0][0] ? "maybe" : undefined;
}

type Sale = { soldOn: string; buyer: string; buyerKey: string; agent?: { name: string; licenseNumber?: string; brokerage?: string } };
export type CashAgent = { key: string; name: string; licenseNumber?: string; brokerage?: string; deals: number; latest: string };
export type CashBuyer = { key: string; buyer: string; homes: number; latest: string };

const most = <T extends { latest: string }>(size: (x: T) => number) => (a: T, b: T) => size(b) - size(a) || b.latest.localeCompare(a.latest);

/** The agents who represented cash buyers, the most deals first. */
export function rankAgents(sales: Sale[]): CashAgent[] {
  const by = new Map<string, CashAgent>();
  for (const { agent, soldOn } of sales) {
    if (!agent?.name) continue;
    const key = agent.licenseNumber ?? nameKey(agent.name);
    const a = by.get(key) ?? { key, name: agent.name, licenseNumber: agent.licenseNumber, brokerage: agent.brokerage, deals: 0, latest: soldOn };
    by.set(key, { ...a, deals: a.deals + 1, latest: a.latest > soldOn ? a.latest : soldOn });
  }
  return [...by.values()].sort(most((a) => a.deals));
}

/** The cash buyers, the most homes first. */
export function rankBuyers(sales: Sale[]): CashBuyer[] {
  const by = new Map<string, CashBuyer>();
  for (const { buyer, buyerKey: key, soldOn } of sales) {
    const b = by.get(key) ?? { key, buyer, homes: 0, latest: soldOn };
    by.set(key, { ...b, homes: b.homes + 1, latest: b.latest > soldOn ? b.latest : soldOn });
  }
  return [...by.values()].sort(most((b) => b.homes));
}

const month = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
export const whyAgent = (a: CashAgent) => `Represented ${a.deals} cash ${a.deals === 1 ? "buyer" : "purchases"}, latest ${month(a.latest)}`;
export const whyBuyer = (b: CashBuyer) => `Bought ${b.homes} ${b.homes === 1 ? "home" : "homes"} with cash, latest ${month(b.latest)}`;
export const agentName = (r: Licensed) => realtorName(r);
