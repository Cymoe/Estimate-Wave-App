// Which of Midland's parcels touch a flood zone or a wetland. The federal flood map has no digital data for Midland,
// so the flood zones are the City of Midland's own (the same public ArcGIS as its parcels and permits, drawn for the
// whole county); the wetlands are the U.S. Fish and Wildlife Service's National Wetlands Inventory. Nothing here
// measures anything: each mapped area is handed to the city's parcel layer, which answers with the parcels it
// touches. So a mark says "some or all of it", and it is a guide, not a survey.

/** Bumped when what a check reads or keeps changes, so the deploy's check runs again. */
export const HAZARD_VERSION = 1;
export const HAZARD_SOURCE = "midland-land-hazards";

const CITY = "https://services.arcgis.com/0H6bQdxd9223gQB5/arcgis/rest/services";

/** The city's parcel shapes, each under the district's account number. */
export const PARCEL_SHAPES = { layer: `${CITY}/ParcelOwnership/FeatureServer/3`, id: "SU_NUM", wkid: 102739, pageSize: 2000 };

/** Midland County, for the one layer that covers the whole country. */
const COUNTY_BOX = "-102.2972,31.6446,-101.7679,32.1328";

export type Flood = "floodway" | "100" | "500";
export type HazardKind = Flood | "wetland";
export type HazardLayer = {
  kind: HazardKind;
  layer: string;
  /** The spatial reference its shapes are asked for in, and handed to the parcel layer in. */
  wkid: number;
  fields: string;
  /** What narrows a nationwide layer to the county, and trims its shapes' detail. */
  params: Record<string, string>;
};

/** Read in this order; then every parcel with a shape is settled as checked. */
export const HAZARD_LAYERS: HazardLayer[] = [
  { kind: "floodway", layer: `${CITY}/Floodway_Collab/FeatureServer/4`, wkid: 102739, fields: "OBJECTID", params: { geometryPrecision: "0", maxAllowableOffset: "3" } },
  { kind: "100", layer: `${CITY}/100_Year_Floodplain_Collab/FeatureServer/6`, wkid: 102739, fields: "OBJECTID,PLAYA", params: { geometryPrecision: "0", maxAllowableOffset: "3" } },
  { kind: "500", layer: `${CITY}/500_Year_Floodplain_Collab/FeatureServer/7`, wkid: 102739, fields: "OBJECTID", params: { geometryPrecision: "0", maxAllowableOffset: "3" } },
  {
    kind: "wetland",
    layer: "https://fwspublicservices.wim.usgs.gov/wetlandsmapservice/rest/services/Wetlands/MapServer/0",
    wkid: 4326,
    fields: "OBJECTID",
    params: { geometry: COUNTY_BOX, geometryType: "esriGeometryEnvelope", inSR: "4326", spatialRel: "esriSpatialRelIntersects", geometryPrecision: "6", maxAllowableOffset: "0.00001" },
  },
];

export type Hazard = { flood?: Flood; playa?: boolean; wetland?: boolean };

const WORST: Flood[] = ["500", "100", "floodway"];
/** The worse of two flood zones: a floodway over the 100-year floodplain over the 500-year. */
export const worseFlood = (a: Flood | undefined, b: Flood | undefined): Flood | undefined => (!a ? b : !b ? a : WORST.indexOf(a) >= WORST.indexOf(b) ? a : b);

/** Two findings about one parcel as one: the worse flood zone, and a playa or a wetland if either says so. */
export function mergeHazard(a: Hazard, b: Hazard): Hazard {
  const flood = worseFlood(a.flood, b.flood);
  return { ...(flood ? { flood } : {}), ...(a.playa || b.playa ? { playa: true } : {}), ...(a.wetland || b.wetland ? { wetland: true } : {}) };
}

export const sameHazard = (a: Hazard, b: Hazard) => (a.flood ?? "") === (b.flood ?? "") && Boolean(a.playa) === Boolean(b.playa) && Boolean(a.wetland) === Boolean(b.wetland);

/** The city marks a playa lake in its 100-year floodplain with a letter or a number; blank, 0 and N are not one. */
export const isPlaya = (value: unknown) => {
  const text = String(value ?? "").trim().toUpperCase();
  return text !== "" && text !== "0" && text !== "N" && text !== "NO" && text !== "NULL";
};

/** What one mapped area says of each parcel that touches it. */
export const hazardOf = (kind: HazardKind, attributes: Record<string, unknown> | undefined): Hazard =>
  kind === "wetland" ? { wetland: true } : { flood: kind, ...(kind === "100" && isPlaya(attributes?.PLAYA) ? { playa: true } : {}) };

/** Whether a parcel has any mark at all. */
export const hasMark = (p: Hazard) => Boolean(p.flood || p.wetland);

/**
 * Whether it touches what gets in the way of building: the floodway, the 100-year floodplain (a playa lake is in it)
 * or a wetland. The 500-year floodplain is shown but doesn't count: it is built on without flood insurance.
 */
export const isWet = (p: Hazard) => p.flood === "floodway" || p.flood === "100" || Boolean(p.wetland);

/** The short word shown beside a piece of land: the worst of what it touches, or that it was never checked. */
export function hazardWord(p: Hazard & { hazardAt?: string }): string | undefined {
  if (p.flood === "floodway") return "Floodway";
  if (p.playa) return "Playa";
  if (p.flood === "100") return "Flood zone";
  if (p.wetland) return "Wetland";
  if (p.flood === "500") return "500-year flood zone";
  return p.hazardAt ? undefined : "Not checked";
}
