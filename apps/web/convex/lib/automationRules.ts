import { v } from "convex/values";
import { centralMidnight } from "./calls";
import { centralDay } from "./emailOutreach";

export const workflows = ["recovery", "reactivation", "development"] as const;
export type Workflow = typeof workflows[number];
export const workflow = v.union(...workflows.map(k => v.literal(k)));

export type Candidate = {
  key: string;
  title: string;
  reason: string;
  draft: string;
  contact?: string;
  phone?: string;
  email?: string;
  href?: string;
  source?: string;
  hold?: string;
};

export type Run = {
  kind: Workflow;
  at: number;
  trigger: "manual" | "scheduled";
  status: "success" | "error";
  count: number;
  summary: string;
};

export type Dashboard = {
  client: "Webb Leads";
  organizationId: string;
  date: string;
  workflows: { kind: Workflow; enabled: boolean; hour: number; nextAt: number | null; last: Run | null }[];
  days: number[];
  dormantDays: number;
  queue: (Candidate & { kind: Workflow })[];
  history: Run[];
};

export const defaults = {
  hour: 8, enabled: true, days: [3, 7, 14, 30], dormantDays: 90,
};

const HOUR = 3_600_000;

// All supported hours are after the Chicago DST change. Read the UTC
// offset at local midday on each date, including tomorrow, independently.
function atHour(noon: number, hour: number) {
  return centralMidnight(noon) + hour * HOUR;
}

export function schedule(now: number, hour: number, lastScheduledAt?: number) {
  const date = centralDay(now);
  const noon = Date.parse(date + "T18:00:00Z");
  const at = atHour(noon, hour);
  const ran = lastScheduledAt !== undefined && centralDay(lastScheduledAt) === date;
  return {
    due: !ran && now >= at && now < at + HOUR,
    nextAt: !ran && now < at ? at : atHour(noon + 24 * HOUR, hour),
  };
}
