// The share of a parcel that mapped flood zones and wetlands cover (landHazards.ts), from their outlines.
import polygonClipping from "polygon-clipping";
import { HAZARDS, type HazardKey, type Hazards } from "./landHazards";

export type Ring = [number, number][];
/** One mapped shape's rings (outlines and holes alike), in feet. */
export type Shape = { rings: Ring[]; box: Box };
export type HazardMaps = Record<HazardKey, Shape[]>;
type Box = [west: number, south: number, east: number, north: number];
type Geometry = ReturnType<typeof polygonClipping.union>;

/** Texas Central state plane, US feet: every shape is asked for in it, so areas are plain square feet. */
export const FEET = 102739;
/** Shapes are rounded to the foot, so an overlap smaller than this is a shared edge, not land. */
const EDGE_SQ_FT = 1;

/** The city marks a playa lake in its 100-year floodplain with the lake's number ("MI43-A1"). */
export const isPlaya = (value: unknown) => !["", "0", "N", "NO", "NULL"].includes(String(value ?? "").trim().toUpperCase());

export function shape(rings: unknown): Shape {
  if (!Array.isArray(rings) || !rings.length) throw new Error("A mapped shape came without its outline");
  const box: Box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const ring of rings) {
    if (!Array.isArray(ring) || ring.length < 4) throw new Error("A mapped shape has a broken outline");
    for (const [x, y] of ring) {
      if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error("A mapped shape has a broken outline");
      box[0] = Math.min(box[0], x);
      box[1] = Math.min(box[1], y);
      box[2] = Math.max(box[2], x);
      box[3] = Math.max(box[3], y);
    }
  }
  return { rings, box };
}

/** The part of a ring inside a box (Sutherland–Hodgman): a creek's floodplain cut down to one lot before the exact overlap. */
function cut(ring: Ring, box: Box): Ring {
  let points = ring;
  for (let side = 0; side < 4 && points.length; side++) {
    const axis = side % 2;
    const edge = box[side];
    const inside = (p: [number, number]) => (side < 2 ? p[axis] >= edge : p[axis] <= edge);
    const next: Ring = [];
    points.forEach((p, i) => {
      const from = points[(i || points.length) - 1];
      if (inside(p) !== inside(from)) {
        const t = (edge - from[axis]) / (p[axis] - from[axis]);
        next.push(axis === 0 ? [edge, from[1] + t * (p[1] - from[1])] : [from[0] + t * (p[0] - from[0]), edge]);
      }
      if (inside(p)) next.push(p);
    });
    points = next;
  }
  return points;
}

/** Rings as one area: a ring inside another is a hole in it, whichever way the server wound them. */
function solid(rings: Ring[]): Geometry {
  const [first, ...rest] = rings.filter((r) => r.length > 2).map((r) => [r]);
  return first ? polygonClipping.xor(first, ...rest) : [];
}

const union = (all: Geometry[]): Geometry => (all.length ? polygonClipping.union(all[0], ...all.slice(1)) : []);

const ringArea = (ring: number[][]) => Math.abs(ring.reduce((sum, [x, y], i) => {
  const [u, v] = ring[(i + 1) % ring.length];
  // From the first corner, so state plane coordinates in the millions don't cost precision.
  return sum + (x - ring[0][0]) * (v - ring[0][1]) - (u - ring[0][0]) * (y - ring[0][1]);
}, 0)) / 2;
const areaOf = (g: Geometry) => g.reduce((sum, [outline, ...holes]) => sum + ringArea(outline) - holes.reduce((s, h) => s + ringArea(h), 0), 0);

/**
 * The percent of a parcel each hazard covers, from every shape the parcel has (its accounts can each have one).
 * Shapes are joined first, so an overlap is never counted twice. Undefined when it can't be worked out: not checked.
 */
export function coverage(parcel: Shape[], maps: HazardMaps): Hazards | undefined {
  try {
    const land = union(parcel.map((s) => solid(s.rings)));
    const total = areaOf(land);
    if (total < EDGE_SQ_FT) return undefined;
    const [west, south, east, north] = [0, 1, 2, 3].map((i) => (i < 2 ? Math.min : Math.max)(...parcel.map((s) => s.box[i])));
    // Cut a little outside the parcel, so the cut's own edges never run along the parcel's.
    const near: Box = [west - 10, south - 10, east + 10, north + 10];
    const found: Hazards = {};
    for (const key of HAZARDS) {
      const touching = maps[key].filter(({ box }) => box[0] < east && box[2] > west && box[1] < north && box[3] > south);
      const mapped = union(touching.map((s) => solid(s.rings.map((r) => cut(r, near)))).filter((g) => g.length));
      const covered = mapped.length ? areaOf(polygonClipping.intersection(land, mapped)) : 0;
      if (covered < EDGE_SQ_FT) continue;
      // A sliver is still some of it: never rounded down to none.
      found[key] = Math.min(100, Math.max(0.1, Math.round((covered / total) * 1000) / 10));
    }
    return found;
  } catch {
    return undefined;
  }
}
