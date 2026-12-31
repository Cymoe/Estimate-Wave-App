/** A real estate account finds owners to buy from. It has its own menu and none of the estimating pages. */
export const isRealEstate = (org?: { accountType?: string } | null) => org?.accountType === 'real_estate';

export const RE_SELLERS = '/outreach?sellers=1&view=wholesale';
export const RE_FILTER = '/outreach?sellers=1';
export const RE_BUYERS = '/outreach?sellers=1&view=cash';
export const RE_LISTS = '/outreach';
export const RE_DEALS = '/outreach?view=deals';
export const RE_BRING = '/outreach?view=bring';

/** Where the account opens. Seller records are for Webb Leads staff, so anybody else starts on the saved lists. */
export const realEstateHome = (staff: boolean) => (staff ? RE_SELLERS : RE_LISTS);
