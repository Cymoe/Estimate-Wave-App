import { buyInquiry, landInquiry, type Buying } from '../../../convex/lib/fillIns';
import React, { useEffect, useMemo, useState } from 'react';
import { ChevronDown, Mail, X } from 'lucide-react';
import { SlideOutDrawer } from '../common/SlideOutDrawer';
import { useConfirm } from '../common/ConfirmDialog';
import { HandOver, MailboxPicker, RouteChoice, SendFrom } from './HandOver';
import { emailAPI, sendingToolAPI, toolCampaignsAPI, type CampaignEmail, type EmailCampaign, type EmailLeftOut, type EmailTemplate, type MailboxInfo, type ToolCampaign, type ToolCheck, type ToolFrom, type ToolStatus } from '../../lib/api';
import { connectGmail } from '../../lib/gmailConnect';

const errorText = (err: unknown) => (err instanceof Error && err.message ? err.message : "That didn't work");
/** "Tue, Nov 10, 2:10 PM" in Central time, as the sender plans it. */
const when = (ms: number) => new Date(ms).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/Chicago' });

type Checked = { count: number; sample: number; skipped: string[]; left?: EmailLeftOut[] };

/**
 * "Email these": the owners on the page who can be emailed, a short first
 * email and two follow-ups for each written by the AI, read and edited
 * here, then approved: they go from the company's own Gmail on working days,
 * within its daily limit. Closing before approving throws the drafts away.
 */
