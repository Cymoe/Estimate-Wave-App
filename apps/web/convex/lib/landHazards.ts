// How much of a piece of Midland land each flood zone and wetland covers. The federal flood map has little digital data
// for Midland, so the flood zones are the City of Midland's own (the same public ArcGIS as its parcels, drawn for the
// whole county). The wetlands are the U.S. Fish and Wildlife Service's National Wetlands Inventory. A guide from public
// maps, not a survey. The browser uses this file too: the overlaps themselves are worked out in landCoverage.ts.

export const HAZARDS = ["floodway", "flood100", "flood500", "playa", "wetland"] as const;
export type HazardKey = (typeof HAZARDS)[number];
export const HAZARD_LABELS: Record<HazardKey, string> = {
  floodway: "Floodway", flood100: "100-year flood zone", flood500: "500-year flood zone", playa: "Playa lake", wetland: "Wetland",
};
/** The percent of the parcel each one covers. One not listed doesn't touch it. No object at all: not checked. */
export type Hazards = Partial<Record<HazardKey, number>>;
/** out: leave land with it off the list. only: keep just the land with it. */
export type HazardRules = Partial<Record<HazardKey, "out" | "only">>;

/** Bumped when what a check reads or keeps changes, so the deploy's check runs again. */
export const HAZARD_VERSION = 1;
export const HAZARD_SOURCE = "midland-land-hazards";

/** A definition's hazard rules against one parcel. Land never checked is left off unless it was asked for. */
export function matchesHazards(
  hazards: Hazards | undefined,
  { landHazards, hazardMinPercent = 0, includeUnchecked }: { landHazards?: HazardRules; hazardMinPercent?: number; includeUnchecked?: boolean },
) {
  const rules = Object.entries(landHazards ?? {}) as [HazardKey, "out" | "only"][];
  if (!rules.length) return true;
  if (!hazards) return Boolean(includeUnchecked);
  return rules.every(([key, rule]) => {
    const percent = hazards[key];
    return (percent !== undefined && percent >= hazardMinPercent) === (rule === "only");
  });
}
