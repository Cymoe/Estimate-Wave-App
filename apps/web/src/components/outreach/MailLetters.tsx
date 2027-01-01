import { useEffect, useRef, useState } from 'react';
import { letterMailAPI, type LetterOrder, type LetterQuote, type LetterStyle } from '../../lib/api';
import { useConfirm } from '../common/ConfirmDialog';
import type { Letter } from './sellerLetter';

const ORDER_MAX = 500;
const letters = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'letter' : 'letters'}`;
const dollars = (cents: number) => (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const said = (e: unknown) => (e instanceof Error && e.message ? e.message : 'Something went wrong. Try again.');
const where = (o: LetterOrder) =>
  ({ placing: 'Being ordered', unsure: 'Not confirmed: may have gone', cancelled: 'Cancelled', refused: 'Not ordered', placed: '' })[o.state] || (o.status ? o.status[0].toUpperCase() + o.status.slice(1) : 'Ordered');

const pill = (on: boolean) => `min-h-[44px] border px-3 ${on ? 'border-[#336699] bg-[#336699]/20 text-white' : 'border-[#444444] text-gray-300 hover:bg-[#222222]'}`;

/**
 * "Mail these for me": Thanks.io prints the letter in handwriting, stamps it and mails it. First the price and a picture
 * of the letter; only the second button orders anything. Changing the letter, the number or the writing starts over.
 */
export function MailLetters({ organizationId, listId, ids, letter, problem, orders, onChange }: {
  organizationId: string;
  listId: string;
  /** Everyone here who can be written to, in the page's order. */
  ids: string[];
  letter: Letter;
  /** What's wrong with the letter, or nothing. */
  problem: () => string | undefined;
  orders: LetterOrder[];
  /** Something was ordered, cancelled or looked up. */
  onChange: () => void;
}) {
  const [limit, setLimit] = useState(25);
  const [styles, setStyles] = useState<LetterStyle[]>([]);
  const [style, setStyle] = useState<number>();
  const [quoted, setQuoted] = useState<{ quote: LetterQuote; letter: Letter; limit: number; style: number }>();
  const [busy, setBusy] = useState('');
  const working = useRef(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [confirm, confirmDialog] = useConfirm();
  useEffect(() => {
    let on = true;
    letterMailAPI.styles(organizationId).then(
      (s) => {
        if (!on) return;
        setStyles(s);
        setStyle((was) => was ?? s[0]?.id);
      },
      (e) => on && setError(said(e)),
    );
    return () => void (on = false);
  }, [organizationId]);

  const most = Math.min(ids.length, ORDER_MAX);
  const choices = [...new Set([25, 100, most])].filter((n) => n <= most).sort((a, b) => a - b);
  const many = Math.min(limit, most);
  const fresh = quoted && quoted.letter === letter && quoted.limit === many && quoted.style === style ? quoted.quote : undefined;
  const chosen = styles.find((s) => s.id === style);

  async function work(what: string, job: () => Promise<void>) {
    if (working.current) return;
    working.current = true;
    setBusy(what);
    setStatus('');
    setError('');
    try {
      await job();
    } catch (e) {
      setError(said(e));
    } finally {
      working.current = false;
      setBusy('');
    }
  }
  const price = () =>
    work('price', async () => {
      const wrong = problem();
      if (wrong) return setError(wrong);
      setQuoted({ quote: await letterMailAPI.quote(organizationId, { listId, contactIds: ids, letter, style: style!, limit: many }), letter, limit: many, style: style! });
    });
  const mail = (q: LetterQuote) =>
    work('mail', async () => {
      setQuoted(undefined);
      try {
        const done = await letterMailAPI.order(organizationId, { listId, contactIds: q.contactIds, letter, style: style!, cents: q.cents });
        if (done.mailed) setStatus(done.test ? 'Test order done. Nothing was mailed or charged.' : `${letters(done.mailed)} ordered. You can cancel for about an hour.`);
        if (done.problem) setError(done.problem);
      } finally {
        onChange();
      }
    });
  const check = (o: LetterOrder) =>
    work(o.id, async () => {
      const r = await letterMailAPI.refresh(organizationId, o.id);
      if (r.problem) setError(r.problem);
      onChange();
    });
  const cancel = (o: LetterOrder) =>
    work(o.id, async () => {
      if (!(await confirm({ title: `Cancel ${letters(o.count)}?`, confirmLabel: 'Cancel them', cancelLabel: 'Keep them' }))) return;
      const r = await letterMailAPI.cancel(organizationId, o.id);
      if (r.cancelled) setStatus(`${letters(o.count)} cancelled. Thanks.io puts the money back in your account there.`);
      else setError(r.problem ?? 'It couldn’t be cancelled.');
      onChange();
    });

  return (
    <section className="space-y-3 border-t border-[#333333] pt-4" data-testid="mail-letters">
      <div>
        <h3 className="text-lg font-semibold text-white">Mail these for me</h3>
        <p className="text-xs text-gray-400">Thanks.io prints each letter to look handwritten, in a stamped envelope, and mails it First Class. The address goes on the envelope.</p>
      </div>
      {most > 0 && (
        <fieldset disabled={Boolean(busy)} className="space-y-3">
          <div className="flex flex-wrap gap-2">
            {choices.map((n) => (
              <button key={n} type="button" aria-pressed={many === n} className={pill(many === n)} onClick={() => setLimit(n)}>{n === ids.length ? `All ${n}` : `First ${n}`}</button>
            ))}
          </div>
          {styles.length > 0 && (
            <label className="block">Handwriting
              <select className="mt-1 block w-full min-h-[44px] border border-[#333333] bg-[#1A1A1A] px-3 text-base md:text-sm text-white" value={style} onChange={(e) => setStyle(Number(e.target.value))}>
                {styles.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </label>
          )}
          {chosen?.sample && !fresh && <img src={chosen.sample} alt={`${chosen.name} handwriting`} className="max-h-24 bg-white p-2" />}
          {!fresh && (
            <button type="button" disabled={style === undefined} className="min-h-[48px] w-full border border-[#336699] font-medium text-white hover:bg-[#336699]/20 disabled:opacity-50" onClick={() => void price()}>
              {busy === 'price' ? 'Getting the price…' : 'See preview and price'}
            </button>
          )}
        </fieldset>
      )}
      {fresh && (
        <div className="space-y-3" data-testid="letter-quote">
          {fresh.previews.map((src) => <img key={src} src={src} alt="The first letter as it will be printed" className="w-full bg-white" />)}
          {fresh.skipped.length > 0 && (
            <details className="text-gray-400">
              <summary className="cursor-pointer py-1">{fresh.skipped.length} more left out</summary>
              <ul className="pb-2 pl-4 text-xs">{fresh.skipped.map((s, i) => <li key={i}>{s.name}: {s.why}</li>)}</ul>
            </details>
          )}
          {fresh.test && <p className="text-amber-300">Thanks.io is in test mode. Nothing will be mailed or charged.</p>}
          {fresh.covered ? (
            <button type="button" disabled={Boolean(busy)} className="min-h-[48px] w-full bg-[#336699] font-medium text-white hover:bg-[#2a5580] disabled:opacity-50" onClick={() => void mail(fresh)}>
              Mail {letters(fresh.contactIds.length)} for {dollars(fresh.cents)}
            </button>
          ) : (
            <p className="text-amber-300">{letters(fresh.contactIds.length)} cost {dollars(fresh.cents)}, and your Thanks.io account has {dollars(fresh.balanceCents)}. Add money there, or mail fewer.</p>
          )}
        </div>
      )}
      {busy === 'mail' && <p role="status">Ordering. Keep this open…</p>}
      {status && <p role="status" className="text-emerald-300">{status}</p>}
      {error && <p role="alert" className="text-red-400">{error}</p>}
      {orders.length > 0 && (
        <ul className="divide-y divide-[#333333] border border-[#333333]" data-testid="letter-orders">
          {orders.map((o) => (
            <li key={o.id} className="flex flex-wrap items-center gap-2 p-3">
              <div className="min-w-0 flex-1">
                <p className="text-white">{letters(o.count)} · {dollars(o.cents)}</p>
                <p className="text-xs text-gray-400">
                  {new Date(o.at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} · {where(o)}{o.problems > 0 ? ` · ${o.problems} couldn’t be delivered` : ''}
                </p>
              </div>
              {(o.state === 'placed' || o.state === 'unsure' || o.state === 'placing') && <button type="button" disabled={Boolean(busy)} className={pill(false)} onClick={() => void check(o)}>{busy === o.id ? 'Checking…' : 'Check'}</button>}
              {o.state === 'placed' && (o.status ?? 'reviewing') === 'reviewing' && <button type="button" disabled={Boolean(busy)} className={pill(false)} onClick={() => void cancel(o)}>Cancel</button>}
            </li>
          ))}
        </ul>
      )}
      {confirmDialog}
    </section>
  );
}
