import { useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, ClipboardPaste, Copy, FileSpreadsheet, Plug, Upload } from 'lucide-react';
import { markDuplicates, SMART_CHUNK, type SmartCheck, type SmartRow } from '../../../convex/lib/smartImport';
import { useAuth } from '../../contexts/AuthContext';
import { prospectsAPI } from '../../lib/api';
import { isStaff } from '../../lib/roles';
import { Dialog, ErrorLine, Field, describeError, input, primary, secondary } from '../ops/ui';
import { AgentConnections } from './AgentConnections';
import { fieldLabels, guessMapping, mapSheet, parsePasted, readSheets, type Mapping, type Sheet } from './smartImportFile';

type Props = { org: string; company: string; defaultTrade: string; onClose: () => void; onChanged: () => void };
type Entry = ReturnType<typeof mapSheet>[number];
type Reviewed = Entry & { check: SmartCheck };
type Job = { id: string; rows: Reviewed[]; totals: { added: number; filled: number; verified: number } };
const companies = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'company' : 'companies'}`;
const action = { add: 'New', fill: 'Fill blanks', conflict: 'Conflict', blocked: 'Blocked', skip: 'Skip' };
const ready = ({ check }: Reviewed) => check.action === 'add' || check.action === 'fill';
const importId = () => 'smart-' + Array.from(crypto.getRandomValues(new Uint8Array(12)), n => n.toString(16).padStart(2, '0')).join('');
const control = `${input} min-h-[44px]`;
const next = `${primary} min-h-[44px] flex-1`;
const back = `${secondary} min-h-[44px]`;
const bar = 'shrink-0 pt-3 space-y-2 border-t border-[#333]';

const researchPrompt = `Research [business type] in [area] using public business sources. Return a CSV with one row per company and these exact headers.
Company,Trade,City,State,Website,Phone,Decision Maker,Title,Email,Email Type,Research,Call Notes,Source Links
Use a published US office number and an actual person's full name and job title. For Email Type use direct for their published work address or company for a shared inbox. Summarize the fit in Research and suggest an opening question in Call Notes. Include supporting web URLs separated by spaces in Source Links. Leave unknowns blank. Quote fields containing commas. Do not contact anyone.`;

function CopyPrompt({ onConnect }: { onConnect?: () => void }) {
  const [status, setStatus] = useState<'copied' | 'manual'>();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(researchPrompt);
      setStatus('copied');
    } catch { setStatus('manual'); }
  };
  return (
    <div className="border-t border-[#333] pt-1">
      <div className="flex flex-wrap justify-between gap-x-4 text-[#9bcaff]">
        <button type="button" className="inline-flex items-center gap-2 min-h-[44px]" onClick={copy}>
          <Copy className="w-4 h-4" /> Copy research prompt
        </button>
        {onConnect && <button type="button" className="inline-flex items-center gap-2 min-h-[44px]" onClick={onConnect}>
          <Plug className="w-4 h-4" /> Connect a research agent
        </button>}
      </div>
      {status === 'copied' && <p role="status">Copied. Fill in the business type and area before sending it to your research tool.</p>}
      {status === 'manual' && <Field label="Select and copy the prompt">
        <textarea className={control} rows={5} readOnly value={researchPrompt} onFocus={e => e.target.select()} />
      </Field>}
    </div>
  );
}

function Summary({ rows }: { rows: Entry[] }) {
  return (
    <dl data-testid="import-preview" className="grid grid-cols-2 sm:grid-cols-4 gap-px rounded-md border border-[#333] bg-[#333] overflow-hidden">
      {([['company', 'Companies'], ['person', 'Decision makers'], ['phone', 'Phones'], ['email', 'Emails']] as const).map(([key, title]) => (
        <div key={key} className="flex flex-col-reverse px-3 py-2 bg-[#1A1A1A]">
          <dt className="text-xs text-gray-400">{title}</dt>
          <dd className="text-lg font-semibold tabular-nums text-white">{rows.filter(r => r.row[key]).length.toLocaleString()}</dd>
        </div>
      ))}
    </dl>
  );
}