export const EmailSheet: React.FC<{
  importedId?: string;
  senderName?: string;
  listId?: string;
  isLand?: boolean;
  /** A wholesale list: what its owners are asked to sell. */
  buying?: Buying;
  open: boolean;
  organizationId: string;
  companyName?: string;
  /** The owners on the page now; the ones that can't be emailed are counted and left out. */
  contactIds: string[];
  /** Where Connect Gmail comes back to. */
  returnTo: string;
  onClose: () => void;
  onScheduled: (line: string) => void;
}> = ({ open, importedId, senderName, listId, isLand = false, buying, organizationId, companyName, contactIds, returnTo, onClose, onScheduled }) => {
  const [checked, setChecked] = useState<Checked | null>(null);
  const [mailbox, setMailbox] = useState<MailboxInfo | null>(null);
  const [pickedFollowUps, setPickedFollowUps] = useState<boolean | null>(null);
  // Who writes: the company's own template, filled in for each owner, or the AI, one email at a time.
  const [mode, setMode] = useState<'template' | 'land' | 'buy' | 'ai'>('template');
  const [saved, setSaved] = useState<EmailTemplate | null>(null);
  const [companyTpl, setCompanyTpl] = useState<{ subject: string; body: string; first: string; second: string } | null>(null);
  const [campaignId, setCampaignId] = useState<string | null>(importedId ?? null);
  const [campaign, setCampaign] = useState<EmailCampaign | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirm, dialog] = useConfirm();
  // undefined while it's being asked; null when it couldn't be read (the Gmail route stands in).
  const [landTpl, setLandTpl] = useState<typeof companyTpl>(null);
  // An email kept to this batch: about the list's land, or asking to buy. The company's own template isn't touched.
  const batchMode = isLand ? 'land' : buying ? 'buy' : null;
  const [tpl, setTpl] = mode === 'land' || mode === 'buy' ? [landTpl, setLandTpl] as const : [companyTpl, setCompanyTpl] as const;
  const [tool, setTool] = useState<ToolStatus | null | undefined>(undefined);
  // The company's own Gmail unless the person picks the sending tool: then emails written here one by one, or one shared email written there.
  const [shared, setShared] = useState(false);
  const [smartlead, setSmartlead] = useState(false);
  const ids = useMemo(() => contactIds.slice(0, 1000), [contactIds]);
  const key = ids.join(',');

  useEffect(() => {
    if (!open) return;
    setSmartlead(false);
    setShared(false);
    if (importedId) {
      // Until it's known, and when it can't be read, these go out from Gmail as they always have.
      setTool(null);
      sendingToolAPI.status(organizationId).then(setTool, () => {});
      return emailAPI.watchMailbox(organizationId, setMailbox, (err) => setError(errorText(err)));
    }
    setMode(batchMode ?? 'template');
    setPickedFollowUps(null);
    setCompanyTpl(null);
    setLandTpl(null);
    setTool(undefined);
    let live = true;
    sendingToolAPI.status(organizationId).then(
      (t) => live && setTool(t),
      () => live && setTool(null),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, organizationId, listId, isLand, buying, importedId]);

  const byTool = Boolean(tool?.connected) && smartlead;
  const viaTool = tool === undefined ? undefined : byTool && shared;
  // Asking to buy goes once. So do emails whose answers the app can't see: a follow-up would go to someone who replied.
  const followUps = pickedFollowUps ?? (!buying && (byTool || mailbox?.replies === true));
  // Handed to Smartlead without an answer: that has to be settled there before anything else.
  useEffect(() => {
    if (!tool?.connected || !campaignId) return;
    let live = true;
    toolCampaignsAPI.check(organizationId, campaignId, false).then((c) => live && c.unconfirmed && setSmartlead(true), () => {});
    return () => { live = false; };
  }, [tool?.connected, organizationId, campaignId]);
  useEffect(() => {
    // The Gmail route's own checks wait until it's known the sending tool isn't the route.
    if (importedId || !open || viaTool !== false) return;
    setChecked(null);
    setCampaignId(null);
    setCampaign(null);
    setError(null);
    let live = true;
    emailAPI.check(organizationId, ids).then((result) => live && setChecked(result), (err) => live && setError(errorText(err)));
    emailAPI.template(organizationId).then(
      (t) => {
        if (!live) return;
        setSaved(t);
        const me = { name: senderName ?? '', company: '' };
        const m = isLand ? (t.land ?? landInquiry(me)) : buying ? (t.buy?.[buying] ?? buyInquiry(me, buying)) : null;
        setLandTpl(m ? { subject: m.subject, body: m.body, first: m.followUps[0], second: m.followUps[1] } : null);
        setCompanyTpl({ subject: t.subject, body: t.body, first: t.followUps[0] ?? '', second: t.followUps[1] ?? '' });
      },
      // Without it, the AI route still works.
      () => live && setMode('ai'),
    );
    const stop = emailAPI.watchMailbox(organizationId, setMailbox, (err) => setError(errorText(err)));
    return () => {
      live = false;
      stop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, organizationId, listId, isLand, buying, key, viaTool]);
  useEffect(() => (campaignId ? emailAPI.watchCampaign(organizationId, campaignId, setCampaign, (err) => setError(errorText(err))) : undefined), [organizationId, campaignId]);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const write = () =>
    act(async () => {
      const mine = mode === 'template' && tpl !== null;
      if (mine) {
        const changed = !saved?.saved || tpl.subject !== saved.subject || tpl.body !== saved.body || tpl.first !== (saved.followUps[0] ?? '') || tpl.second !== (saved.followUps[1] ?? '');
        if (changed) {
          await emailAPI.saveTemplate(organizationId, { subject: tpl.subject, body: tpl.body, followUps: [tpl.first, tpl.second] });
          setSaved({ ...(saved ?? { fillIns: [] }), subject: tpl.subject, body: tpl.body, followUps: [tpl.first, tpl.second], saved: true });
        }
      }
      const batch = mode === batchMode && tpl ? { subject: tpl.subject, body: tpl.body, followUps: [tpl.first, tpl.second] } : undefined;
      const r = listId
        ? await emailAPI.start(organizationId, ids, followUps, mine || Boolean(batch), batch, listId)
        : batch ? await emailAPI.start(organizationId, ids, followUps, true, batch) : await emailAPI.start(organizationId, ids, followUps, mine);
      if (r.campaignId) setCampaignId(r.campaignId);
      else setError('None of these owners can be emailed.');
    });
  const approve = () =>
    act(async () => {
      const r = await emailAPI.approve(organizationId, campaignId!);
      onScheduled(`${r.count} ${r.count === 1 ? 'email is' : 'emails are'} scheduled from ${campaign?.mailbox?.email ?? 'your Gmail'}: the first goes ${when(r.first)}${r.count > 1 ? `, the last ${when(r.last)}` : ''}.`);
      setCampaignId(null);
      onClose();
    });
  const close = async () => {
    if (importedId) return onClose();
    const drafts = campaign && (campaign.status === 'review' || campaign.status === 'drafting') ? campaign.owners.length : 0;
    if (drafts > 0) {
      const ok = await confirm({ title: 'Throw away these drafts?', message: `The ${drafts} ${drafts === 1 ? 'draft' : 'drafts'} won't be sent. You can write new ones any time.`, confirmLabel: 'Throw away', tone: 'danger' });
      if (!ok) return;
      await emailAPI.discard(organizationId, campaignId!).catch(() => {});
    }
    setCampaignId(null);
    onClose();
  };

  const connected = mailbox?.connected;
  const reviewing = Boolean(campaign);
  const firsts = campaign?.owners.filter((o) => o.emails[0]?.status === 'draft').length ?? 0;
  const warmup = connected?.warmup;
  const limit = warmup?.limit ?? campaign?.mailbox?.dailyCap ?? connected?.dailyCap ?? 5;
  const goodDays = 5 - (warmup?.cleanDays ?? 0);
  const unchecked = campaign?.owners.filter((o) => o.unchecked && o.emails[0]?.status === 'draft').length ?? 0;
  const blocker = !connected ? 'Connect Gmail to send' : mailbox?.paused ? 'Sending is paused' : !mailbox?.postal ? "Add your company's street address in Settings first" : campaign && campaign.writing > 0 ? `Writing ${campaign.writing} more…` : null;

  // One shared email: owners go to one of the tool's campaigns, which has the words.
  if (tool === undefined || viaTool) {
    return (
      <SlideOutDrawer isOpen={open} onClose={onClose} title="Email owners" width="lg">
        {tool?.connected && <div className="space-y-3 px-6 pt-6"><SendFrom smartlead onChange={setSmartlead} /><RouteChoice shared onChange={setShared} /></div>}
        {tool?.connected && (
          <SendToCampaign
            organizationId={organizationId}
            contactIds={ids}
            listId={listId}
            isLand={isLand}
            buying={buying}
            tool={tool}
            onDone={(line) => {
              onScheduled(line);
              onClose();
            }}
          />
        )}
      </SlideOutDrawer>
    );
  }

  return (
    <SlideOutDrawer isOpen={open} onClose={() => void close()} title={importedId ? 'Saved drafts' : 'Email owners'} width="lg">
      <div className="p-6 space-y-5 min-h-full flex flex-col" data-testid="email-sheet">
        {error && (
          <p className="text-sm text-red-300" role="alert">
            {error}
          </p>
        )}
        {tool?.connected && !importedId && !reviewing && <SendFrom smartlead={smartlead} onChange={setSmartlead} />}
        {byTool && !importedId && !reviewing && <RouteChoice shared={false} onChange={setShared} />}
        {connected && !byTool && (
          <p className="text-sm text-gray-300 break-words">
            {companyName || 'This company'} sends from <strong>{connected.email}</strong>
          </p>
        )}
        {!connected && mailbox && !byTool && (
          <div className="border border-[#333333] bg-[#1A1A1A] p-4 space-y-2" data-testid="email-connect">
            <p className="text-white">Choose the Gmail sender for {companyName || 'this company'}.</p>
            <p className="text-sm text-gray-400">It can differ from your Webb Leads login. Webb Leads can send email and it never reads your inbox.</p>
            {mailbox.lost && <p className="text-sm text-amber-300">{mailbox.lost.email} isn&apos;t connected any more: {mailbox.lost.why}</p>}
            <button
              type="button"
              disabled={busy || mailbox.setupMissing.length > 0}
              onClick={() => void act(() => connectGmail(organizationId, returnTo))}
              className="inline-flex items-center gap-2 px-4 min-h-[44px] text-sm font-medium text-white bg-[#336699] hover:bg-[#2A5580] disabled:opacity-40"
            >
              <Mail className="w-4 h-4" /> Connect Gmail
            </button>
            {mailbox.setupMissing.length > 0 && <p className="text-xs text-gray-500">Email isn&apos;t switched on for Webb Leads yet.</p>}
          </div>
        )}
        {!reviewing ? (
          checked === null ? (
            <p className="text-sm text-gray-500">{importedId ? 'Loading saved drafts…' : 'Counting who can be emailed…'}</p>
          ) : (
            <div className="space-y-4" data-testid="email-intro">
              <p className="text-lg font-semibold text-white">
                {checked.count === 0 ? 'Nobody here can be emailed yet' : `${checked.count} ${checked.count === 1 ? 'owner' : 'owners'} can be emailed`}
              </p>
              {checked.left && checked.left.length > 0 ? (
                <ul className="text-sm text-gray-400 space-y-1" data-testid="left-out">
                  {checked.left.map((g) => (
                    <LeftOutGroup key={g.why} group={g} />
                  ))}
                </ul>
              ) : (
                checked.skipped.length > 0 && (
                  <ul className="text-sm text-gray-400 list-disc pl-5">
                    {checked.skipped.map((s) => (
                      <li key={s}>{s}</li>
                    ))}
                  </ul>
                )
              )}
              {checked.sample > 0 && <p className="text-sm text-gray-500">{checked.sample} have sample addresses: their emails go through the steps but aren&apos;t really sent.</p>}
              {checked.count > 0 && (
                <>
                  <div className={`grid ${batchMode ? 'grid-cols-3' : 'grid-cols-2'} border border-[#333333]`} role="radiogroup" aria-label="Who writes the emails">
                    {(batchMode ? (['template', batchMode, 'ai'] as const) : (['template', 'ai'] as const)).map((m) => (
                      <button
                        key={m}
                        type="button"
                        role="radio"
                        aria-checked={mode === m}
                        disabled={(m === 'template' && !companyTpl) || (m === batchMode && !landTpl)}
                        onClick={() => setMode(m)}
                        className={`min-h-[44px] px-3 text-sm ${mode === m ? 'bg-[#336699] text-white font-medium' : 'bg-[#1A1A1A] text-gray-300 hover:bg-[#2A2A2A]'} disabled:opacity-40`}
                      >
                        {m === 'template' ? 'Your template' : m === 'land' ? 'Land inquiry' : m === 'buy' ? 'Ask to buy' : 'AI writes each one'}
                      </button>
                    ))}
                  </div>
                  {mode !== 'ai' && tpl && (
                    <div className="space-y-3" data-testid="email-template">
                      <TemplateField label="Subject" value={tpl.subject} onChange={(subject) => setTpl({ ...tpl, subject })} />
                      <TemplateField label="Email" rows={9} value={tpl.body} onChange={(body) => setTpl({ ...tpl, body })} />
                      {followUps && (
                        <>
                          <TemplateField label="Follow-up, 3 days later" rows={6} value={tpl.first} onChange={(first) => setTpl({ ...tpl, first })} />
                          <TemplateField label="Follow-up, 7 days later" rows={6} value={tpl.second} onChange={(second) => setTpl({ ...tpl, second })} />
                        </>
                      )}
                      <p className="text-xs text-gray-500" data-testid="fill-ins">
                        Fill-ins: {(saved?.fillIns ?? []).map((f) => `{{${f}}}`).join(', ')}. Each is replaced with the owner&apos;s own. The AI writes {'{{opening_line}}'}, one sentence about their property.
                      </p>
                    </div>
                  )}
                  <label className="flex items-start gap-3 text-sm text-gray-300">
                    <input type="checkbox" checked={followUps} onChange={(e) => setPickedFollowUps(e.target.checked)} className="mt-1 w-4 h-4" />
                    <span>
                      Two short follow-ups, 3 and 7 days later
                      <span className="block text-xs text-gray-500">{byTool || mailbox?.replies ? 'They stop as soon as the owner replies.' : 'Webb Leads can’t see replies in your Gmail. If someone answers, add it under Conversations or the follow-ups still go.'}</span>
                    </span>
                  </label>
                  <button type="button" disabled={busy || (mode !== 'ai' && !tpl)} onClick={() => void write()} className="w-full min-h-[48px] text-sm font-medium text-white bg-[#336699] hover:bg-[#2A5580] disabled:opacity-50" data-testid="write-drafts">
                    {busy ? 'Starting…' : `Write ${Math.min(checked.count, 100)} ${checked.count === 1 ? 'draft' : 'drafts'}`}
                  </button>
                  <p className="text-xs text-gray-500">
                    {mode === 'buy' ? "Edits apply only to this batch. You'll read every draft before anything is sent." : mode === 'land' ? 'Each draft uses a matching land parcel. Edits apply only to this batch. Review drafts before sending.' : mode === 'template' ? "Your template is saved and filled in for each owner. You'll read every draft before anything is sent." : 'The AI writes each email from what you know about the owner. Nothing is sent until you approve it. Drafts are free.'}
                  </p>
                </>
              )}
            </div>
          )
        ) : (
          <div className="space-y-3 flex-1" data-testid="email-drafts">
            <p className="text-sm text-gray-400">
              {campaign!.writing > 0 ? `Writing ${campaign!.writing} of ${campaign!.owners.length}…` : `${campaign!.owners.length} ${campaign!.owners.length === 1 ? 'email' : 'emails'} to read over. Edit anything, or take an owner out.`}
            </p>
            {importedId && <p className="text-sm text-amber-200">Close to keep these drafts. Confirm the mailing address and recipient list before approving. No automatic follow-ups.</p>}
            <ul className="space-y-3">
              {campaign!.owners.map((o) => (
                <OwnerDraft key={o.contactId} owner={o} footer={campaign!.footer} onEdit={(id, change) => emailAPI.edit(organizationId, id, change)} onRemove={() => void act(() => emailAPI.removeOwner(organizationId, campaignId!, o.contactId))} />
              ))}
            </ul>
          </div>
        )}
        {reviewing && tool?.connected && firsts > 0 && <SendFrom smartlead={smartlead} onChange={setSmartlead} />}
        {reviewing && byTool && (
          <HandOver
            organizationId={organizationId}
            batchId={campaign!.id}
            drafts={firsts}
            writing={campaign!.writing}
            onDone={(line, more) => {
              onScheduled(line);
              // Drafts that couldn't go stay open to fix.
              if (more) return;
              setCampaignId(null);
              onClose();
            }}
          />
        )}
        {reviewing && !byTool && (
          <div className="sticky bottom-0 -mx-6 -mb-6 px-6 py-4 bg-[#121212] border-t border-[#333333] space-y-2" data-testid="email-approve">
            <p className="text-xs text-gray-400" data-testid="email-schedule">
              {connected && campaign!.schedule
                ? `${limit} a day now from ${connected.email}${limit < connected.dailyCap ? `, ${Math.min(limit + 5, connected.dailyCap)} after ${goodDays} more good sending ${goodDays === 1 ? 'day' : 'days'}` : ''}. Weekdays 8 to 5 Central. First ${when(campaign!.schedule.first)}, last ${when(campaign!.schedule.last)}${campaign!.followUps.length ? ', then the follow-ups' : ''}.`
                : blocker}
            </p>
            {unchecked > 0 && <p className="text-sm text-amber-300">{unchecked} {unchecked === 1 ? 'address isn’t' : 'addresses aren’t'} confirmed as working. Gmail can’t tell Webb Leads if one bounces.</p>}
            {mailbox?.paused && <button type="button" disabled={busy} onClick={() => void act(() => emailAPI.setPaused(organizationId, false))} className="min-h-[44px] w-full border border-[#444444] px-4 text-sm text-white hover:bg-[#222222] disabled:opacity-50">Resume sending</button>}
            <button type="button" disabled={busy || Boolean(blocker) || firsts === 0} onClick={() => void approve()} className="w-full min-h-[48px] text-sm font-medium text-white bg-[#336699] hover:bg-[#2A5580] disabled:opacity-40" data-testid="approve-emails">
              {blocker ?? `Approve and send ${firsts}`}
            </button>
          </div>
        )}
      </div>
      {dialog}
    </SlideOutDrawer>
  );
};

/** One part of the template: the subject (one line) or an email. */
const TemplateField: React.FC<{ label: string; value: string; rows?: number; onChange: (v: string) => void }> = ({ label, value, rows, onChange }) => {
  const look = 'w-full bg-black border border-[#333333] px-3 text-base md:text-sm text-white focus:outline-none focus:border-[#336699]';
  return (
    <label className="block">
      <span className="block text-[11px] uppercase tracking-wide text-gray-500 mb-1">{label}</span>
      {rows ? <textarea value={value} rows={rows} onChange={(e) => onChange(e.target.value)} aria-label={label} className={`${look} py-2 leading-relaxed`} /> : <input value={value} onChange={(e) => onChange(e.target.value)} aria-label={label} className={`${look} h-11 font-medium`} />}
    </label>
  );
};

const NEW = 'new';

/**
 * "Email these" with the sending tool connected: pick one of its campaigns
 * (or start one, with starter emails to edit there), see who can go and why
 * the rest can't, and send them with their fill-ins. The tool does the
 * sending once the campaign is started there.
 */
const SendToCampaign: React.FC<{ organizationId: string; listId?: string; isLand: boolean; buying?: Buying; contactIds: string[]; tool: ToolStatus; onDone: (line: string) => void }> = ({ organizationId, listId, isLand, buying, contactIds, tool, onDone }) => {
  const [checked, setChecked] = useState<ToolCheck | null>(null);
  const [campaigns, setCampaigns] = useState<ToolCampaign[] | null>(null);
  const [picked, setPicked] = useState('');
  const [name, setName] = useState('');
  const [from, setFrom] = useState<ToolFrom>({ mailboxIds: [], warm: false });
  const [made, setMade] = useState<{ name: string; mailboxes: number; todo: string[] } | null>(null);
  const [includeUnsure, setIncludeUnsure] = useState(false);
  // These lists choose their campaign: the newest one may be a service pitch.
  const own = isLand || Boolean(buying);
  // Their starters name the property directly and don't use an AI opening line.
  const [openingLines, setOpeningLines] = useState(!own);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = contactIds.join(',');

  useEffect(() => {
    let live = true;
    sendingToolAPI.campaigns(organizationId).then(
      (list) => {
        if (!live) return;
        setCampaigns(list);
        setPicked(own ? (list.length ? '' : NEW) : (list[0] ? String(list[0].id) : NEW));
      },
      (err) => live && setError(errorText(err)),
    );
    return () => {
      live = false;
    };
  }, [organizationId, own, listId]);
  useEffect(() => {
    let live = true;
    setChecked(null);
    sendingToolAPI.check(organizationId, contactIds, includeUnsure).then(
      (c) => live && setChecked(c),
      (err) => live && setError(errorText(err)),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [organizationId, key, includeUnsure]);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const create = () =>
    act(async () => {
      const c = buying ? await sendingToolAPI.newCampaign(organizationId, name, from, false, buying) : isLand ? await sendingToolAPI.newCampaign(organizationId, name, from, true) : await sendingToolAPI.newCampaign(organizationId, name, from);
      setCampaigns((list) => [{ id: c.id, name: c.name, status: 'DRAFTED' }, ...(list ?? [])]);
      setPicked(String(c.id));
      setMade({ name: c.name, mailboxes: c.mailboxes, todo: c.todo ?? [] });
      setName('');
    });
  const campaign = campaigns?.find((c) => String(c.id) === picked);
  const send = () =>
    act(async () => {
      const r = await sendingToolAPI.push(organizationId, contactIds, { id: campaign!.id, name: campaign!.name }, { includeUnsure, openingLines, ...(listId ? { listId } : {}) });
      if (r.sent === 0) {
        setError('None of these owners could be sent.');
        return;
      }
      const leftOut = r.added.already + r.added.invalid + r.added.blocked + r.added.unsubscribed + r.added.bounced;
      onDone(
        [
          `${r.sent} ${r.sent === 1 ? 'owner' : 'owners'} sent to "${campaign!.name}" in ${tool.tool}. Emails go once the campaign is started there.`,
          leftOut > 0 ? `${tool.tool} left out ${leftOut} it already had or had blocked.` : '',
          r.added.limit ? `Your ${tool.tool} plan's limit on owners was reached.` : '',
          r.more > 0 ? `${r.more} more are waiting: send again for the next batch.` : '',
        ]
          .filter(Boolean)
          .join(' '),
      );
    });

  const field = 'w-full h-11 bg-black border border-[#333333] px-3 text-base md:text-sm text-white focus:outline-none focus:border-[#336699]';
  return (
    <div className="p-6 space-y-5" data-testid="send-to-campaign">
      {error && (
        <p className="text-sm text-red-300" role="alert">
          {error}
        </p>
      )}
      {checked === null ? (
        <p className="text-sm text-gray-500">Counting who can be emailed…</p>
      ) : (
        <div className="space-y-2" data-testid="email-intro">
          <p className="text-lg font-semibold text-white">{checked.count === 0 ? 'Nobody here can be sent yet' : `${checked.count} ${checked.count === 1 ? 'owner' : 'owners'} can be sent`}</p>
          {checked.left && checked.left.length > 0 && (
            <ul className="text-sm text-gray-400 space-y-1" data-testid="left-out">
              {checked.left.map((g) => (
                <LeftOutGroup key={g.why} group={g} />
              ))}
            </ul>
          )}
        </div>
      )}
      <div className="space-y-2">
        <label className="block text-sm text-gray-300" htmlFor="tool-campaign">
          {tool.tool} campaign
        </label>
        {campaigns === null ? (
          <p className="text-sm text-gray-500">Loading campaigns…</p>
        ) : (
          <select id="tool-campaign" value={picked} onChange={(e) => setPicked(e.target.value)} className={field} data-testid="tool-campaign">
            {own && <option value="" disabled>{buying ? 'Choose a campaign for sellers' : 'Choose a land campaign'}</option>}
            {campaigns.map((c) => (
              <option key={c.id} value={String(c.id)}>
                {c.name}
                {c.status === 'DRAFTED' ? ' (draft)' : c.status === 'PAUSED' ? ' (paused)' : ''}
              </option>
            ))}
            <option value={NEW}>New campaign…</option>
          </select>
        )}
        {picked === NEW && campaigns !== null && (
          <div className="flex gap-2" data-testid="new-campaign">
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder={buying ? "Name, like Midland tax sellers" : isLand ? "Name, like Midland vacant lots" : "Name, like Midland shopping centers"} aria-label="Campaign name" className={field} />
            <button type="button" disabled={busy || !name.trim() || !from.mailboxIds.length} onClick={() => void create()} className="px-4 min-h-[44px] text-sm font-medium text-white bg-[#336699] hover:bg-[#2A5580] disabled:opacity-40 whitespace-nowrap">
              {busy ? 'Creating…' : 'Create'}
            </button>
          </div>
        )}
        {picked === NEW && campaigns !== null && <MailboxPicker organizationId={organizationId} value={from} onChange={setFrom} />}
        {picked === NEW && <p className="text-xs text-gray-500">{buying ? `It starts as a draft with one email asking to buy. Edit it in ${tool.tool}, then start it there.` : `It starts as a draft with three starter emails. Edit them in ${tool.tool}, then start it there.`}</p>}
        {made && campaign?.name === made.name && (
          <p className="text-sm text-emerald-300" role="status">
            Created with {buying ? 'one email asking to buy' : 'three starter emails'}{made.mailboxes > 0 ? ` and ${made.mailboxes} ${made.mailboxes === 1 ? 'mailbox' : 'mailboxes'}` : '. Connect a mailbox to it in ' + tool.tool}.
          </p>
        )}
        {made && campaign?.name === made.name && made.todo.length > 0 && (
          <ul className="text-sm text-amber-300 list-disc pl-5" data-testid="campaign-todo">
            {made.todo.map((t) => (
              <li key={t}>
                {t} in {tool.tool}.
              </li>
            ))}
          </ul>
        )}
      </div>
      <label className="flex items-start gap-3 text-sm text-gray-300">
        <input type="checkbox" checked={openingLines} onChange={(e) => setOpeningLines(e.target.checked)} className="mt-1 w-4 h-4" />
        <span>
          Write an opening sentence for each owner
          <span className="block text-xs text-gray-500">The AI writes one sentence about their property. Without it, a plain one is used.</span>
        </span>
      </label>
      {checked && checked.unsure > 0 && (
        <label className="flex items-start gap-3 text-sm text-gray-300">
          <input type="checkbox" checked={includeUnsure} onChange={(e) => setIncludeUnsure(e.target.checked)} className="mt-1 w-4 h-4" />
          <span>
            Also send the {checked.unsure} the checker couldn&apos;t confirm
            <span className="block text-xs text-gray-500">More of these bounce, which hurts your mailboxes.</span>
          </span>
        </label>
      )}
      <p className="text-xs text-gray-500" data-testid="fill-ins">
        Fill-ins your emails can use: {tool.fillIns.map((f) => `{{${f}}}`).join(', ')}
      </p>
      <button type="button" disabled={busy || !campaign || !checked || checked.count === 0} onClick={() => void send()} className="w-full min-h-[48px] text-sm font-medium text-white bg-[#336699] hover:bg-[#2A5580] disabled:opacity-40" data-testid="send-to-tool">
        {busy && campaign ? 'Sending…' : checked && checked.count > 0 ? `Send ${Math.min(checked.count, 500)} to campaign` : 'Send to campaign'}
      </button>
    </div>
  );
};

/** One owner's first email (subject and body editable) and its follow-ups, folded until opened. */
const OwnerDraft: React.FC<{
  owner: EmailCampaign['owners'][number];
  footer: string;
  onEdit: (emailId: string, change: { subject?: string; body?: string }) => Promise<unknown>;
  onRemove: () => void;
}> = ({ owner, footer, onEdit, onRemove }) => {
  const [first, ...rest] = owner.emails;
  const [more, setMore] = useState(false);
  if (!first) return null;
  return (
    <li className="border border-[#333333] bg-[#1A1A1A]" data-testid="email-draft">
      <div className="flex items-start gap-2 px-4 pt-3">
        <div className="flex-1 min-w-0">
          <p className="text-sm text-white truncate">
            {owner.name}
            {owner.company && owner.company !== owner.name ? <span className="text-gray-500"> · {owner.company}</span> : null}
          </p>
          <p className="text-xs text-gray-500 truncate">
            {owner.to}
            {owner.property ? ` · ${owner.property}` : ''}
            {owner.sample ? ' · sample address, not really sent' : ''}
          </p>
          {owner.researchNote && <p className="mt-2 break-words text-xs text-gray-300">{owner.researchNote}</p>}
        </div>
        {first.status === 'draft' && (
          <button type="button" onClick={onRemove} aria-label={`Take ${owner.name} out`} className="w-9 h-9 -mr-2 inline-flex items-center justify-center text-gray-500 hover:text-white">
            <X className="w-4 h-4" />
          </button>
        )}
      </div>
      {first.writing ? (
        <div className="px-4 py-3 space-y-2 animate-pulse" aria-busy="true">
          <div className="h-3.5 w-1/2 bg-[#2A2A2A]" />
          <div className="h-2.5 w-full bg-[#222222]" />
          <div className="h-2.5 w-5/6 bg-[#222222]" />
        </div>
      ) : (
        <div className="px-4 py-3 space-y-2">
          <Field email={first} part="subject" onEdit={onEdit} />
          <Field email={first} part="body" onEdit={onEdit} />
          <p className="text-[11px] text-gray-600">{footer} · Unsubscribe</p>
          {rest.length > 0 && (
            <button type="button" onClick={() => setMore((m) => !m)} aria-expanded={more} className="inline-flex items-center gap-1 text-xs text-[#7fb0e0] hover:text-white">
              {rest.length} follow-{rest.length === 1 ? 'up' : 'ups'} <ChevronDown className={`w-3.5 h-3.5 transition-transform ${more ? 'rotate-180' : ''}`} />
            </button>
          )}
          {more && rest.map((f) => <Field key={f.id} email={f} part="body" onEdit={onEdit} label={`Follow-up ${f.step}`} />)}
        </div>
      )}
    </li>
  );
};

/** A subject line or a body, saved when it loses focus. */
const Field: React.FC<{ email: CampaignEmail; part: 'subject' | 'body'; label?: string; onEdit: (emailId: string, change: { subject?: string; body?: string }) => Promise<unknown> }> = ({ email, part, label, onEdit }) => {
  const [value, setValue] = useState(email[part]);
  const [saved, setSaved] = useState(email[part]);
  useEffect(() => {
    setValue(email[part]);
    setSaved(email[part]);
  }, [email, part]);
  const editable = email.status === 'draft' || email.status === 'waiting';
  const save = () => {
    if (value.trim() && value !== saved) {
      setSaved(value);
      void onEdit(email.id, { [part]: value }).catch(() => setValue(saved));
    }
  };
  const look = 'w-full bg-black border border-[#333333] px-3 text-white focus:outline-none focus:border-[#336699] disabled:text-gray-400';
  return (
    <label className="block">
      {label && <span className="block text-[11px] uppercase tracking-wide text-gray-500 mb-1">{label}</span>}
      {part === 'subject' ? (
        <input value={value} disabled={!editable} onChange={(e) => setValue(e.target.value)} onBlur={save} aria-label="Subject" className={`${look} h-10 text-base md:text-sm font-medium`} />
      ) : (
        <textarea value={value} disabled={!editable} onChange={(e) => setValue(e.target.value)} onBlur={save} aria-label={label ?? 'Email'} rows={Math.min(18, Math.max(4, value.split('\n').reduce((n, line) => n + Math.max(1, Math.ceil(line.length / 58)), 0) + 1))} className={`${look} py-2 text-base md:text-sm leading-relaxed`} />
      )}
    </label>
  );
};

/** One reason owners were left out ("2 asked not to be emailed"), and a tap shows who. */
const LeftOutGroup: React.FC<{ group: EmailLeftOut }> = ({ group }) => {
  const [open, setOpen] = useState(false);
  const shown = group.owners.length;
  return (
    <li data-testid="left-out-group">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span>{group.why}</span>
        {shown > 0 && (
          <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="inline-flex items-center gap-1 text-[#7fb0e0] hover:text-white">
            {open ? 'Hide' : 'Show who'}
            <ChevronDown className={`w-3.5 h-3.5 transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden />
          </button>
        )}
      </div>
      {open && (
        <ul className="mt-1.5 mb-2 border-l border-[#333333] pl-3 space-y-1" data-testid="left-out-owners">
          {group.owners.map((o) => (
            <li key={o.id} className="min-w-0">
              <span className="text-gray-200">{o.name}</span>
              {o.note && <span className="block text-xs text-gray-500 break-all">{o.note}</span>}
            </li>
          ))}
          {group.count > shown && <li className="text-xs text-gray-500">and {(group.count - shown).toLocaleString('en-US')} more</li>}
        </ul>
      )}
    </li>
  );
};
