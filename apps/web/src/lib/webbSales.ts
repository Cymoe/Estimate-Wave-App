import type { SalesStage } from './api';

export const WEBB_TODAY = '/outreach?view=today';
export const WEBB_PIPELINE = '/outreach?view=pipeline';

/** Live organization responses only. The server repeats its checks on every sales read and save. */
export function isWebbSales(org?: { id: string; webbSales?: boolean } | null) {
  return Boolean(org?.id && org.webbSales === true);
}

export const stageLabels: Record<SalesStage, string> = {
  discovery: 'Discovery booked',
  qualified: 'Qualified',
  pilot_proposed: 'Pilot proposed',
  pilot_paid: 'Pilot paid',
  pilot_active: 'Pilot underway',
  retainer_proposed: 'Retainer proposed',
  active: 'Active client',
  closed: 'Closed',
};

export const currency = (n: number) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 0 });

/** Shortcuts open a review form. Nothing moves or counts until the caller confirms it. */
export const afterCall: Partial<Record<SalesStage, SalesStage>> = {
  discovery: 'qualified',
  qualified: 'pilot_proposed',
  pilot_proposed: 'pilot_paid',
  pilot_paid: 'pilot_active',
  pilot_active: 'retainer_proposed',
  retainer_proposed: 'active',
};
