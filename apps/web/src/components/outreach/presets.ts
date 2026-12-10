// The ready-made Outreach lists: the + sheet's rows and the empty page's cards.

import type { OutreachDefinition } from '../../lib/api';

export type Preset = {
  label: string;
  /** Built from a city's own records (permits, code cases, certificates of occupancy): only where that city is connected. */
  needsRecords?: true;
  /** One short line for the card on the empty Outreach page. */
  blurb: string;
  definition: OutreachDefinition;
  explanation: string;
};

const COUNTY = 'Midland';

/**
 * The counties a list can be of, for the + sheet's county switch. `ready`: its
 * owners are in, so lists can be built there (the others show as coming soon).
 * `records`: the city's own permits and code cases are connected too. More
 * are added here as they come in.
 */
export const COUNTIES: Array<{ name: string; label: string; ready: boolean; records: boolean }> = [
  { name: 'Midland', label: 'Midland County, TX', ready: true, records: true },
  { name: 'Ector', label: 'Ector County, TX (Odessa)', ready: false, records: false },
  { name: 'Lubbock', label: 'Lubbock County, TX', ready: false, records: false },
  { name: 'Taylor', label: 'Taylor County, TX (Abilene)', ready: false, records: false },
];

/** A ready-made list's filter, for the county picked. */
export const forCounty = (p: Preset, county: string): Preset['definition'] => ({ ...p.definition, county });
const NO_PHONES = 'Names and mailing addresses; no phone numbers.';