function Values({ row }: { row: SmartRow }) {
  return (
    <dl className="text-xs space-y-1 break-words">
      {Object.entries(row).map(([key, value]) => value !== undefined && value !== '' && (
        <div key={key} className="grid grid-cols-[minmax(5rem,30%)_1fr] gap-2">
          <dt className="text-gray-400">{fieldLabels[key] ?? key}</dt>
          <dd className="min-w-0 whitespace-pre-line text-gray-100">{Array.isArray(value) ? value.join('\n') : String(value)}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Assign each source column to at most one destination. Show a real cell next to its heading. */
function Columns({ sheet, mapping, onChange }: { sheet: Sheet; mapping: Mapping; onChange: (m: Mapping) => void }) {
  const mapped = new Map(Object.entries(mapping).filter(([, i]) => i >= 0).map(([key, i]) => [i, key]));
  const ignored = sheet.headers.length - mapped.size;
  return (
    <details className="border border-[#333] rounded-md">
      <summary className="px-3 py-3 cursor-pointer text-[#9bcaff]">
        Review columns · {mapped.size} matched{ignored > 0 && ` · ${ignored} ignored`}
      </summary>
      <div className="px-3 divide-y divide-[#333]">
        {sheet.headers.map((header, i) => (
          <label key={i} className="grid grid-cols-2 gap-3 items-center py-2">
            <span className="min-w-0 break-words">
              <span className="block text-white">{header || `Column ${i + 1}`}</span>
              <span className="block truncate text-xs text-gray-400">{sheet.rows.find(row => row[i])?.[i] || 'No sample'}</span>
            </span>
            <select className={control} aria-label={`Map ${header || 'column ' + (i + 1)}`} value={mapped.get(i) ?? ''} onChange={e => {
              const updated = { ...mapping };
              const previous = mapped.get(i);
              if (previous) delete updated[previous];
              if (e.target.value) updated[e.target.value] = i;
              onChange(updated);
            }}>
              <option value="">Ignore</option>
              {Object.entries(fieldLabels).map(([field, label]) => (
                <option key={field} value={field} disabled={mapping[field] >= 0 && mapping[field] !== i}>{label}</option>
              ))}
            </select>
          </label>
        ))}
      </div>
    </details>
  );
}

function Review({ rows, excluded, toggle }: { rows: Reviewed[]; excluded: Set<number>; toggle: (line: number) => void }) {
  const [filter, setFilter] = useState('all');
  const [page, setPage] = useState(0);
  const perPage = 10;
  const filtered = filter === 'all' ? rows : rows.filter(r => filter === 'ready' ? ready(r) : !ready(r));
  const start = page * perPage;
  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
        <h3 className="font-medium text-white">Review rows</h3>
        <select aria-label="Filter rows" className={`${control} !w-auto`} value={filter} onChange={e => { setFilter(e.target.value); setPage(0); }}>
          <option value="all">All rows ({rows.length})</option>
          <option value="ready">Can import ({rows.filter(ready).length})</option>
          <option value="skip">Left out ({rows.filter(r => !ready(r)).length})</option>
        </select>
      </div>
      <ul className="divide-y divide-[#333]">
        {filtered.slice(start, start + perPage).map(({ row, line, check }) => {
          const eligible = check.action === 'add' || check.action === 'fill';
          return (
            <li key={line} className="flex gap-1 items-start py-1">
              {eligible && (
                <label className="flex min-w-[44px] min-h-[44px] items-center justify-center cursor-pointer">
                  <input type="checkbox" aria-label={`Include ${row.company}`} className="w-5 h-5 accent-[#336699]" checked={!excluded.has(line)} onChange={() => toggle(line)} />
                </label>
              )}
              <details className="min-w-0 flex-1 break-words">
                <summary className="py-2 cursor-pointer min-h-[44px]">
                  <span className="text-gray-400 text-xs mr-2">{line}</span>
                  <strong className="font-medium text-white">{row.company || 'Missing company'}</strong>
                  <span className={`ml-2 text-xs ${eligible ? 'text-[#9bcaff]' : 'text-amber-200'}`}>{excluded.has(line) ? 'Excluded' : action[check.action]}</span>
                  {row.person && <span className="block">{[row.person, row.title].filter(Boolean).join(', ')}</span>}
                  <span className="block text-xs text-gray-400">{[row.phone, row.email].filter(Boolean).join(' · ')}</span>
                  {!eligible && <span className="block text-xs text-amber-200">{check.message}</span>}
                  {check.action === 'fill' && <span className="block text-xs text-[#9bcaff]">Fill {check.fields.join(', ')}</span>}
                </summary>
                <div className="p-3 bg-[#1A1A1A] rounded mb-2"><Values row={row} /></div>
              </details>
            </li>
          );
        })}
      </ul>
      {filtered.length > perPage && (
        <div className="flex gap-2 items-center justify-between">
          <button type="button" className={back} disabled={!page} onClick={() => setPage(page - 1)}>Previous</button>
          <span>{start + 1}–{Math.min(start + perPage, filtered.length)} of {filtered.length}</span>
          <button type="button" className={back} disabled={start + perPage >= filtered.length} onClick={() => setPage(page + 1)}>Next</button>
        </div>
      )}
    </div>
  );
}

function accountError(error: unknown) {
  const message = describeError(error, 'Could not connect to Outreach.');
  return /Could not find public function|\[CONVEX|is not a function|server error/i.test(message)
    ? 'Outreach could not verify this list. Please try again when the account check is available.'
    : message;
}

/** A failed check never authorizes a write. Each retry resumes at the first unverified batch. */
export function SmartImport({ org, company, defaultTrade, onClose, onChanged }: Props) {
  const { user } = useAuth();
  const [agents, setAgents] = useState(false);
  const [sheets, setSheets] = useState<Sheet[]>([]);
  const [tab, setTab] = useState(0);
  const [filename, setFilename] = useState('');
  const [paste, setPaste] = useState('');
  const [mapping, setMapping] = useState<Mapping>({});
  const [origin, setOrigin] = useState('');
  const [trade, setTrade] = useState(defaultTrade);
  const [review, setReview] = useState<Reviewed[]>();
  const [excluded, setExcluded] = useState(new Set<number>());
  const [progress, setProgress] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [job, setJob] = useState<Job>();
  const [stale, setStale] = useState(false);
  const [prior, setPrior] = useState<Job>();
  const [undone, setUndone] = useState<number>();
  const removed = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const busy = !!progress;
  const sheet = sheets[tab];
  const top = useRef<HTMLParagraphElement>(null);
  const stage = job ? 'save' : review ? 'review' : sheet ? 'map' : 'source';
  useEffect(() => { top.current?.focus(); }, [stage]);

  const { mapped, problem } = useMemo(() => {
    try {
      const mapped = sheet ? markDuplicates(mapSheet(sheet, mapping, origin, trade)) : [];
      return { mapped };
    } catch (err) {
      return { mapped: [], problem: describeError(err, 'Review the columns in your list.') };
    }
  }, [sheet, mapping, origin, trade]);
  const validCount = mapped.filter(r => r.issues.length === 0).length;
  const selected = review?.filter(r => ready(r) && !excluded.has(r.line)) ?? [];
  const invalid = mapped.length - validCount;
  const duplicates = mapped.filter(r => r.issues.some(issue => issue.startsWith('Duplicate'))).length;

  const choose = async (file?: File) => {
    setProgress('Reading list…');
    setError(null);
    try {
      const files = file ? await readSheets(file) : [parsePasted(paste)];
      if (!files.length) throw new Error('Choose a list with at least one company.');
      setSheets(files);
      setMapping(guessMapping(files[0].headers));
      setTab(0);
      setFilename(file?.name || 'Pasted list');
    } catch (err) {
      setError(describeError(err, 'Could not read this list.'));
    } finally { setProgress(''); }
  };

  const check = async () => {
    setError(null);
    try {
      // A stale transaction was refused. Keep the receipt for earlier batches.
      const scope = stale && job ? job.rows.slice(job.totals.verified) : mapped;
      const candidates = scope.filter(r => !r.issues.length);
      const checks = new Map<number, SmartCheck>();
      for (let i = 0; i < candidates.length && mounted.current; i += SMART_CHUNK) {
        setProgress(`Checking ${i} of ${candidates.length}…`);
        const batch = candidates.slice(i, i + SMART_CHUNK);
        const result = await prospectsAPI.previewSmart(org, batch.map(r => r.row));
        if (result.length !== batch.length) throw new Error('Check incomplete. Please retry.');
        batch.forEach((r, index) => checks.set(r.line, result[index]));
      }
      if (stale && job) {
        if (job.totals.verified) setPrior({ ...job, rows: job.rows.slice(0, job.totals.verified) });
        setStale(false);
        setJob(undefined);
      }
      setExcluded(new Set());
      setReview(scope.map(r => ({ ...r, check: checks.get(r.line) ?? { action: 'skip', fields: [], message: r.issues.join(' ') } })));
    } catch (err) {
      setError(accountError(err));
    } finally { setProgress(''); }
  };

  const save = async () => {
    const request = job ?? {
      id: prior?.id ?? importId(),
      rows: [...(prior?.rows ?? []), ...selected],
      totals: prior?.totals ?? { added: 0, filled: 0, verified: 0 },
    };
    if (!request.rows.length || busy) return;
    let totals = request.totals;
    setJob(request);
    setError(null);
    try {
      while (mounted.current && totals.verified < request.rows.length) {
        setProgress(`Saving ${totals.verified} of ${request.rows.length}…`);
        const batch = request.rows.slice(totals.verified, totals.verified + SMART_CHUNK);
        const result = await prospectsAPI.saveSmart(org, request.id, batch.map(r => r.row), batch.map(r => r.check));
        if (result.verified !== batch.length || result.added + result.filled !== batch.length) throw new Error('Save could not be verified.');
        totals = { added: totals.added + result.added, filled: totals.filled + result.filled, verified: totals.verified + result.verified };
        setJob({ ...request, totals });
      }
    } catch (err) {
      setStale(err instanceof Error && 'reason' in err && err.reason === 'STALE_IMPORT');
      setError(accountError(err));
    } finally {
      setProgress('');
      if (mounted.current) onChanged();
    }
  };

  const undo = async () => {
    if (!job) return;
    setError(null);
    setProgress('Taking back new companies…');
    try {
      for (let more = true; more && mounted.current;) {
        const part = await prospectsAPI.undoImport(org, job.id);
        removed.current += part.removed;
        more = part.more;
      }
      setUndone(removed.current);
    } catch (err) {
      setError(describeError(err, 'Undo interrupted. Please try again.'));
    } finally {
      setProgress('');
      if (mounted.current) onChanged();
    }
  };

  const count = (kind: SmartCheck['action']) => review?.filter(r => r.check.action === kind).length ?? 0;
  const noPhone = selected.filter(r => !r.row.phone).length;
  const complete = job && job.totals.verified === job.rows.length;
  const ignored = sheet?.headers.filter((_, i) => !Object.values(mapping).includes(i)) ?? [];
  if (agents && isStaff(user)) {
    return <AgentConnections key={user?.id} org={org} company={company} defaultTrade={defaultTrade} onBack={() => setAgents(false)} onClose={onClose} />;
  }
  return (
    <Dialog title="Smart Import" onClose={() => !busy && onClose()} wide>
      <div className="text-sm text-gray-300 break-words flex flex-col gap-3 max-h-[calc(90dvh-6.25rem)]">
        <div className="min-h-0 overflow-y-auto space-y-3">
          <p ref={top} tabIndex={-1} className="outline-none text-gray-400">
            <strong className="text-white font-medium">{company}</strong> · Outreach
            {sheet && <span className="block text-xs mt-1">{filename}{sheets.length > 1 && ` · ${sheet.name}`} · {sheet.rows.length} row{sheet.rows.length === 1 ? '' : 's'}</span>}
          </p>
          {job ? (
            <div className="space-y-3">
              {complete ? (
                <>
                  <p role="status" className="flex gap-2 text-base text-emerald-300 items-center">
                    <CheckCircle2 className="w-5 h-5" />
                    {undone !== undefined ? `Took back ${companies(undone)}.` : `Saved and verified ${companies(job.totals.verified)}.`}
                  </p>
                  <p>{job.totals.added} new · {job.totals.filled} updated · {mapped.length - job.totals.verified} left out</p>
                  {job.totals.added > 0 && undone === undefined && <p>Undo removes eligible new companies only. Fields added to existing companies stay saved.</p>}
                  <div className="flex gap-2">
                    {job.totals.added > 0 && undone === undefined && <button type="button" className={back} onClick={undo} disabled={busy}>Undo new companies</button>}
                    <button type="button" className={next} disabled={busy} onClick={onClose}>Done</button>
                  </div>
                </>
              ) : !busy && (
                <>
                  <p>{job.totals.verified} of {job.rows.length} verified. {stale
                    ? 'Review the remaining companies again. Earlier saves stay in place.'
                    : 'The last batch may have been saved. Retry checks the same rows without adding duplicates.'}</p>
                  <button className={next} type="button" onClick={stale ? check : save}>{stale ? 'Check again' : 'Retry import'}</button>
                </>
              )}
            </div>
          ) : !sheet ? (
            <>
              <p>Bring in a company list from Muse, a spreadsheet or another research tool. Review it before saving. No calls, messages or credits used.</p>
              <label className="flex min-h-32 items-center justify-center flex-col gap-2 rounded-md bg-[#16212b] border border-dashed border-[#46719d] cursor-pointer focus-within:ring-2 focus-within:ring-[#8dc2f7]">
                <Upload className="text-[#9bcaff] w-5 h-5" />
                <span className="font-medium text-white">Choose a file</span>
                <span className="text-xs text-gray-400">CSV, TSV, XLSX or JSON · Up to 5 MB</span>
                <input type="file" className="sr-only" aria-label="List file" accept=".csv,.tsv,.txt,.xlsx,.json,text/csv,text/plain,application/json" disabled={busy}
                  onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; if (file) void choose(file); }} />
              </label>
              <Field label="Or paste a spreadsheet, Markdown table or JSON">
                <textarea rows={4} className={control} placeholder="Company, Phone, Decision maker, Title, Email" value={paste} onChange={e => setPaste(e.target.value)} disabled={busy} />
              </Field>
              <button type="button" disabled={!paste.trim() || busy} className={`${primary} w-full min-h-[44px]`} onClick={() => choose()}>
                <ClipboardPaste className="w-4 h-4" /> Preview pasted list
              </button>
              <CopyPrompt onConnect={!busy && isStaff(user) ? () => setAgents(true) : undefined} />
            </>
          ) : !review ? (
            <fieldset disabled={busy} className="min-w-0 space-y-3">
              {sheets.length > 1 && (
                <Field label="Sheet">
                  <select className={control} value={tab} onChange={e => {
                    const index = Number(e.target.value);
                    setTab(index);
                    setMapping(guessMapping(sheets[index].headers));
                    setError(null);
                  }}>
                    {sheets.map((s, i) => <option key={i} value={i}>{s.name ?? `Sheet ${i + 1}`}</option>)}
                  </select>
                </Field>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-3">
                <Field label="Source if blank"><input className={control} placeholder="e.g. Muse" maxLength={120} value={origin} onChange={e => setOrigin(e.target.value)} /></Field>
                <Field label="Trade if blank"><input className={control} placeholder="Other" maxLength={40} value={trade} onChange={e => setTrade(e.target.value)} /></Field>
              </div>
              <Columns key={tab} sheet={sheet} mapping={mapping} onChange={setMapping} />
              {ignored.length > 0 && <p className="text-xs text-amber-200">Ignored columns include {ignored.slice(0, 5).join(', ')}{ignored.length > 5 ? '…' : ''}. Review columns above to include them.</p>}
              <Summary rows={mapped} />
              {mapped[0] && <div className="bg-[#1A1A1A] p-3 rounded-md">
                <h3 className="text-white font-medium mb-2 flex gap-2 items-center"><FileSpreadsheet className="w-4 h-4 text-[#9bcaff]" />Sample · Row {mapped[0].line}</h3>
                <Values row={mapped[0].row} />
              </div>}
              {problem && <p role="alert" className="text-amber-200">{problem}</p>}
              {invalid > 0 && <details className="text-amber-200">
                <summary className="cursor-pointer py-3">{invalid} left out · {duplicates} duplicate{duplicates === 1 ? '' : 's'}</summary>
                <ul className="max-h-40 overflow-y-auto space-y-1">
                  {mapped.filter(r => r.issues.length).slice(0, 50).map(r => <li key={r.line}>Row {r.line} · {r.row.company} · {r.issues.join(' ')}</li>)}
                  {invalid > 50 && <li>Showing the first 50 rows with issues.</li>}
                </ul>
              </details>}
            </fieldset>
          ) : (
            <>
              {prior && <p>{companies(prior.totals.verified)} already saved. Review the remaining rows.</p>}
              <Summary rows={selected} />
              <p>
                {count('add')} new · {count('fill')} to fill · {count('conflict')} conflict{count('conflict') === 1 ? '' : 's'} · {count('blocked')} blocked · {count('skip')} skipped
              </p>
              <Review rows={review} excluded={excluded} toggle={line => {
                const copy = new Set(excluded);
                if (copy.has(line)) copy.delete(line);
                else copy.add(line);
                setExcluded(copy);
              }} />
            </>
          )}
        </div>
        {progress && <p role="status" className="text-[#9bcaff]">{progress}</p>}
        <ErrorLine error={error} onDismiss={() => setError(null)} className="shrink-0" />
        {stage === 'map' && (
          <div className={bar}>
            <p className="text-xs text-gray-400">Check for matches and exclusions in {company}. No changes are saved during this step.</p>
            <div className="flex gap-2">
              <button type="button" className={back} disabled={busy} onClick={() => { setSheets([]); setTab(0); setError(null); }}>Change list</button>
              <button type="button" className={next} disabled={!validCount || busy} onClick={check}>Check list</button>
            </div>
          </div>
        )}
        {stage === 'review' && (
          <div className={bar}>
            <p>Only blank fields will be filled. Existing values stay in place. No lookups or messages.</p>
            {noPhone > 0 && <p className="text-xs text-gray-400">Outreach only · {companies(noPhone)} without a phone in this list.</p>}
            <div className="flex gap-2">
              {prior
                ? <button type="button" className={back} onClick={() => setJob(prior)}>Finish with {prior.totals.verified} saved</button>
                : <button type="button" className={back} onClick={() => { setReview(undefined); setError(null); }}>Back</button>}
              <button type="button" className={next} disabled={!selected.length} onClick={save}>Import {companies(selected.length)} into {company}</button>
            </div>
          </div>
        )}
      </div>
    </Dialog>
  );
}
