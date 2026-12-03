import React, { useEffect, useState } from 'react';
import { useConfirm } from '../common/ConfirmDialog';
import { contentAPI, growthAPI, type ContentStatus, type GrowthStatus } from '../../lib/api';
import { useContent, useGrowthAdmin } from '../../lib/live';
import { ErrorLine, describeError, input, primary, secondary } from './ui';

export interface ContentExample {
  id: string;
  url: string;
  platform: string;
  hook: string;
  why: string | null;
  createdAt: string;
}
export interface ContentIdea {
  id: string;
  title: string;
  notes: string | null;
  script: string | null;
  scriptProblems: string[];
  exampleId: string | null;
  status: ContentStatus;
  postUrl: string | null;
  dms: number;
  updatedAt: string;
}
export interface ContentTab {
  examples: ContentExample[];
  ideas: ContentIdea[];
  canSeed: boolean;
}

const STATUSES: Array<[ContentStatus, string]> = [
  ['idea', 'Idea'],
  ['filmed', 'Filmed'],
  ['posted', 'Posted'],
];

/** Runs one change, showing what went wrong in words. */
function useAttempt() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const attempt = async (work: () => Promise<unknown>, fallback = 'That didn’t save. Try again.'): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      await work();
      return true;
    } catch (err) {
      setError(describeError(err, fallback));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, setError, attempt };
}

