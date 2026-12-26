// The path a lookup takes, and what each source did with it, counted from the owners' own saved history. The Data
// sources page draws this, so the picture is of what ran (contactWaterfall.ts), not of what was meant to.
import { MISSED_BEFORE } from "./skipTrace";
import { stageOf, type FlowField, type FlowStage } from "./sourceStages";

type Cell = { status: string; source?: string; simulated?: boolean; tries?: Array<{ source: string; outcome: string; note?: string }> };
/** Owners, never calls: a source asked three times about one owner counts once, by the best it did. */
export type FlowCount = { asked: number; found: number; missed: number; failed: number };
export type Flow = {
  owners: number;
  looked: number;
  found: number;
  none: number;
  failed: number;
  running: number;
  /** Per source, and per stage; a stage's `found` is the owners whose answer came from it. */
  sources: Array<{ source: string } & FlowCount>;
  stages: Record<FlowStage, { asked: number; found: number }>;
};

const RANK = { failed: 1, missed: 2, found: 3 } as const;
type Did = keyof typeof RANK;
/** What a turn came to; undefined when the source wasn't asked. One left alone because it had missed before did miss. */
const didOf = (t: { outcome: string; note?: string }): Did | undefined =>
  t.outcome === "hit" ? "found" : t.outcome === "miss" || t.note === MISSED_BEFORE ? "missed" : t.outcome === "error" ? "failed" : undefined;

export function countFlow(cells: Array<Cell | undefined>, field: FlowField): Flow {
  const sources = new Map<string, FlowCount>();
  const stages: Flow["stages"] = { records: { asked: 0, found: 0 }, free: { asked: 0, found: 0 }, paid: { asked: 0, found: 0 }, checks: { asked: 0, found: 0 } };
  const flow = { owners: cells.length, looked: 0, found: 0, none: 0, failed: 0, running: 0 };
  for (const cell of cells) {
    if (!cell || cell.simulated || cell.status === "locked") continue;
    flow.looked++;
    if (cell.status === "found" || cell.status === "none" || cell.status === "failed" || cell.status === "running") flow[cell.status]++;
    const did = new Map<string, Did>();
    const note = (source: string, d: Did) => {
      const before = did.get(source);
      if (!before || RANK[d] > RANK[before]) did.set(source, d);
    };
    for (const t of cell.tries ?? []) {
      const d = didOf(t);
      if (d) note(t.source, d);
    }
    const answer = cell.status === "found" ? cell.source : undefined;
    if (answer) note(answer, "found");
    const passed = new Set<FlowStage>();
    for (const [source, d] of did) {
      const n = sources.get(source) ?? { asked: 0, found: 0, missed: 0, failed: 0 };
      n.asked++;
      n[d]++;
      sources.set(source, n);
      const stage = stageOf(source, field);
      if (stage) passed.add(stage);
    }
    for (const stage of passed) stages[stage].asked++;
    const from = answer && stageOf(answer, field);
    if (from) stages[from].found++;
  }
  return { ...flow, sources: [...sources].map(([source, n]) => ({ source, ...n })), stages };
}
