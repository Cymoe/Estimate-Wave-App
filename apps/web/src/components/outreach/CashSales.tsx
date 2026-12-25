import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { ExternalLink } from 'lucide-react';
import { tidyCase } from '../../../convex/lib/addressCase';
import { CASH_COUNTIES, zillowUrl, type CashCounty } from '../../../convex/lib/cashSales';
import { cashSalesAPI, type CashAgentOption, type CashSales as Data } from '../../lib/api';
import { describeError } from '../ops/ui';
import { rememberList } from './listsStore';

type Sale = Data['sales'][number];
/** How many homes a search asks for: a small test first, then a full page. */
const TAKES = [25, 100];
const PAGE = 50;
const day = (iso: string) => new Date(`${iso.slice(0, 10)}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
const button = 'min-h-[44px] px-4 rounded text-sm border border-[#333] text-gray-200 disabled:opacity-50 [@media(hover:hover)]:hover:bg-[#222]';
const solid = 'min-h-[44px] px-4 rounded text-sm bg-[#336699] text-white disabled:opacity-50 [@media(hover:hover)]:hover:bg-[#2a5580]';

/** One home: its Zillow page to open, and the buyer's agent read off it. */
function SaleRow({ sale, onSaved }: { sale: Sale; onSaved: () => Promise<void> }) {
  const [name, setName] = useState('');
  const [options, setOptions] = useState<CashAgentOption[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const address = tidyCase(sale.address);
  const save = async (args: { name: string | null; licenseNumber?: string; unlicensed?: boolean }) => {
    setBusy(true);
    setError(null);
    try {
      const result = await cashSalesAPI.setAgent({ id: sale.id, ...args });
      setOptions(result.options);
      if (!result.options.length) {
        setName('');
        await onSaved();
      }
    } catch (err) {
      setError(describeError(err, "The agent couldn't be saved."));
    } finally {
      setBusy(false);
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim()) void save({ name });
  };
  return (
    <li className="border border-[#333] rounded p-4 space-y-3 bg-[#161616]" data-testid="cash-sale">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-medium text-white">{address}{sale.city ? `, ${tidyCase(sale.city)}` : ''}</p>
          <p className="text-xs text-gray-400">
            {sale.buyer}
            {sale.buyerHomes > 1 && <span className="text-amber-200"> · {sale.buyerHomes} cash homes</span>} · sold {day(sale.soldOn)}
          </p>
        </div>
        <a href={zillowUrl(sale)} target="_blank" rel="noreferrer" className={`${button} inline-flex items-center gap-2`} aria-label={`Open ${address} on Zillow`}>
          Zillow <ExternalLink className="w-4 h-4" aria-hidden />
        </a>
      </div>
      {sale.agent ? (
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <p className={sale.agent.name ? 'text-white' : 'text-gray-500'}>
            {sale.agent.name || 'No buyer’s agent shown'}
            {sale.agent.brokerage && <span className="text-gray-400"> · {sale.agent.brokerage}</span>}
            {sale.agent.name && <span className={sale.agent.licenseNumber ? 'text-green-300' : 'text-amber-200'}> · {sale.agent.licenseNumber ? 'Active license' : 'License not found'}</span>}
          </p>
          <button type="button" disabled={busy} onClick={() => void save({ name: null })} className="min-h-[44px] px-2 text-xs text-[#7fb0e0]">
            Change
          </button>
        </div>
      ) : options.length ? (
        <div className="space-y-2" role="group" aria-label={`Which ${name}?`}>
          <p className="text-sm text-gray-300">Which one?</p>
          <div className="flex flex-wrap gap-2">
            {options.map((o) => (
              <button key={o.licenseNumber} type="button" disabled={busy} className={button} onClick={() => void save({ name, licenseNumber: o.licenseNumber })}>
                {o.name}{o.brokerage ? ` · ${o.brokerage}` : ''}
              </button>
            ))}
            <button type="button" disabled={busy} className={button} onClick={() => void save({ name, unlicensed: true })}>
              None of these
            </button>
          </div>
        </div>
      ) : (
        <form onSubmit={submit} className="flex flex-wrap gap-2">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={100}
            autoComplete="off"
            aria-label={`Buyer's agent for ${address}`}
            placeholder="Buyer's agent"
            className="min-h-[44px] flex-1 min-w-[180px] rounded border border-[#333] bg-[#0D0D0D] px-3 text-base text-white placeholder:text-gray-500"
          />
          <button type="submit" disabled={busy || !name.trim()} className={solid}>Save</button>
          <button type="button" disabled={busy} className={button} onClick={() => void save({ name: '' })}>Not shown</button>
        </form>
      )}
      {error && <p className="text-sm text-red-300" role="alert">{error}</p>}
    </li>
  );
}

