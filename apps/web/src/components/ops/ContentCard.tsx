import React, { useEffect, useState } from 'react';
import { useConfirm } from '../common/ConfirmDialog';
import { contentAPI, growthAPI, trendsAPI, type ContentStatus, type GrowthStatus, type TrendPlatform } from '../../lib/api';
import { useContent, useContentTrends, useGrowthAdmin } from '../../lib/live';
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

export interface TrendsData {
  keys: { youtube: { hint?: string; fromServer: boolean } | null; apify: { hint?: string; fromServer: boolean } | null };
  topics: string[];
  topic: string | null;
  videos: Array<{ id: string; platform: TrendPlatform; url: string; creator: string | null; views: number; likes: number | null; postedAt: string | null; hook: string; perDay: number }>;
}

const PLATFORM_NAMES: Record<TrendPlatform, string> = { tiktok: 'TikTok', instagram: 'Instagram', youtube: 'YouTube' };
const count = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 100) / 10}K` : String(n));

/** One key for Find what's working: pasted once, checked with its service, then only its last four show. */
const TrendKey: React.FC<{ which: 'youtube' | 'apify'; label: string; hint: string; saved: TrendsData['keys']['youtube'] }> = ({ which, label, hint, saved }) => {
  const { busy, error, setError, attempt } = useAttempt();
  const [key, setKey] = useState('');
  if (saved?.fromServer) return <p className="text-xs text-emerald-300">{label}: set on the server.</p>;
  if (saved)
    return (
      <p className="text-xs text-gray-400" aria-label={`${label} saved`}>
        <span className="text-emerald-300">{label} saved</span> · ends …{saved.hint}{' '}
        <button type="button" className="underline" disabled={busy} onClick={() => void attempt(() => trendsAPI.removeKey(which))}>
          Remove
        </button>
      </p>
    );
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap gap-2">
        <input type="password" autoComplete="off" className={`${input} !w-auto flex-1 min-w-[12rem]`} aria-label={label} placeholder={label} value={key} disabled={busy} onChange={(e) => setKey(e.target.value)} />
        <button
          type="button"
          className={secondary}
          disabled={busy || !key.trim()}
          onClick={async () => {
            if (await attempt(() => trendsAPI.saveKey(which, key), 'That key wasn’t saved.')) setKey('');
          }}
        >
          {busy ? 'Checking…' : `Save ${label.toLowerCase()}`}
        </button>
      </div>
      <p className="text-xs text-gray-500">{hint}</p>
      <ErrorLine error={error} onDismiss={() => setError(null)} />
    </div>
  );
};

/** Find what's working: the most-viewed recent videos on a topic, to learn from and save as videos worth copying. */
const Trends: React.FC = () => {
  const [topic, setTopic] = useState('');
  const [shown, setShown] = useState<string | undefined>(undefined);
  const data = useContentTrends<TrendsData>(shown);
  const { busy, error, setError, attempt } = useAttempt();
  const [platforms, setPlatforms] = useState<TrendPlatform[]>(['tiktok', 'instagram', 'youtube']);
  const [note, setNote] = useState<string | null>(null);
  const [byDay, setByDay] = useState(false);
  if (!data) return null;
  const toggle = (p: TrendPlatform) => setPlatforms(platforms.includes(p) ? platforms.filter((x) => x !== p) : [...platforms, p]);
  const videos = [...data.videos].sort((a, b) => (byDay ? b.perDay - a.perDay : b.views - a.views));
  return (
    <section className="space-y-3" aria-label="Find what's working">
      <div>
        <h3 className="text-sm text-gray-200">Find what’s working</h3>
        <p className="text-xs text-gray-500">The most-viewed videos of the last 30 days on a topic. Save the good ones as videos worth copying.</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <input className={`${input} !w-auto flex-1 min-w-[12rem]`} aria-label="Topic" placeholder="e.g. AI for contractors" value={topic} disabled={busy} onChange={(e) => setTopic(e.target.value)} />
        {(['tiktok', 'instagram', 'youtube'] as TrendPlatform[]).map((p) => (
          <label key={p} className="flex items-center gap-1 text-xs text-gray-300">
            <input type="checkbox" checked={platforms.includes(p)} disabled={busy} onChange={() => toggle(p)} aria-label={PLATFORM_NAMES[p]} />
            {PLATFORM_NAMES[p]}
          </label>
        ))}
        <button
          type="button"
          className={primary}
          disabled={busy || !topic.trim() || platforms.length === 0}
          onClick={() =>
            void attempt(async () => {
              setNote(null);
              const r = await trendsAPI.search(topic, platforms);
              setShown(topic.trim().toLowerCase());
              setNote(`${r.found} video${r.found === 1 ? '' : 's'} found.${r.problems.length ? ` ${r.problems.join(' ')}` : ''}`);
            }, 'The search didn’t go through. Try again.')
          }
        >
          {busy ? 'Searching…' : 'Search'}
        </button>
      </div>
      {note && (
        <p role="status" className="text-xs text-gray-300">
          {note}
        </p>
      )}
      <ErrorLine error={error} onDismiss={() => setError(null)} />
      {data.topics.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-gray-500">Searched:</span>
          {data.topics.map((t) => (
            <button key={t} type="button" className={`rounded-full border px-3 py-1 ${t === data.topic ? 'border-[#336699] text-white' : 'border-[#333] text-gray-400'}`} onClick={() => setShown(t)}>
              {t}
            </button>
          ))}
          <label className="ml-auto flex items-center gap-1 text-gray-400">
            <input type="checkbox" checked={byDay} onChange={(e) => setByDay(e.target.checked)} aria-label="Sort by views a day" /> Sort by views a day
          </label>
        </div>
      )}
      {videos.length > 0 && (
        <ul className="divide-y divide-[#2A2A2A] border border-[#2A2A2A] rounded" aria-label="Videos found">
          {videos.map((x) => (
            <li key={x.id} className="p-3 flex flex-wrap items-start gap-3">
              <div className="flex-1 min-w-[14rem]">
                <p className="text-sm text-gray-200">“{x.hook || 'No caption'}”</p>
                <p className="text-xs text-gray-400">
                  {PLATFORM_NAMES[x.platform]} · {count(x.views)} views{x.perDay ? ` · ${count(x.perDay)} a day` : ''}
                  {x.creator ? ` · @${x.creator}` : ''}{' '}
                  <a href={x.url} target="_blank" rel="noreferrer" className="text-[#6FA8DC] underline">
                    Watch
                  </a>
                </p>
              </div>
              <button type="button" className={secondary} disabled={busy} onClick={() => void attempt(() => trendsAPI.saveAsExample(x.id))}>
                Save
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="space-y-2 border-t border-[#2A2A2A] pt-3">
        <TrendKey which="apify" label="Apify token" hint="For TikTok and Instagram: apify.com → Settings → API & Integrations. A search costs a few cents." saved={data.keys.apify} />
        <TrendKey which="youtube" label="YouTube key" hint="For YouTube: Google Cloud console → enable YouTube Data API v3 → Credentials → API key. Free." saved={data.keys.youtube} />
      </div>
    </section>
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
      <Trends />
      <Examples examples={data.examples} />
      <GrowthSection />
    </div>
  );
};