/** The ready-made lists, in three short rows so a heading finds the row and the row finds the list. One tap builds the exact filter, no guessing from words. */
export const GROUPS: Array<{ heading: string; presets: Preset[] }> = [
  {
    heading: 'Commercial and investors',
    presets: [
      { label: 'Owners of 3+ commercial buildings', blurb: 'Landlords with several buildings, so several roofs and systems', definition: { county: COUNTY, who: 'portfolio', minParcels: 3 }, explanation: `One owner, several storefronts or buildings: the landlord whose roofs and systems come due in turn, most buildings first. ${NO_PHONES}` },
      { label: 'Large property owners', blurb: 'Commercial buildings worth $2M or more', definition: { county: COUNTY, who: 'commercial', minValueCents: 200_000_000 }, explanation: `Owners of a commercial or industrial building appraised at $2M or more, the most valuable first. ${NO_PHONES}` },
      { label: 'Big portfolios (5+ buildings)', blurb: 'One owner, five or more commercial buildings', definition: { county: COUNTY, who: 'portfolio', minParcels: 5 }, explanation: `Owners of five or more commercial buildings, most buildings first, then by what they're worth. ${NO_PHONES}` },
      { label: 'Shopping center owners', blurb: 'Owners of commercial buildings, biggest holdings first', definition: { county: COUNTY, who: 'commercial' }, explanation: `Owners of commercial buildings on the roll, biggest holdings first. ${NO_PHONES}` },
      { label: 'New businesses moving in', blurb: 'Tenants who moved into a space in the last year', needsRecords: true, definition: { county: COUNTY, who: 'occupant' }, explanation: 'Businesses that moved into a space they don\'t own in the last year, newest first: from certificates of occupancy, the tenant named on a build-out permit, and state sales-tax permits. Phones on their permits come along free.' },
      { label: 'Apartment owners', blurb: 'Owners of apartment and multifamily buildings', definition: { county: COUNTY, who: 'multifamily' }, explanation: `Owners of apartment buildings and multifamily, biggest holdings first. ${NO_PHONES}` },
      { label: 'Company investors with 5+ properties', blurb: 'Companies holding five or more Midland properties', definition: { county: COUNTY, who: 'investor', companyOwned: true, minParcels: 5 }, explanation: `Companies holding five or more Midland properties, most first. ${NO_PHONES}` },
      { label: 'One address, many owners', blurb: 'Property managers, and one person behind several companies', definition: { county: COUNTY, who: 'manager' }, explanation: `Addresses that receive the tax bills for several owners' properties: a property manager's office, or one person whose different companies all mail to the same place. One call can reach every property behind it. ${NO_PHONES}` },
    ],
  },
  {
    heading: 'Storage and industrial',
    presets: [
      { label: 'Storage facility owners', blurb: 'Self-storage, mini-storage and RV storage owners', definition: { county: COUNTY, who: 'storage' }, explanation: `Owners of self-storage properties (mini-storage, RV and boat storage), whoever holds the most first, with the name on the sign where the owner is an LLC and when they last bought one. ${NO_PHONES}` },
      { label: 'Storage buyers, last 5 years', blurb: 'Who has been buying storage properties lately', definition: { county: COUNTY, who: 'storage', deedWithinDays: 1826 }, explanation: `Owners who took the deed to a storage property in the last five years: the buyers, whoever holds the most first. Texas keeps sale prices private, so how they paid isn't on record. ${NO_PHONES}` },
      { label: 'Industrial building owners', blurb: 'Warehouses, shops, yards and industrial sites', definition: { county: COUNTY, who: 'industrial' }, explanation: `Owners of industrial buildings and warehouses, whoever holds the most first, each with when they last bought one. ${NO_PHONES}` },
      { label: 'Industrial buyers, last 5 years', blurb: 'Who has been buying industrial buildings lately', definition: { county: COUNTY, who: 'industrial', deedWithinDays: 1826 }, explanation: `Owners who took the deed to an industrial building or warehouse in the last five years: the buyers, whoever holds the most first. Texas keeps sale prices private, so how they paid isn't on record. ${NO_PHONES}` },
      { label: 'Past storage owners', blurb: 'Who sold a storage property, and to whom', needsRecords: true, definition: { county: COUNTY, who: 'storage_seller' }, explanation: `Everyone the deed records show sold a storage property: what they sold, who bought it and when, the newest sale first. One who still owns property in the county comes with a mailing address; one who doesn't is a name to look up. ${NO_PHONES}` },
      { label: 'Past industrial owners', blurb: 'Who sold an industrial building, and to whom', needsRecords: true, definition: { county: COUNTY, who: 'industrial_seller' }, explanation: `Everyone the deed records show sold an industrial building or warehouse: what they sold, who bought it and when, the newest sale first. One who still owns property in the county comes with a mailing address; one who doesn't is a name to look up. ${NO_PHONES}` },
    ],
  },
  {
    heading: 'Buyers and sellers',
    presets: [
      { label: 'Most active buyers', blurb: 'Bought 2 or more properties in the last 2 years', needsRecords: true, definition: { county: COUNTY, who: 'active_buyer' }, explanation: `Owners the deed records show bought two or more properties in the last two years, most bought first: investors fixing up one place after another. Their sheet shows what they bought, from whom, and what they sold. ${NO_PHONES}` },
      { label: 'Flippers', blurb: 'Bought and resold within 2 years', needsRecords: true, definition: { county: COUNTY, who: 'flipper' }, explanation: `Owners who resold a property within two years of buying it, in the last three years, most resales first: fix-and-flip investors who need fast work every time. Their sheet shows each sale and how long they held it. ${NO_PHONES}` },
      { label: 'Past commercial owners', blurb: 'Who sold a commercial building in the last 2 years', needsRecords: true, definition: { county: COUNTY, who: 'commercial_seller' }, explanation: `Everyone the deed records show sold a commercial building (shops, offices, warehouses) in the last 2 years: what they sold, who bought it and when, the newest sale first. People with cash from a sale, often looking for the next one. One who still owns property in the county comes with a mailing address; one who doesn't is a name to look up. ${NO_PHONES}` },
      { label: 'Past apartment owners', blurb: 'Who sold apartments in the last 2 years', needsRecords: true, definition: { county: COUNTY, who: 'multifamily_seller' }, explanation: `Everyone the deed records show sold an apartment building or duplex in the last 2 years: what they sold, who bought it and when, the newest sale first. One who still owns property in the county comes with a mailing address; one who doesn't is a name to look up. ${NO_PHONES}` },
      { label: 'Recent home sellers', blurb: 'Who sold a house in the last 2 years', needsRecords: true, definition: { county: COUNTY, who: 'home_seller' }, explanation: `Everyone the deed records show sold a house in the last 2 years: which house, who bought it and when, the newest sale first. Mostly people who moved; the ones who still own property here (a landlord, or a new home in town) come with a mailing address. ${NO_PHONES}` },
    ],
  },
  {
    heading: 'Homeowners',
    presets: [
      { label: 'Likely to sell', blurb: 'Homeowners showing signs they may sell soon', definition: { county: COUNTY, who: 'likely_seller' }, explanation: `Homeowners scored on public signs they may sell: an estate or heirs on the deed, probate, tax-delinquent, divorce or lis pendens filings staff uploaded, moved out (homestead dropped), mail returned to the district, code violations and dilapidated houses, an owner out of state, over 65 and owned for years, a landlord with 5+ homes. Most signs first, each with why. Homes posted for foreclosure are left out. ${NO_PHONES}` },
      { label: 'Code violations', blurb: 'Owners the city cited in the last two years', needsRecords: true, definition: { county: COUNTY, who: 'violation' }, explanation: `Owners the city cited in the last two years, newest case first, with the trade each case calls for. ${NO_PHONES}` },
      { label: 'Stalled permits', blurb: 'Permits that expired before the work was finished', needsRecords: true, definition: { county: COUNTY, who: 'stalled' }, explanation: `Owners whose permit expired before the work was finished, newest first. ${NO_PHONES}` },
      { label: 'Landlords with 3+ rental homes', blurb: 'Small landlords: repeat work, and they say yes fast', definition: { county: COUNTY, who: 'investor', minParcels: 3, minRentals: 3 }, explanation: `People and their LLCs renting out three or more Midland homes, most homes first: repeat roofs, HVAC and turnovers. ${NO_PHONES}` },
      { label: 'Owned 20+ years', blurb: 'Homes held long enough to need a roof, HVAC, or a remodel', definition: { county: COUNTY, who: 'long_owned', ownedForDays: 7305 }, explanation: `Owner-occupied homes held twenty years or more, longest first. ${NO_PHONES}` },
      { label: 'Recent buyers', blurb: 'New owners from the last year, often fixing things up', definition: { county: COUNTY, who: 'recent_buyer' }, explanation: `Owners who took their deed in the last year, newest first. ${NO_PHONES}` },
      { label: 'Absentee owners', blurb: 'Owners who live somewhere else', definition: { county: COUNTY, who: 'absentee' }, explanation: `Owners whose tax bill goes to another address, most properties first. ${NO_PHONES}` },
      { label: 'Homes over $1M', blurb: 'Owner-occupied homes appraised over $1M', definition: { county: COUNTY, who: 'wealthy', minValueCents: 100_000_000 }, explanation: `Owner-occupied homes appraised over $1M, highest first. ${NO_PHONES}` },
    ],
  },
  {
    heading: 'Land',
    presets: [
      { label: 'Vacant lot owners', blurb: 'Empty lots in town, and builders\' unsold lots', needsRecords: true, definition: { county: COUNTY, who: 'land', land: 'lot' }, explanation: `Owners of vacant lots (nothing built on them yet), whoever holds the most first, with the acres and when they last bought one. Cities, schools and churches are left out. ${NO_PHONES}` },
      { label: 'Lots outside the flood zones', blurb: 'Vacant lots that touch no flood zone or wetland', needsRecords: true, definition: { county: COUNTY, who: 'land', land: 'lot', clearLand: true }, explanation: `Owners with a vacant lot that touches no flood zone, playa lake or wetland, most lots first. Checked against the City of Midland's flood maps and the national wetlands map: a guide, not a survey. Lots with no shape on the city's map were not checked and are left out. ${NO_PHONES}` },
      { label: 'Ranch and farm land owners', blurb: 'Pasture, farm land and rural acreage', needsRecords: true, definition: { county: COUNTY, who: 'land', land: 'rural' }, explanation: `Owners of farm, ranch and other rural land with no home on it, most acres first. Land with no street address is shown by its legal description. ${NO_PHONES}` },
      { label: 'Land owners with 10+ acres', blurb: 'Anyone holding ten acres or more of open land', needsRecords: true, definition: { county: COUNTY, who: 'land', minAcres: 10 }, explanation: `Owners holding 10 acres or more of land with nothing to live or work in on it, most acres first. ${NO_PHONES}` },
      { label: 'Owners of 3+ land parcels', blurb: 'Developers, land bankers and families with several pieces', needsRecords: true, definition: { county: COUNTY, who: 'land', minParcels: 3 }, explanation: `Owners of three or more pieces of land, most pieces first. ${NO_PHONES}` },
      { label: 'Out-of-state land owners', blurb: 'Land here, mail goes to another state', needsRecords: true, definition: { county: COUNTY, who: 'land', outOfState: true }, explanation: `Land owners whose tax bill goes outside Texas, most pieces first: often inherited or bought to hold. ${NO_PHONES}` },
      { label: 'Land held 20+ years', blurb: 'Bought long ago and still sitting', needsRecords: true, definition: { county: COUNTY, who: 'land', ownedForDays: 7305 }, explanation: `Owners who have held a piece of land for twenty years or more, longest first. ${NO_PHONES}` },
      { label: 'Recent land buyers', blurb: 'Bought land in the last year, often about to build', needsRecords: true, definition: { county: COUNTY, who: 'land', deedWithinDays: 365 }, explanation: `Owners who took the deed to land in the last year, newest first: fences, pads, clearing and new builds follow. ${NO_PHONES}` },
    ],
  },
  {
    heading: 'People who bring work',
    presets: [
      { label: 'Contractors pulling permits', blurb: 'Busy companies on recent permits, with their phones', needsRecords: true, definition: { county: COUNTY, who: 'contractor' }, explanation: 'Companies named on permits in the last 180 days, busiest first; the phone and email on their permits come along free.' },
      { label: 'Architects & engineers', blurb: 'Design firms on recent commercial permits', needsRecords: true, definition: { county: COUNTY, who: 'designer' }, explanation: 'Design firms named on commercial permits in the last 180 days, busiest first; the phone and email on their permits come along free.' },
      { label: 'Realtors', blurb: 'Every licensed agent and broker in Midland County', definition: { county: COUNTY, who: 'realtor' }, explanation: 'Every agent and broker holding an active Texas license in Midland County, with their brokerage; brokers who sponsor agents first, then the longest licensed. The state withholds phones and emails, so the lookups find them.' },
      { label: 'Homebuilders', blurb: 'Builders holding spec homes and lots', definition: { county: COUNTY, who: 'builder' }, explanation: `Homebuilders holding spec homes and lots, most first. ${NO_PHONES}` },
    ],
  },
];

