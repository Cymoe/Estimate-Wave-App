import type { RecordKind } from '../../../convex/lib/signals';

/** Words and styles shared by the county records cards (AskOffices, RecordsInbox, RecordsUpload). */
export const RECORD_KINDS: Array<[RecordKind, string]> = [
  ['tax_delinquent', 'Tax-delinquent'],
  ['probate', 'Probate'],
  ['lis_pendens', 'Lis pendens'],
  ['divorce', 'Divorce'],
  ['eviction', 'Eviction'],
  ['heirship', 'Heirship papers'],
  ['tax_suit', 'Sued over back taxes'],
  ['lien', 'Liens'],
  ['fire', 'Fire damage'],
  ['unsafe_building', 'Unsafe buildings'],
];
export const COUNTY_NAMES: Array<['Midland' | 'Ector', string]> = [
  ['Midland', 'Midland'],
  ['Ector', 'Odessa (Ector)'],
];
export const kindName = (kind: string) => RECORD_KINDS.find(([v]) => v === kind)?.[1] ?? kind;
export const countyName = (county: string) => COUNTY_NAMES.find(([v]) => v === county)?.[1] ?? county;
export const errorText = (err: unknown) => (err instanceof Error && err.message ? err.message : 'server error');
export const n = (x: number) => x.toLocaleString('en-US');
export const day = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
export const field = 'max-w-full bg-[#181818] border border-[#333] rounded px-2 min-h-[44px] text-base md:text-sm text-white';
