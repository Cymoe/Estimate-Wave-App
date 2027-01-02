import { useEffect, useState } from 'react';
import { toolCampaignsAPI, type HandOverCheck, type ToolFrom, type ToolMailbox, type ToolRamp } from '../../lib/api';

const said = (e: unknown) => (e instanceof Error && e.message ? e.message : 'Something went wrong. Try again.');
const day = (at: string) => new Date(at).toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' });
const people = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`;
const field = 'w-full h-11 bg-black border border-[#333333] px-3 text-base md:text-sm text-white focus:outline-none focus:border-[#336699]';
const quiet = 'min-h-[44px] border border-[#444444] px-3 text-sm text-white hover:bg-[#222222] disabled:opacity-50';
const primary = 'min-h-[48px] w-full bg-[#336699] px-4 text-sm font-medium text-white hover:bg-[#2A5580] disabled:opacity-40';
const NEW = 'new';

/** What the emails go out from, with the sending tool connected. */
export function SendFrom({ smartlead, onChange }: { smartlead: boolean; onChange: (smartlead: boolean) => void }) {
  return <Choice label="Send from" value={smartlead} onChange={onChange} options={['Your Gmail (free)', 'Smartlead']} />;
}

/** Emails written one by one here, or one shared email written in the sending tool. */
export function RouteChoice({ shared, onChange }: { shared: boolean; onChange: (shared: boolean) => void }) {
  return <Choice label="What goes out" value={shared} onChange={onChange} options={['An email for each person', 'One shared email']} />;
}

function Choice({ label: name, value, onChange, options }: { label: string; value: boolean; onChange: (v: boolean) => void; options: [string, string] }) {
  return (
    <div className="grid grid-cols-2 border border-[#333333]" role="radiogroup" aria-label={name}>
      {([[false, options[0]], [true, options[1]]] as const).map(([v, label]) => (
        <button key={label} type="button" role="radio" aria-checked={value === v} onClick={() => onChange(v)} className={`min-h-[44px] px-3 text-sm ${value === v ? 'bg-[#336699] font-medium text-white' : 'bg-[#1A1A1A] text-gray-300 hover:bg-[#2A2A2A]'}`}>{label}</button>
      ))}
    </div>
  );
}

/** Which mailboxes a campaign sends from. One picked here is this company's from then on. */
export function MailboxPicker({ organizationId, value, onChange }: { organizationId: string; value: ToolFrom; onChange: (v: ToolFrom) => void }) {
  const [list, setList] = useState<ToolMailbox[]>();
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    toolCampaignsAPI.mailboxes(organizationId).then((m) => {
      if (!live) return;
      setList(m);
      onChange({ mailboxIds: m.filter((x) => x.mine).map((x) => x.id), warm: false });
    }, (e) => live && setError(said(e)));
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [organizationId]);
  if (error) return <p role="alert" className="text-sm text-red-300">{error}</p>;
  if (!list) return <p className="text-sm text-gray-500">Loading mailboxes…</p>;
  if (!list.length) return <p className="text-sm text-amber-300">No mailbox is free for this company. Add one in Smartlead first.</p>;
  const fresh = list.some((m) => !m.mine && value.mailboxIds.includes(m.id));
  return (
    <fieldset className="space-y-1" data-testid="mailbox-picker">
      <legend className="text-sm text-gray-300">Send from</legend>
      {list.map((m) => (
        <label key={m.id} className="flex min-h-[44px] items-center gap-3 break-all text-sm text-white">
          <input type="checkbox" className="h-5 w-5 shrink-0" checked={value.mailboxIds.includes(m.id)} onChange={(e) => onChange({ ...value, mailboxIds: e.target.checked ? [...value.mailboxIds, m.id] : value.mailboxIds.filter((x) => x !== m.id) })} />
          {m.email}
        </label>
      ))}
      {fresh && (
        <>
          <p className="text-xs text-gray-400">A new one belongs to this company for good: no other company can use it. It warms up for two weeks before it sends.</p>
          <label className="flex min-h-[44px] items-center gap-3 text-sm text-gray-300">
            <input type="checkbox" className="h-5 w-5 shrink-0" checked={value.warm} onChange={(e) => onChange({ ...value, warm: e.target.checked })} />The new ones are warmed up already
          </label>
        </>
      )}
    </fieldset>
  );
}

/** How many a day the company's mailboxes send, and what's next. */
export function RampCard({ organizationId }: { organizationId: string }) {
  const [ramp, setRamp] = useState<ToolRamp | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; good: boolean } | null>(null);
  useEffect(() => toolCampaignsAPI.watchRamp(organizationId, setRamp, () => {}), [organizationId]);
  if (!ramp) return null;
  const act = async (job: () => Promise<string>) => {
    setBusy(true);
    setNote(null);
    try { setNote({ text: await job(), good: true }); } catch (e) { setNote({ text: said(e), good: false }); } finally { setBusy(false); }
  };
  const notes = [...new Set(ramp.mailboxes.flatMap((m) => (m.note ? [m.note] : [])))];
  const boxes = `${ramp.mailboxes.length} ${ramp.mailboxes.length === 1 ? 'mailbox' : 'mailboxes'}`;
  return (
    <div className="space-y-2 border border-[#333333] bg-[#1A1A1A] p-4" data-testid="ramp">
      <p className="font-medium text-white">{ramp.perDay ? `About ${ramp.perDay} emails a day` : 'Warming up: no emails go out yet'} <span className="text-sm font-normal text-gray-400">from {boxes}</span></p>
      <p className="text-sm text-gray-300">{ramp.held ? 'Held: it stays at this number.' : ramp.next ? ramp.perDay ? `Goes to ${ramp.next.perDay} a day on ${day(ramp.next.at)} if few bounce.` : `Can send about ${ramp.next.perDay} a day from ${day(ramp.next.at)}. Start the campaign then.` : 'That’s the most they send.'}</p>
      {notes.map((n) => <p key={n} className="text-sm text-amber-300">{n}.</p>)}
      {ramp.mailboxes.some((m) => m.pending) && <p className="text-sm text-amber-300">Smartlead hasn’t taken the latest number yet. It’s tried again every morning.</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy} className={quiet} onClick={() => void act(async () => (await toolCampaignsAPI.hold(organizationId, !ramp.held), ramp.held ? 'Going up again each week.' : 'Held.'))}>{ramp.held ? 'Keep going up' : 'Hold here'}</button>
        <button type="button" disabled={busy} className={quiet} onClick={() => void act(async () => {
          const { paused } = await toolCampaignsAPI.pause(organizationId);
          return paused ? `Paused ${paused} ${paused === 1 ? 'campaign' : 'campaigns'}. Start ${paused === 1 ? 'it' : 'them'} again in Smartlead.` : 'Nothing was sending.';
        })}>Pause all sending</button>
      </div>
      {note && <p role={note.good ? 'status' : 'alert'} className={`text-sm ${note.good ? 'text-emerald-300' : 'text-red-300'}`}>{note.text}</p>}
    </div>
  );
}

/** The end of reading over a batch: which campaign its emails go to. Nothing is sent until that's started in Smartlead. */
export function HandOver({ organizationId, batchId, drafts, writing, onDone }: {
  organizationId: string; batchId: string; drafts: number; writing: number; onDone: (line: string, more: boolean) => void;
}) {
  const [check, setCheck] = useState<HandOverCheck>();
  const [campaigns, setCampaigns] = useState<Array<{ id: number; name: string }>>();
  const [picked, setPicked] = useState('');
  const [name, setName] = useState('');
  const [from, setFrom] = useState<ToolFrom>({ mailboxIds: [], warm: false });
  const [unsure, setUnsure] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [tries, setTries] = useState(0);
  useEffect(() => {
    let live = true;
    toolCampaignsAPI.campaigns(organizationId, batchId).then((c) => {
      if (!live) return;
      setCampaigns(c);
      setPicked((p) => p || (c[0] ? String(c[0].id) : NEW));
    }, (e) => live && setError(said(e)));
    return () => { live = false; };
  }, [organizationId, batchId]);
  // Asked again as drafts are taken out or written.
  useEffect(() => {
    let live = true;
    toolCampaignsAPI.check(organizationId, batchId, unsure).then((c) => live && setCheck(c), (e) => live && setError(said(e)));
    return () => { live = false; };
  }, [organizationId, batchId, unsure, drafts, writing, tries]);
  const again = check?.unconfirmed;
  const send = async () => {
    setBusy(true);
    setError('');
    try {
      let to = campaigns?.find((c) => c.id === (again?.campaignId ?? Number(picked)));
      if (!to && !again) {
        const made = await toolCampaignsAPI.create(organizationId, batchId, name, from);
        to = made;
        setCampaigns((c) => [made, ...(c ?? [])]);
        setPicked(String(made.id));
      }
      const r = await toolCampaignsAPI.handOver(organizationId, batchId, again?.campaignId ?? to!.id, unsure);
      const more = (check?.left.length ?? 0) > 0 || r.refused > 0;
      onDone([`${people(r.sent)} added to ${to ? `"${to.name}"` : 'the campaign'} in Smartlead. If it isn’t running yet, start it there.`, r.refused ? `Smartlead left out ${people(r.refused)}.` : '', r.problem ? `It said: ${r.problem}` : ''].filter(Boolean).join(' '), more);
    } catch (e) {
      setError(said(e));
    } finally {
      setBusy(false);
      setTries((n) => n + 1);
    }
  };
  const ready = again ? true : Boolean(check?.count) && writing === 0 && (picked === NEW ? Boolean(name.trim() && from.mailboxIds.length) : Boolean(picked));
  return (
    <div className="space-y-4 border-t border-[#333333] pt-4" data-testid="hand-over">
      {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
      <RampCard organizationId={organizationId} />
      {again ? (
        <p className="text-sm text-amber-300">Smartlead hasn’t confirmed {people(again.count)}. Trying again adds nobody twice.</p>
      ) : (
        <>
          <label className="block text-sm text-gray-300">Smartlead campaign
            <select value={picked} disabled={!campaigns} onChange={(e) => setPicked(e.target.value)} className={`${field} mt-1`} data-testid="hand-over-campaign">
              {campaigns?.map((c) => <option key={c.id} value={String(c.id)}>{c.name}</option>)}
              <option value={NEW}>New campaign…</option>
            </select>
          </label>
          {picked === NEW && (
            <>
              <input value={name} onChange={(e) => setName(e.target.value)} aria-label="Campaign name" placeholder="Name, like Midland apartments" className={field} />
              <MailboxPicker organizationId={organizationId} value={from} onChange={setFrom} />
            </>
          )}
          {check && check.left.length > 0 && <ul className="list-disc pl-5 text-sm text-gray-400">{check.left.map((l) => <li key={l}>{l}</li>)}</ul>}
          {check && (check.unchecked > 0 || unsure) && (
            <label className="flex items-start gap-3 text-sm text-gray-300">
              <input type="checkbox" checked={unsure} onChange={(e) => setUnsure(e.target.checked)} className="mt-0.5 h-5 w-5 shrink-0" />
              <span>Also send to addresses not confirmed as working<span className="block text-xs text-gray-500">More of these bounce, which hurts your mailboxes.</span></span>
            </label>
          )}
        </>
      )}
      <button type="button" disabled={busy || !ready} onClick={() => void send()} className={primary} data-testid="hand-over-send">
        {busy ? 'Sending to Smartlead…' : again ? 'Try again' : writing ? `Writing ${writing} more…` : `Approve and send ${people(check?.count ?? 0)} to Smartlead`}
      </button>
    </div>
  );
}