/** Homes bought with cash, who represented the buyer, and both as Outreach lists. */
export function CashSales({ organizationId }: { organizationId?: string }) {
  const navigate = useNavigate();
  const [county, setCounty] = useState<CashCounty>('Midland');
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [todo, setTodo] = useState(true);
  const [shown, setShown] = useState(PAGE);
  // Only the latest county's answer is shown.
  const wanted = useRef(county);
  wanted.current = county;

  const load = useCallback(async () => {
    try {
      const next = await cashSalesAPI.overview(county);
      if (wanted.current !== county) return;
      setData(next);
      setError(null);
    } catch (err) {
      if (wanted.current === county) setError(describeError(err, "The sales couldn't be read."));
    }
  }, [county]);
  useEffect(() => {
    setData(null);
    setAsking(null);
    setShown(PAGE);
    void load();
  }, [load]);
  const running = data?.search?.status === 'running';
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void load(), 3000);
    return () => clearInterval(timer);
  }, [running, load]);

  const act = async (what: () => Promise<unknown>, fallback: string) => {
    setBusy(true);
    setError(null);
    try {
      await what();
    } catch (err) {
      setError(describeError(err, fallback));
    } finally {
      setBusy(false);
    }
  };
  const search = (take: number) =>
    act(async () => {
      await cashSalesAPI.search(county, take);
      setAsking(null);
      await load();
    }, "The search couldn't start.");
  const makeList = (of: 'agents' | 'buyers') =>
    act(async () => {
      const made = await cashSalesAPI.makeList(organizationId!, county, of);
      rememberList(made.listId);
      navigate(`/outreach/${made.listId}`);
    }, "The list couldn't be made.");

  const checked = data?.sales.filter((s) => s.agent) ?? [];
  const named = checked.filter((s) => s.agent!.name).length;
  const licensed = data?.agents.filter((a) => a.licenseNumber).length ?? 0;
  const sales = data?.sales.filter((s) => !todo || !s.agent) ?? [];
  return (
    <section className="space-y-5" aria-label="Cash sales">
      <div className="inline-flex rounded border border-[#333] overflow-hidden" role="group" aria-label="County">
        {(Object.keys(CASH_COUNTIES) as CashCounty[]).map((c) => (
          <button key={c} type="button" aria-pressed={county === c} onClick={() => setCounty(c)} className={`px-4 min-h-[44px] text-sm ${county === c ? 'bg-[#336699] text-white' : 'text-gray-300 [@media(hover:hover)]:hover:bg-[#222]'}`}>
            {CASH_COUNTIES[c]}
          </button>
        ))}
      </div>
      {error && <p className="text-sm text-red-300" role="alert">{error}</p>}
      {!data && !error && <p className="text-sm text-gray-400">Loading…</p>}
      {data && (
        <>
          <div className="space-y-2">
            {running ? (
              <p className="text-sm text-gray-300" role="status">Searching BatchData…</p>
            ) : (
              <>
                {data.search?.status === 'failed' && <p className="text-sm text-red-300" role="alert">The last search failed: {data.search.error}</p>}
                {data.search?.status === 'done' && (
                  <p className="text-sm text-gray-400">
                    Last search {day(data.search.at)}: {plural(data.search.returned ?? 0, 'home')} back, {data.search.added ?? 0} new{data.search.found !== undefined ? `, of ${data.search.found.toLocaleString('en-US')} that match` : ''}.
                  </p>
                )}
                {data.canSearch &&
                  (asking ? (
                    <div className="border border-amber-300/40 rounded p-4 space-y-3" role="group" aria-label="Confirm paid search">
                      <p className="text-sm text-amber-100">BatchData bills your account for every home it sends back, up to {asking}. The app doesn’t know your price per home, so check your BatchData plan first.</p>
                      <div className="flex flex-wrap gap-2">
                        <button type="button" disabled={busy} className={solid} onClick={() => void search(asking)}>Pay for up to {asking} homes</button>
                        <button type="button" disabled={busy} className={button} onClick={() => setAsking(null)}>Cancel</button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      {TAKES.map((n) => (
                        <button key={n} type="button" className={button} onClick={() => setAsking(n)}>
                          Find {data.sales.length ? 'the next' : 'up to'} {n} cash sales
                        </button>
                      ))}
                    </div>
                  ))}
              </>
            )}
          </div>
          {data.sales.length === 0 ? (
            <p className="text-sm text-gray-400">No cash sales here yet.</p>
          ) : (
            <>
              <div className="grid gap-4 lg:grid-cols-2">
                <div className="border border-[#333] rounded p-4 space-y-3" data-testid="cash-agents">
                  <h2 className="text-base font-semibold text-white">Agents with cash buyers</h2>
                  {data.agents.length === 0 && <p className="text-sm text-gray-400">Open a home on Zillow below and enter the buyer’s agent. They’ll be ranked here.</p>}
                  <ol className="space-y-1">
                    {data.agents.slice(0, 10).map((a) => (
                      <li key={a.key} className="flex justify-between gap-3 text-sm text-gray-200">
                        <span className="min-w-0">{a.name}{a.brokerage && <span className="text-gray-500"> · {a.brokerage}</span>}{!a.licenseNumber && <span className="text-amber-200"> · License not found</span>}</span>
                        <span className="shrink-0 tabular-nums">{plural(a.deals, 'deal')}</span>
                      </li>
                    ))}
                  </ol>
                  {licensed > 0 && <button type="button" disabled={busy || !organizationId} className={solid} onClick={() => void makeList('agents')}>Put {plural(licensed, 'agent')} in Outreach</button>}
                </div>
                <div className="border border-[#333] rounded p-4 space-y-3" data-testid="cash-buyers">
                  <h2 className="text-base font-semibold text-white">Cash buyers</h2>
                  <ol className="space-y-1">
                    {data.buyers.slice(0, 10).map((b) => (
                      <li key={b.key} className="flex justify-between gap-3 text-sm text-gray-200">
                        <span className="min-w-0">{b.buyer}</span>
                        <span className="shrink-0 tabular-nums">{plural(b.homes, 'home')}</span>
                      </li>
                    ))}
                  </ol>
                  <button type="button" disabled={busy || !organizationId} className={solid} onClick={() => void makeList('buyers')}>Put {plural(data.buyerCount, 'buyer')} in Outreach</button>
                </div>
              </div>
              {!organizationId && <p className="text-sm text-amber-300">Switch to a company with Outreach turned on to save these as lists.</p>}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-sm text-gray-400" data-testid="cash-progress">
                  {checked.length} of {plural(data.sales.length, 'home')} checked{checked.length ? `, ${named} named the buyer’s agent` : ''}
                </p>
                <button type="button" aria-pressed={!todo} className={button} onClick={() => setTodo((v) => !v)}>{todo ? 'Show checked homes too' : 'Only homes to check'}</button>
              </div>
              {sales.length === 0 && <p className="text-sm text-gray-400">Every home here has been checked.</p>}
              <ul className="space-y-3">
                {sales.slice(0, shown).map((s) => <SaleRow key={s.id} sale={s} onSaved={load} />)}
              </ul>
              {sales.length > shown && <button type="button" className={button} onClick={() => setShown((n) => n + PAGE)}>Show more</button>}
            </>
          )}
        </>
      )}
    </section>
  );
}
