import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Ban, Check, ChevronLeft, ChevronRight, MessageSquare } from 'lucide-react';
import { fillText, smsLink, TEXT_MAX, textProblem } from '../../../convex/lib/ownerText';
import { ownerTextsAPI, type TextOwner, type TextQueue, type TextStatus } from '../../lib/api';
import { SlideOutDrawer } from '../common/SlideOutDrawer';
import { phoneText, textedText } from './format';

const errorText = (err: unknown) => (err instanceof Error && err.message ? err.message : "That didn't work. Try again.");
const PAGE = 200;
const field = 'mt-1 block w-full min-w-0 min-h-[44px] rounded border border-[#333] bg-[#1A1A1A] px-3 py-2 text-base text-white focus:border-[#336699] focus:outline-none';
const primary = 'flex min-h-[48px] w-full items-center justify-center gap-2 rounded bg-[#336699] px-4 text-base font-medium text-white hover:bg-[#2a5580] disabled:opacity-50';
const plain = 'flex min-h-[48px] w-full items-center justify-center gap-2 rounded border border-[#444] px-4 text-base text-white hover:bg-[#222] disabled:opacity-50';
// The owner whose text was opened and not answered for. The phone can drop this page while Messages is open; coming
// back, that owner is first again with "Did you send it?", so nobody is texted twice.
const openedKey = (organizationId: string) => `owner-text-opened:${organizationId}`;
const readOpened = (organizationId: string) => {
  try {
    return localStorage.getItem(openedKey(organizationId));
  } catch {
    return null;
  }
};
const keepOpened = (organizationId: string, contactId: string | null) => {
  try {
    if (contactId) localStorage.setItem(openedKey(organizationId), contactId);
    else localStorage.removeItem(openedKey(organizationId));
  } catch {
    // Private browsing: the page just won't remember.
  }
};

/** The whole line: nobody dropped, the ones already texted last, each noted along with a number two of them share. */
function lineUp(owners: TextOwner[]): TextOwner[] {
  const line = [...owners.filter((o) => !o.texted), ...owners.filter((o) => o.texted)];
  return line.map((o, i) => {
    const same = o.phone ? line.slice(0, i).find((b) => b.phone === o.phone) : undefined;
    return { ...o, notes: [...(o.texted ? [textedText(o.texted)] : []), ...(o.notes ?? []), ...(same ? [`Same number as ${same.name}`] : [])] };
  });
}

/**
 * "Text these owners": one owner at a time. Open text opens Messages on this phone with the text written; the person
 * sends it, comes back and says what happened, and the next owner comes up. The app itself sends nothing.
 */