/** A video someone else made that's worth copying the shape of: added by pasting its link. */
const Examples: React.FC<{ examples: ContentExample[] }> = ({ examples }) => {
  const { busy, error, setError, attempt } = useAttempt();
  const [confirm, confirmDialog] = useConfirm();
  const [url, setUrl] = useState('');
  const [hook, setHook] = useState('');
  const [why, setWhy] = useState('');
  const add = async () => {
    if (await attempt(() => contentAPI.addExample(url, hook, why || undefined))) {
      setUrl('');
      setHook('');
      setWhy('');
    }
  };
  return (
    <section className="space-y-3" aria-label="Examples">
      {confirmDialog}
      <div>
        <h3 className="text-sm text-gray-200">Videos worth copying</h3>
        <p className="text-xs text-gray-500">Paste the link of a video that did well, what it opened with, and why it worked. Copy its shape, never its words.</p>
      </div>
      <div className="grid gap-2 md:grid-cols-3">
        <input className={input} aria-label="Video link" placeholder="https://…" value={url} onChange={(e) => setUrl(e.target.value)} disabled={busy} />
        <input className={input} aria-label="Its hook" placeholder="What it opened with" value={hook} onChange={(e) => setHook(e.target.value)} disabled={busy} />
        <input className={input} aria-label="Why it worked" placeholder="Why it worked (optional)" value={why} onChange={(e) => setWhy(e.target.value)} disabled={busy} />
      </div>
      <button type="button" className={secondary} disabled={busy || !url.trim() || !hook.trim()} onClick={() => void add()}>
        Save this video
      </button>
      <ErrorLine error={error} onDismiss={() => setError(null)} />
      {examples.length === 0 ? (
        <p className="text-xs text-gray-500">None saved yet.</p>
      ) : (
        <ul className="divide-y divide-[#2A2A2A] border border-[#2A2A2A] rounded">
          {examples.map((e) => (
            <li key={e.id} className="p-3 flex flex-wrap items-start gap-3">
              <div className="flex-1 min-w-[12rem]">
                <p className="text-sm text-gray-200">“{e.hook}”</p>
                {e.why && <p className="text-xs text-gray-400">Worked because {e.why}</p>}
                <a href={e.url} target="_blank" rel="noreferrer" className="text-xs text-[#6FA8DC] underline break-all">
                  {e.platform}
                </a>
              </div>
              <button
                type="button"
                className={secondary}
                disabled={busy}
                onClick={async () => {
                  if (await confirm({ title: 'Remove this video?', message: 'Ideas that copied its shape keep their scripts.', confirmLabel: 'Remove' }))
                    await attempt(() => contentAPI.removeExample(e.id));
                }}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
};

/** One video of the owner's own: its notes, its script, and where it stands. */
const IdeaRow: React.FC<{ idea: ContentIdea; examples: ContentExample[] }> = ({ idea, examples }) => {
  const { busy, error, setError, attempt } = useAttempt();
  const [confirm, confirmDialog] = useConfirm();
  const [open, setOpen] = useState(false);
  const [script, setScript] = useState(idea.script ?? '');
  const [postUrl, setPostUrl] = useState(idea.postUrl ?? '');
  const [dms, setDms] = useState(String(idea.dms));
  const [writing, setWriting] = useState(false);
  // Follows what is saved until someone types.
  useEffect(() => setScript(idea.script ?? ''), [idea.script]);
  useEffect(() => setPostUrl(idea.postUrl ?? ''), [idea.postUrl]);
  useEffect(() => setDms(String(idea.dms)), [idea.dms]);
  const write = async () => {
    setWriting(true);
    await attempt(() => contentAPI.writeScript(idea.id), 'The script couldn’t be written. Try again.');
    setWriting(false);
  };
  const scriptChanged = script.trim() !== (idea.script ?? '');
  return (
    <li className="p-3 space-y-2" aria-label={idea.title}>
      {confirmDialog}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="flex-1 min-w-[12rem] text-left text-sm text-gray-200" aria-expanded={open} onClick={() => setOpen(!open)}>
          {idea.title}
        </button>
        <select
          className={`${input} !w-auto`}
          aria-label={`Where “${idea.title}” stands`}
          value={idea.status}
          disabled={busy}
          onChange={(e) => void attempt(() => contentAPI.updateIdea(idea.id, { status: e.target.value as ContentStatus }))}
        >
          {STATUSES.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        {idea.status === 'posted' && <span className="text-xs text-gray-400">{idea.dms} DM{idea.dms === 1 ? '' : 's'}</span>}
      </div>
      {open && (
        <div className="space-y-3 pl-1">
          {idea.notes && <p className="text-xs text-gray-400">{idea.notes}</p>}
          <div className="flex flex-wrap items-center gap-2">
            <select
              className={`${input} !w-auto`}
              aria-label="Copy the shape of"
              value={idea.exampleId ?? ''}
              disabled={busy}
              onChange={(e) => void attempt(() => contentAPI.updateIdea(idea.id, { exampleId: e.target.value || null }))}
            >
              <option value="">No example to copy</option>
              {examples.map((e) => (
                <option key={e.id} value={e.id}>
                  Copy the shape of: {e.hook.slice(0, 60)}
                </option>
              ))}
            </select>
            <button type="button" className={primary} disabled={busy} onClick={() => void write()}>
              {writing ? 'Writing…' : idea.script ? 'Write it again' : 'Write the script'}
            </button>
          </div>
          {idea.scriptProblems.length > 0 && (
            <p className="text-xs text-amber-200/80" role="status">
              Check before filming: {idea.scriptProblems.join('; ')}.
            </p>
          )}
          <textarea
            className={`${input} min-h-[9rem] font-mono text-xs`}
            aria-label="Script"
            placeholder="No script yet. Press Write the script, or type your own."
            value={script}
            disabled={busy}
            onChange={(e) => setScript(e.target.value)}
          />
          <p className="text-xs text-gray-500">Numbers come only from your ads in the app. Anything in [brackets] is yours to fill in before filming.</p>
          {scriptChanged && (
            <button type="button" className={secondary} disabled={busy} onClick={() => void attempt(() => contentAPI.updateIdea(idea.id, { script }))}>
              Save the script
            </button>
          )}
          {idea.status === 'posted' && (
            <div className="flex flex-wrap items-center gap-2">
              <input className={`${input} !w-auto flex-1 min-w-[12rem]`} aria-label="Link to the post" placeholder="Link to the post" value={postUrl} disabled={busy} onChange={(e) => setPostUrl(e.target.value)} />
              <input className={`${input} !w-24`} aria-label="GROWTH DMs" type="number" min={0} value={dms} disabled={busy} onChange={(e) => setDms(e.target.value)} />
              <button
                type="button"
                className={secondary}
                disabled={busy || (postUrl.trim() === (idea.postUrl ?? '') && dms === String(idea.dms))}
                onClick={() => void attempt(() => contentAPI.updateIdea(idea.id, { postUrl, dms: Number(dms) || 0 }))}
              >
                Save
              </button>
            </div>
          )}
          <button
            type="button"
            className="text-xs text-gray-500 underline"
            disabled={busy}
            onClick={async () => {
              if (await confirm({ title: `Remove “${idea.title}”?`, message: 'Its script goes with it.', confirmLabel: 'Remove' })) await attempt(() => contentAPI.removeIdea(idea.id));
            }}
          >
            Remove this idea
          </button>
        </div>
      )}
      <ErrorLine error={error} onDismiss={() => setError(null)} />
    </li>
  );
};

export interface GrowthAdmin {
  settings: { instagram: string; tiktok: string; showNumbers: boolean };
  applications: Array<{
    id: string;
    name: string;
    company: string;
    email: string;
    phone: string;
    town: string;
    state: string;
    jobsPerMonth: string | null;
    adSpend: string | null;
    instagram: string | null;
    notes: string | null;
    status: GrowthStatus;
    createdAt: string;
  }>;
}

const GROWTH_STATUSES: Array<[GrowthStatus, string]> = [
  ['new', 'New'],
  ['talking', 'Talking'],
  ['signed', 'Signed'],
  ['declined', 'Declined'],
];

/** The public growth page (/growth): where people find the owner, whether GoodFit's numbers show, and who applied. */
const GrowthSection: React.FC = () => {
  const data = useGrowthAdmin<GrowthAdmin>();
  const { busy, error, setError, attempt } = useAttempt();
  const [confirm, confirmDialog] = useConfirm();
  const [instagram, setInstagram] = useState('');
  const [tiktok, setTiktok] = useState('');
  useEffect(() => setInstagram(data?.settings.instagram ?? ''), [data?.settings.instagram]);
  useEffect(() => setTiktok(data?.settings.tiktok ?? ''), [data?.settings.tiktok]);
  if (!data) return null;
  const changed = instagram !== data.settings.instagram || tiktok !== data.settings.tiktok;
  const fresh = data.applications.filter((a) => a.status === 'new').length;
  return (
    <section className="space-y-3" aria-label="Growth page">
      {confirmDialog}
      <div>
        <h3 className="text-sm text-gray-200">Growth page</h3>
        <p className="text-xs text-gray-500">
          The page your videos send painting company owners to: <a href="/growth" target="_blank" rel="noreferrer" className="text-[#6FA8DC] underline">/growth</a>. Your story, your videos, and a form for those who won’t DM.
        </p>
      </div>
      <div className="grid gap-2 md:grid-cols-[1fr_1fr_auto]">
        <input className={input} aria-label="Instagram handle" placeholder="Instagram handle" value={instagram} disabled={busy} onChange={(e) => setInstagram(e.target.value)} />
        <input className={input} aria-label="TikTok handle" placeholder="TikTok handle" value={tiktok} disabled={busy} onChange={(e) => setTiktok(e.target.value)} />
        <button type="button" className={secondary} disabled={busy || !changed} onClick={() => void attempt(() => growthAPI.saveSettings({ instagram, tiktok }))}>
          Save handles
        </button>
      </div>
      <label className="flex items-center gap-2 text-sm text-gray-300">
        <input type="checkbox" aria-label="Show GoodFit's numbers" checked={data.settings.showNumbers} disabled={busy} onChange={(e) => void attempt(() => growthAPI.saveSettings({ showNumbers: e.target.checked }))} />
        Show GoodFit’s ad numbers on the page (spend, leads, estimates booked, jobs sold; totals only)
      </label>
      <ErrorLine error={error} onDismiss={() => setError(null)} />
      <p className="text-xs text-gray-400">
        {data.applications.length === 0 ? 'No applications yet.' : `${data.applications.length} application${data.applications.length === 1 ? '' : 's'}${fresh ? `, ${fresh} new` : ''}.`}
      </p>
      {data.applications.length > 0 && (
        <ul className="divide-y divide-[#2A2A2A] border border-[#2A2A2A] rounded" aria-label="Growth applications">
          {data.applications.map((a) => (
            <li key={a.id} className="p-3 flex flex-wrap items-start gap-3">
              <div className="flex-1 min-w-[14rem] text-sm">
                <p className="text-gray-200">
                  {a.company} · {a.name} <span className="text-gray-500">({a.town}, {a.state})</span>
                </p>
                <p className="text-xs text-gray-400 break-all">
                  {a.phone} · {a.email}
                  {a.instagram ? ` · @${a.instagram}` : ''}
                </p>
                <p className="text-xs text-gray-500">
                  {[a.jobsPerMonth ? `${a.jobsPerMonth} jobs a month` : '', a.adSpend ? `${a.adSpend} a month on ads` : ''].filter(Boolean).join(' · ')}
                  {a.notes ? ` · ${a.notes}` : ''}
                </p>
              </div>
              <select
                className={`${input} !w-auto`}
                aria-label={`Where ${a.company} stands`}
                value={a.status}
                disabled={busy}
                onChange={(e) => void attempt(() => growthAPI.setStatus(a.id, e.target.value as GrowthStatus))}
              >
                {GROWTH_STATUSES.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="text-xs text-gray-500 underline"
                disabled={busy}
                onClick={async () => {
                  if (await confirm({ title: `Remove ${a.company}’s application?`, message: 'It can’t be brought back.', confirmLabel: 'Remove' })) await attempt(() => growthAPI.remove(a.id));
                }}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
};

/** Ops → Content: videos worth copying, the owner's video ideas with their scripts, and how each did. */
export const ContentCard: React.FC = () => {
  const data = useContent<ContentTab>();
  const { busy, error, setError, attempt } = useAttempt();
  const [title, setTitle] = useState('');
  const [notes, setNotes] = useState('');
  if (!data) return <p className="text-sm text-gray-500">Loading…</p>;
  const posted = data.ideas.filter((i) => i.status === 'posted');
  const dms = posted.reduce((sum, i) => sum + i.dms, 0);
  return (
    <div className="space-y-8">
      <p className="text-sm text-gray-400">
        Short videos about what you really do, each ending with “DM me ‘GROWTH’”. {posted.length} posted · {dms} GROWTH DM{dms === 1 ? '' : 's'}
      </p>
      <section className="space-y-3" aria-label="Video ideas">
        <div>
          <h3 className="text-sm text-gray-200">Your videos</h3>
          <p className="text-xs text-gray-500">Open one to write its script from your ads’ real numbers, then mark it filmed and posted.</p>
        </div>
        {data.canSeed && (
          <button type="button" className={secondary} disabled={busy} onClick={() => void attempt(() => contentAPI.seedIdeas())}>
            Add the tactics you’ve already done
          </button>
        )}
        {data.ideas.length > 0 && (
          <ul className="divide-y divide-[#2A2A2A] border border-[#2A2A2A] rounded">
            {data.ideas.map((idea) => (
              <IdeaRow key={idea.id} idea={idea} examples={data.examples} />
            ))}
          </ul>
        )}
        <div className="grid gap-2 md:grid-cols-[1fr_2fr_auto]">
          <input className={input} aria-label="New video title" placeholder="New video idea" value={title} disabled={busy} onChange={(e) => setTitle(e.target.value)} />
          <input className={input} aria-label="What happened" placeholder="What happened, with any real numbers (optional)" value={notes} disabled={busy} onChange={(e) => setNotes(e.target.value)} />
          <button
            type="button"
            className={secondary}
            disabled={busy || !title.trim()}
            onClick={async () => {
              if (await attempt(() => contentAPI.addIdea(title, notes || undefined))) {
                setTitle('');
                setNotes('');
              }
            }}
          >
            Add idea
          </button>
        </div>
        <ErrorLine error={error} onDismiss={() => setError(null)} />
      </section>
      <Examples examples={data.examples} />
      <GrowthSection />
    </div>
  );
};