export const TextSheet: React.FC<{ open: boolean; organizationId: string; listId?: string; contactIds: string[]; onClose: () => void }> = ({ open, organizationId, listId, contactIds, onClose }) => {
  const [status, setStatus] = useState<TextStatus | null>(null);
  const [step, setStep] = useState<'message' | 'send'>('message');
  const [sender, setSender] = useState('');
  const [body, setBody] = useState('');
  const [queue, setQueue] = useState<TextQueue | null>(null);
  const [at, setAt] = useState(0);
  // The owner whose text was opened: only then are the answers offered.
  const [opened, setOpened] = useState<string | null>(null);
  const [ready, setReady] = useState<{ contactId: string; blocked?: string } | null>(null);
  const [last, setLast] = useState<{ id: string; name: string; at: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const [number, setNumber] = useState('');
  const [note, setNote] = useState<string | null>(null);
  // The owners on the page when this opened; a change behind it doesn't start the line over.
  const ids = useRef(contactIds);

  useEffect(() => {
    let live = true;
    ownerTextsAPI.status(organizationId).then(
      (s) => {
        if (!live) return;
        setStatus(s);
        setSender(s.template.sender);
        setBody(s.template.body);
        setStep(s.saved ? 'send' : 'message');
      },
      (e) => live && setError(errorText(e)),
    );
    void (async () => {
      const owners: TextOwner[] = [];
      const leftOut = { stopped: 0, skipped: 0 };
      for (let i = 0; i < ids.current.length && live; i += PAGE) {
        const part = await ownerTextsAPI.next(organizationId, ids.current.slice(i, i + PAGE), listId);
        owners.push(...part.owners);
        leftOut.stopped += part.leftOut.stopped;
        leftOut.skipped += part.leftOut.skipped;
      }
      const all: TextQueue = { owners: lineUp(owners), leftOut };
      if (!live) return;
      const waiting = all.owners.findIndex((o) => o.contactId === readOpened(organizationId));
      if (waiting >= 0) {
        const [o] = all.owners.splice(waiting, 1);
        all.owners.unshift(o);
        setOpened(o.contactId);
      }
      setQueue(all);
    })().catch((e) => live && setError(errorText(e)));
    return () => {
      live = false;
    };
  }, [organizationId, listId]);

  const owner: TextOwner | undefined = queue?.owners[at];
  const phone = owner?.phone;
  const contactId = owner?.contactId;
  const check = useCallback(() => {
    if (!phone || !contactId) return () => {};
    let live = true;
    ownerTextsAPI.check(organizationId, contactId, phone).then(
      (r) => live && setReady({ contactId, blocked: r.blocked }),
      (e) => live && setError(errorText(e)),
    );
    return () => {
      live = false;
    };
  }, [organizationId, contactId, phone]);
  // Asked again as each owner comes up: the number may have said stop, the day's texts or the hours run out.
  useEffect(() => (step === 'send' ? check() : undefined), [check, step]);

  const draft = { sender, body };
  const problem = textProblem(draft);
  const mine = ready && ready.contactId === contactId ? ready : null;
  const text = owner ? fillText(draft, owner) : '';

  const act = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      await work();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const nextOwner = () => {
    setOpened(null);
    keepOpened(organizationId, null);
    setAt((n) => n + 1);
  };
  const refresh = async () => setStatus(await ownerTextsAPI.status(organizationId));
  const save = () =>
    act(async () => {
      await ownerTextsAPI.saveTemplate(organizationId, draft);
      setStep('send');
    });
  const markSent = (o: TextOwner) =>
    act(async () => {
      const id = await ownerTextsAPI.sent(organizationId, o.contactId, o.phone);
      setLast({ id, name: o.name, at });
      nextOwner();
      await refresh();
    });
  const askedToStop = (o: TextOwner) =>
    act(async () => {
      await ownerTextsAPI.sent(organizationId, o.contactId, o.phone);
      await ownerTextsAPI.stop(organizationId, o.phone);
      setLast(null);
      setNote(`${o.name} won't be texted or called again.`);
      nextOwner();
      await refresh();
    });
  const undo = () =>
    act(async () => {
      if (!last || !queue) return;
      await ownerTextsAPI.undoSent(organizationId, last.id);
      setLast(null);
      setOpened(null);
      setAt(last.at);
      await refresh();
    });
  const stopNumber = (n: string) =>
    act(async () => {
      const { name } = await ownerTextsAPI.stop(organizationId, n);
      setNumber('');
      setLast(null);
      setNote(`${name || 'That number'} won't be texted or called again.`);
      await refresh();
    });

  return (
    <SlideOutDrawer isOpen={open} onClose={onClose} title="Text these owners">
      <div className="space-y-4 p-4 text-sm text-gray-300">
        {error && <p role="alert" className="text-red-400">{error}</p>}
        {note && <p role="status" className="text-emerald-300">{note}</p>}
        {!status || !queue ? (
          !error && <p className="text-gray-400">Getting the owners…</p>
        ) : step === 'message' ? (
          <>
            <label className="block">Your name
              <input className={field} value={sender} maxLength={60} onChange={(e) => setSender(e.target.value)} />
            </label>
            <label className="block">Your message
              <textarea className={field} rows={7} value={body} onChange={(e) => setBody(e.target.value)} />
            </label>
            <p className="text-xs text-gray-400">The parts in {'{ }'} fill in by themselves for each owner. Up to {TEXT_MAX} characters.</p>
            <div>
              <p className="text-xs text-gray-400">How it will read</p>
              <p className="mt-1 whitespace-pre-wrap break-words rounded bg-[#1A1A1A] p-3 text-white" data-testid="text-preview">
                {fillText(draft, owner ?? { first: 'Mary', address: '3 Oak St' })}
              </p>
            </div>
            {problem && <p className="text-amber-300">{problem}</p>}
            <button type="button" className={primary} disabled={busy || Boolean(problem)} onClick={() => void save()}>Save and start</button>
          </>
        ) : (
          <>
            {owner ? (
              <>
                <p className="text-xs text-gray-400" data-testid="text-place">
                  {at + 1} of {queue.owners.length} · {status.sentToday} of {status.perDay} texts today
                </p>
                <div>
                  <p className="text-lg font-medium text-white">{owner.name}</p>
                  <p className="text-gray-400">{[owner.phone && phoneText(owner.phone), owner.address].filter(Boolean).join(' · ')}</p>
                  {owner.notes?.length > 0 && <p className="mt-1 text-red-400" data-testid="text-notes">{owner.notes.join(' · ')}</p>}
                </div>
                {owner.phone && <p className="whitespace-pre-wrap break-words rounded bg-[#1A1A1A] p-3 text-base text-white" data-testid="text-body">{text}</p>}
                {opened === owner.contactId ? (
                  <div className="space-y-2">
                    <p className="text-gray-300">Did you send it?</p>
                    <button type="button" className={primary} disabled={busy} onClick={() => void markSent(owner)}><Check className="h-5 w-5" /> Sent</button>
                    <button type="button" className={plain} disabled={busy} onClick={nextOwner}>I didn't send it</button>
                    <button type="button" className={plain} disabled={busy} onClick={() => void askedToStop(owner)}><Ban className="h-4 w-4" /> Sent, and they asked me to stop</button>
                    <a href={smsLink(owner.phone, text)} className="block py-3 text-center text-gray-400 underline">Open the text again</a>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {!owner.phone ? null : mine?.blocked ? (
                      <p className="text-amber-300" data-testid="text-blocked">{mine.blocked}</p>
                    ) : mine && !problem ? (
                      <a href={smsLink(owner.phone, text)} onClick={() => (keepOpened(organizationId, owner.contactId), setOpened(owner.contactId))} className={primary} data-testid="open-text"><MessageSquare className="h-5 w-5" /> Open text</a>
                    ) : (
                      <button type="button" className={primary} disabled><MessageSquare className="h-5 w-5" /> Open text</button>
                    )}
                    <div className="flex gap-2">
                      <button type="button" className={plain} disabled={busy || at === 0} onClick={() => setAt(at - 1)}><ChevronLeft className="h-5 w-5" /> Back</button>
                      <button type="button" className={plain} disabled={busy} onClick={nextOwner}>Next <ChevronRight className="h-5 w-5" /></button>
                    </div>
                  </div>
                )}
              </>
            ) : (
              <p className="text-base text-white" data-testid="text-done">{queue.owners.length ? "That's everyone on this list." : 'You marked off everyone on this list.'}</p>
            )}
            {!owner && queue.owners.length > 0 && (
              <button type="button" className={plain} disabled={busy} onClick={() => setAt(queue.owners.length - 1)}><ChevronLeft className="h-5 w-5" /> Back</button>
            )}
            {last && (
              <p className="text-gray-400">
                Marked sent: {last.name}. <button type="button" className="min-h-[44px] px-1 text-white underline" disabled={busy} onClick={() => void undo()}>Undo</button>
              </p>
            )}
            <div className="flex flex-wrap gap-x-4 border-t border-[#333] pt-2">
              <button type="button" className="min-h-[44px] text-gray-300 underline" onClick={() => setStep('message')}>Change the message</button>
              <button type="button" className="min-h-[44px] text-gray-300 underline" aria-expanded={stopping} onClick={() => setStopping(!stopping)}>Someone said stop</button>
            </div>
            {stopping && (
              <div className="space-y-2">
                <form className="flex items-end gap-2" onSubmit={(e) => (e.preventDefault(), void stopNumber(number))}>
                  <label className="min-w-0 flex-1">Their number
                    <input className={field} type="tel" value={number} onChange={(e) => setNumber(e.target.value)} />
                  </label>
                  <button type="submit" className="min-h-[44px] shrink-0 rounded border border-[#444] px-4 text-white disabled:opacity-50" disabled={busy || !number.trim()}>Stop</button>
                </form>
                {status.recent.length > 0 && <p className="text-xs text-gray-400">Or pick them:</p>}
                <ul className="divide-y divide-[#2a2a2a]">
                  {status.recent.map((r) => (
                    <li key={r.phone} className="flex items-center justify-between gap-3">
                      <span className="min-w-0 truncate">{r.name} · {phoneText(r.phone)}</span>
                      <button type="button" className="min-h-[44px] shrink-0 text-white underline" disabled={busy} aria-label={`${r.name} said stop`} onClick={() => void stopNumber(r.phone)}>Stop</button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
      </div>
    </SlideOutDrawer>
  );
};
