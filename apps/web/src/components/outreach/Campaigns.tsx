import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronRight,
  AlertCircle,
  Eye,
  FileText,
  LockKeyhole,
  Mail,
  MessageSquare,
  MessagesSquare,
  Pencil,
  Phone,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { SmartleadPanel } from './SmartleadPanel';
import { senderIssue, type SmartleadContext } from './smartleadPlan';
import type { Overview, Thread } from './Inbox';
import {
  address,
  hold,
  invalid,
  invalidPersonal,
  latestInbound,
  newPlan,
  personalize,
  stepFor,
  type Book,
  type Channel,
  type Personal,
  type Plan,
  type PlanInput,
  type Step,
} from './campaignPlan';

const actions = { call: 'Call', email: 'Email', text: 'Text' };
const icons = { call: Phone, email: Mail, text: MessageSquare };
const intro = (s: string) =>
  s
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0])
    .join('')
    .toUpperCase();
const menu = Object.keys(actions) as Channel[];
type Props = {
  book: Book;
  books: Book[];
  business: string;
  sender: string;
  rows: Thread[];
  overview: Overview;
  plans: Plan[];
  onSave: (plan: PlanInput) => Promise<Plan>;
  onList: (id: string) => void;
  onOpen: (row?: Thread) => void;
  onBack?: () => void;
  more?: ReactNode;
  sample?: boolean;
  smartlead?: SmartleadContext;
  showMailboxes?: boolean;
};
function strip(plan: PlanInput): PlanInput {
  const { id, name, revision, contactIds, steps, delivery, personal } = plan;
  return {
    ...(id ? { id } : {}),
    name,
    revision,
    contactIds,
    steps,
    ...(delivery ? { delivery } : {}),
    ...(personal?.length ? { personal } : {}),
  };
}

export function Campaigns({
  book,
  books,
  business,
  sender,
  rows,
  overview,
  plans,
  onSave,
  onList,
  onOpen,
  onBack,
  more,
  sample,
  smartlead,
  showMailboxes,
}: Props) {
  const [plan, setPlan] = useState<PlanInput>(() => (plans[0] ? strip(plans[0]) : newPlan(rows, plans)));
  const [showSenders, setShowSenders] = useState(!!sample && !!showMailboxes);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [index, setIndex] = useState(0);
  const [term, setTerm] = useState('');
  const [focus, setFocus] = useState('');
  const [mode, setMode] = useState<'edit' | 'preview' | 'draft' | 'personal'>('preview');
  const [drawer, setDrawer] = useState(false);
  const [add, setAdd] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const rename = useRef<HTMLInputElement>(null);
  const eligible = rows.filter((r) => !hold(r));
  const chosen = rows.filter((r) => plan.contactIds.includes(r.id));
  const held = chosen.filter(hold);
  const missing = plan.contactIds.length - chosen.length;
  const current = rows.find((r) => r.id === focus) || chosen[0] || rows[0];
  const filtered = rows.filter((r) => [r.name, r.person, r.email].some((s) => s?.toLowerCase().includes(term.trim().toLowerCase())));
  const step = plan.steps[index];
  const draft = current && [...current.events].reverse().find((e) => e.draft && e.channel === 'email');
  const locked = current && hold(current);
  const incoming = current && latestInbound(current);
  const currentPlan = plans.find((p) => p.id === plan.id);
  const stale = currentPlan && currentPlan.revision > plan.revision;
  const mailboxIssue = smartlead && senderIssue(plan.delivery, smartlead.snapshot);
  const problem = invalid(plan, plans, chosen) || mailboxIssue;
  const Icon = icons[step.channel];
  const text = (msg: string) => (current ? personalize(msg, current, business, sender) : msg);

  const personal = plan.personal || [];
  const forStep = personal.filter((p) => p.step === index);
  const copy = forStep.find((p) => p.contactId === current?.id);
  const recipient = address(current);
  const changed = copy && (!recipient || copy.to.trim().toLowerCase() !== recipient);
  const selectedEmail = step.channel === 'email' && !locked && current && plan.contactIds.includes(current.id);
  const canEdit = selectedEmail && recipient && !changed && (copy || personal.length < 100);
  const editing = mode === 'personal' && copy && canEdit && current.id === focus;

  useEffect(() => {
    if (renaming) rename.current?.focus();
  }, [renaming]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  function leave() {
    return !busy && (!dirty || window.confirm('Discard your unsaved changes?'));
  }
  function load(p?: Plan) {
    if (!leave()) return;
    setPlan(p ? strip(p) : newPlan(rows, plans));
    setIndex(0);
    setMode(p ? 'preview' : 'edit');
    setFocus('');
    setDirty(false);
    setError('');
    setNotice('');
    setAdd(false);
    setTerm('');
    setRenaming(!p);
  }
  function edit(changes: Partial<PlanInput>) {
    const next = { ...plan, ...changes };
    if (changes.contactIds && personal.length) {
      next.personal = personal.filter((p) => next.contactIds.includes(p.contactId));
      if (
        next.personal.length < personal.length &&
        !window.confirm('Remove the personalized emails for the contacts leaving this draft?')
      )
        return;
    }
    setPlan(next);
    setDirty(true);
    setNotice('');
    setError('');
  }
  function update(changes: Partial<Step>) {
    const steps = plan.steps.map((s, i) => (i === index ? { ...s, ...changes } : s));
    if (step.channel === 'email' && steps[index].channel !== 'email') replaceEmail(steps, false);
    else edit({ steps });
  }
  function replaceEmail(steps: Step[], removed: boolean) {
    const clearDelivery = plan.delivery && !steps.some((s) => s.channel === 'email');
    const losses = [forStep.length && 'personalized emails for this step', clearDelivery && 'mailbox selection and ramp'].filter(
      Boolean,
    );
    if (losses.length && !window.confirm('Remove the ' + losses.join(' and ') + ' from this draft?')) return;
    // Never let an edit follow the next step into a vacated slot.
    edit({
      steps,
      personal: personal.filter((p) => p.step !== index).map((p) => (removed && p.step > index ? { ...p, step: p.step - 1 } : p)),
      ...(clearDelivery ? { delivery: undefined } : {}),
    });
    if (removed) setIndex(Math.max(0, index - 1));
  }
  function writeCopy(wording: Pick<Personal, 'subject' | 'body'>) {
    if (!canEdit || busy) return;
    const item = { ...wording, contactId: current.id, step: index, to: recipient };
    edit({ personal: copy ? personal.map((p) => (p === copy ? item : p)) : [...personal, item] });
  }
  function openCopy(useDraft = false) {
    if (!canEdit || busy) return;
    if (useDraft && draft) {
      if (copy && !window.confirm('Replace this personalized email with a copy of the saved email?')) return;
      writeCopy({ subject: draft.subject || text(step.subject), body: draft.body });
    } else if (!copy) {
      writeCopy({ subject: text(step.subject), body: text(step.body) });
    }
    setFocus(current.id);
    setMode('personal');
  }
  function revertCopy() {
    if (busy || !window.confirm('Discard this personalized email and use the shared template?')) return;
    edit({ personal: personal.filter((p) => p !== copy) });
    setMode('preview');
  }
  function append(channel: Channel) {
    const day = Math.min(30, plan.steps[plan.steps.length - 1].day + 2);
    edit({ steps: [...plan.steps, stepFor(channel, day)] });
    setIndex(plan.steps.length);
    setMode('edit');
    setAdd(false);
  }
  function toggle(row: Thread) {
    edit({
      contactIds: plan.contactIds.includes(row.id) ? plan.contactIds.filter((id) => id !== row.id) : plan.contactIds.concat(row.id),
    });
  }
  function choose(row: Thread) {
    setFocus(row.id);
    if (mode === 'draft' || mode === 'personal') setMode('preview');
    setDrawer(false);
  }
  async function save() {
    if (busy || stale) return;
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setNotice('');
    setError('');
    try {
      const result = await onSave(strip(plan));
      setPlan(strip(result));
      setDirty(false);
      setRenaming(false);
      setNotice(sample ? 'Saved in this demo. Nothing scheduled.' : 'Draft saved. Nothing scheduled.');
    } catch {
      setError('Could not save. Check for changes to the list, contact restrictions or a newer draft. Your edits are still here.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={'wc-campaign' + (drawer ? ' wc-audience-open' : '')}>
      <nav>
        {onBack && (
          <button onClick={() => leave() && onBack()}>
            <ArrowLeft />
            Outreach
          </button>
        )}
        <span className="wc-company">{business}</span>
        <button className="wc-comms" onClick={() => leave() && onOpen()}>
          <MessagesSquare /> Communications
        </button>
        <span className="wc-lock">
          <LockKeyhole /> Sending off
        </span>
      </nav>
      <header>
        <h1>Campaigns</h1>
        <label className="wc-book">
          <Users />
          <select
            aria-label="Outreach list"
            disabled={busy}
            value={book.id}
            onChange={(e) => {
              if (leave()) onList(e.target.value);
            }}
          >
            {books.map((b) => (
              <option key={b.id} value={b.id}>
                {b.title}
              </option>
            ))}
          </select>
        </label>
        {smartlead && (
          <button
            className="wc-btn sl-launch"
            aria-haspopup="dialog"
            aria-label="Smartlead"
            disabled={busy}
            onClick={() => setShowSenders(true)}
          >
            <Mail /> Smartlead
            {mailboxIssue ? <AlertCircle /> : plan.delivery && <span className="sl-count">{plan.delivery.mailboxIds.length}</span>}
          </button>
        )}
        <button aria-label="New campaign" className="wc-btn wc-new" disabled={busy} onClick={() => load()}>
          <Plus />
          <span>
            New<span className="sl-long"> campaign</span>
          </span>
        </button>
      </header>
      {smartlead && showSenders && (
        <SmartleadPanel
          business={business}
          plan={plan}
          context={smartlead}
          sample={sample}
          onApply={(delivery) => {
            edit({ delivery });
            setShowSenders(false);
            setNotice(
              delivery ? 'Ramp applied. Save the draft to keep it.' : 'Mailbox plan removed. Save the draft to keep this change.',
            );
          }}
          onClose={() => setShowSenders(false)}
        />
      )}
      <div className="wc-main">
        <aside>
          <div className="wc-sideset">
            <div className="wc-between">
              <h2>Audience</h2>
              <span className="wc-number">{chosen.length} selected</span>
              <button className="wc-close" onClick={() => setDrawer(false)} aria-label="Close audience">
                <X />
              </button>
            </div>
            <label className="wc-search">
              <Search />
              <input
                placeholder="Search contacts"
                aria-label="Search contacts"
                value={term}
                onChange={(e) => setTerm(e.target.value)}
              />
            </label>
            <div className="wc-between">
              <span>{rows.length} loaded</span>
              <button disabled={busy || !eligible.length} onClick={() => edit({ contactIds: eligible.slice(0, 100).map((r) => r.id) })}>
                {eligible.length > 100 ? 'First 100' : 'Select eligible'}
              </button>
              <button disabled={busy || !plan.contactIds.length} onClick={() => edit({ contactIds: [] })}>
                Clear
              </button>
            </div>
          </div>
          <div className="wc-people">
            {filtered.map((r, i) => {
              const reason = hold(r),
                checked = plan.contactIds.includes(r.id);
              return (
                <div key={r.id} className={'wc-row' + (current?.id === r.id ? ' wc-focused' : '')}>
                  <label>
                    <input
                      aria-label={'Include ' + r.name}
                      type="checkbox"
                      disabled={busy || (!checked && (!!reason || plan.contactIds.length >= 100))}
                      checked={checked}
                      onChange={() => toggle(r)}
                    />
                  </label>
                  <button aria-current={current?.id === r.id} onClick={() => choose(r)}>
                    <span className={'wc-avatar wc-tone' + (i % 4)}>{intro(r.name)}</span>
                    <span className="wc-caption">
                      <b>{r.name}</b>
                      <small className={reason ? 'wc-warn' : ''}>{reason || r.person || r.email || 'Check contact details'}</small>
                    </span>
                    {current?.id === r.id && <ChevronRight />}
                  </button>
                </div>
              );
            })}
            {!filtered.length && <p className="wc-empty">{rows.length ? 'No matching contacts.' : 'This list is empty.'}</p>}
            {more}
          </div>
          <div className="wc-sidefoot">
            <LockKeyhole /> {overview.setup?.gmail === 'connected' ? 'Gmail replies connected' : 'Gmail replies off'} ·{' '}
            {overview.setup?.phone === 'connected' ? '432 line connected' : '432 line off'}
          </div>
        </aside>
        <section className="wc-work">
          <div className="wc-worktop">
            <div className="wc-between">
              <span className="wc-status">
                <span />
                {dirty ? 'Unsaved changes' : plan.id ? 'Saved draft' : 'New draft'}
              </span>
              <button className="wc-show" onClick={() => setDrawer(true)}>
                <Users />
                Audience ({chosen.length})
              </button>
              {!!plans.length && (
                <select
                  className="wc-plans"
                  aria-label="Open saved campaign"
                  value={currentPlan?.id || ''}
                  disabled={busy}
                  onChange={(e) => load(plans.find((p) => p.id === e.target.value))}
                >
                  <option value="" disabled>
                    Saved campaigns ({plans.length})
                  </option>
                  {plans.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              )}
            </div>
            {renaming ? (
              <div className="wc-name">
                <input
                  ref={rename}
                  aria-label="Campaign name"
                  maxLength={80}
                  disabled={busy}
                  value={plan.name}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') setRenaming(false);
                  }}
                  onChange={(e) => edit({ name: e.target.value })}
                />
                <button aria-label="Finish naming" onClick={() => setRenaming(false)}>
                  <Check />
                </button>
              </div>
            ) : (
              <button className="wc-title" disabled={busy} onClick={() => setRenaming(true)} aria-label="Rename campaign">
                {plan.name || 'Name this campaign'} <Pencil />
              </button>
            )}
            <div className="wc-track">
              {plan.steps.map((item, i) => {
                const Mark = icons[item.channel];
                return (
                  <button
                    key={i}
                    aria-pressed={index === i}
                    onClick={() => {
                      setIndex(i);
                      setAdd(false);
                      setMode('preview');
                    }}
                  >
                    <Mark />
                    <span>
                      <small>Day {item.day || '–'}</small>
                      {actions[item.channel]}
                    </span>
                  </button>
                );
              })}
              {plan.steps.length < 6 && (
                <button className="wc-add" aria-expanded={add} disabled={busy} onClick={() => setAdd(!add)}>
                  <Plus />
                  Add step
                </button>
              )}
            </div>
            {add && (
              <div className="wc-more">
                {menu.map((c) => {
                  const Mark = icons[c];
                  return (
                    <button key={c} disabled={busy} onClick={() => append(c)}>
                      <Mark />
                      Add {actions[c].toLowerCase()}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          <div className="wc-scroll">
            {mailboxIssue && smartlead?.snapshot !== undefined && (
              <div className="wc-alert">
                <AlertCircle />
                {mailboxIssue}
                <button onClick={() => setShowSenders(true)} disabled={busy}>
                  Review mailboxes
                </button>
              </div>
            )}
            {held.length > 0 && (
              <div className="wc-alert">
                <AlertCircle />
                {held.length} on hold.{' '}
                <button
                  disabled={busy}
                  onClick={() => edit({ contactIds: plan.contactIds.filter((id) => !held.some((r) => r.id === id)) })}
                >
                  Remove from draft
                </button>
              </div>
            )}
            {missing > 0 && (
              <div className="wc-alert">
                <AlertCircle />
                {more ? (
                  <span>{missing} selected contacts still to load. Check Audience for more.</span>
                ) : (
                  <>
                    {missing} no longer on this list.{' '}
                    <button
                      disabled={busy}
                      onClick={() => edit({ contactIds: plan.contactIds.filter((id) => rows.some((r) => r.id === id)) })}
                    >
                      Remove missing contacts
                    </button>
                  </>
                )}
              </div>
            )}
            <div className="wc-tabs">
              <button aria-pressed={mode === 'preview'} onClick={() => setMode('preview')}>
                <Eye />
                Preview
              </button>
              <button aria-pressed={mode === 'edit'} onClick={() => setMode('edit')}>
                <Pencil />
                Edit step
              </button>
              {draft && (
                <button aria-pressed={mode === 'draft'} onClick={() => setMode('draft')}>
                  <FileText />
                  Saved email
                </button>
              )}
            </div>
            {mode === 'edit' ? (
              <fieldset disabled={busy} className="wc-edit">
                <div className="wc-fields">
                  <label>
                    Channel
                    <select value={step.channel} onChange={(e) => update({ channel: e.target.value as Channel })}>
                      {menu.map((c) => (
                        <option value={c} key={c}>
                          {actions[c]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Day
                    <input
                      aria-label="Day"
                      type="number"
                      min={1}
                      max={30}
                      disabled={!index}
                      value={step.day || ''}
                      onChange={(e) => update({ day: Number(e.target.value) })}
                    />
                  </label>
                  {plan.steps.length > 1 && (
                    <button
                      className="wc-remove"
                      onClick={() => {
                        const steps = plan.steps.filter((_, i) => i !== index);
                        steps[0] = { ...steps[0], day: 1 };
                        replaceEmail(steps, true);
                      }}
                    >
                      <Trash2 />
                      Remove
                    </button>
                  )}
                </div>
                {step.channel === 'email' && (
                  <label>
                    Subject
                    <input maxLength={150} value={step.subject} onChange={(e) => update({ subject: e.target.value })} />
                  </label>
                )}
                <label>
                  {step.channel === 'call' ? 'Call script' : 'Message'}
                  <textarea rows={6} maxLength={2000} value={step.body} onChange={(e) => update({ body: e.target.value })} />
                </label>
                {!!forStep.length && (
                  <small>This changes the shared template. {forStep.length} personalized emails keep their own wording.</small>
                )}
                <small>Personalize with {['{{contact}}', '{{company}}', '{{sender}}', '{{business}}'].join(', ')}.</small>
              </fieldset>
            ) : current ? (
              <div className="wc-paper">
                <div className="wc-to">
                  <span className="wc-avatar">{intro(current.name)}</span>
                  <span className="wc-caption">
                    <b>{current.name}</b>
                    <small>
                      {[
                        current.person,
                        mode === 'draft' || step.channel === 'email'
                          ? current.email || 'No email saved'
                          : current.phone || 'No phone saved',
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </small>
                  </span>
                  <span className="wc-kind">
                    {mode === 'draft' ? <FileText /> : <Icon />}
                    {mode === 'draft' ? 'Unsent email' : step.channel === 'call' ? 'Call script' : actions[step.channel]}
                  </span>
                </div>
                {(!plan.contactIds.includes(current.id) || locked) && (
                  <p className="wc-warn">{locked || 'Outside this audience'} · Preview only</p>
                )}
                {mode === 'draft' ? (
                  <>
                    {draft?.subject && <b>{draft.subject}</b>}
                    <p>{draft?.body || 'The saved draft is no longer available.'}</p>
                    <small>Latest saved email from this conversation. This campaign does not change it.</small>
                    {canEdit && draft && (
                      <button disabled={busy} onClick={() => openCopy(true)}>
                        Use saved email
                      </button>
                    )}
                  </>
                ) : changed ? (
                  <>
                    <p className="wc-warn">The email address changed. This personal copy is on hold.</p>
                    <button disabled={busy} onClick={revertCopy}>
                      Revert to template
                    </button>
                  </>
                ) : editing && copy ? (
                  <fieldset disabled={busy} className="wc-edit">
                    <small>Only this contact · Confirm the address and final wording.</small>
                    <label>
                      Personal subject
                      <input
                        value={copy.subject}
                        maxLength={150}
                        onChange={(e) => writeCopy({ subject: e.target.value, body: copy.body })}
                      />
                    </label>
                    <label>
                      Personal message
                      <textarea
                        value={copy.body}
                        rows={6}
                        maxLength={2000}
                        onChange={(e) => writeCopy({ subject: copy.subject, body: e.target.value })}
                      />
                    </label>
                    {invalidPersonal(copy) && <small className="wc-warn">{invalidPersonal(copy)}</small>}
                    <div className="wc-between" style={{ flexWrap: 'wrap' }}>
                      {draft && <button onClick={() => openCopy(true)}>Use saved email</button>}
                      <button onClick={revertCopy}>Revert to template</button>
                    </div>
                  </fieldset>
                ) : (
                  <>
                    {step.channel === 'email' && <b>{copy ? copy.subject : text(step.subject)}</b>}
                    <p>{copy ? copy.body : text(step.body)}</p>
                    {selectedEmail &&
                      (canEdit ? (
                        <button disabled={busy} onClick={() => openCopy()}>
                          <Pencil />
                          {copy ? 'Edit personal email' : 'Personalize'}
                        </button>
                      ) : (
                        <small>
                          {recipient ? 'This draft has 100 personalized emails.' : 'A valid email address is required to personalize.'}
                        </small>
                      ))}
                  </>
                )}
              </div>
            ) : (
              <p className="wc-empty">Choose a contact to preview the wording.</p>
            )}
            {mode !== 'draft' && step.channel !== 'call' && (
              <p className="wc-policy">
                <LockKeyhole />
                {step.channel === 'text'
                  ? 'Promotional texts require written opt-in and a registered number. SMS sending is disabled.'
                  : 'Use only for requested or permitted email. Check the sender, postal address and opt-out before delivery.'}
              </p>
            )}
            {current && (
              <section className="wc-agent">
                <div className="wc-between">
                  <h3>
                    <Sparkles />
                    Agent review
                  </h3>
                  <button onClick={() => leave() && onOpen(current)}>
                    Conversation <ArrowRight />
                  </button>
                </div>
                {incoming && (
                  <p className="wc-reply">
                    {incoming.channel === 'call' ? 'Incoming call' : 'Latest reply'} · {incoming.body.slice(0, 240)}
                  </p>
                )}
                <b>{current.plan.title}</b>
                <p>{current.plan.reason}</p>
                {current.plan.due && <p>Reminder · {current.plan.due}</p>}
                {current.plan.suggestion && !locked && <p>{current.plan.suggestion}</p>}
              </section>
            )}
          </div>
          <footer>
            <div>
              {stale ? (
                <span role="alert">
                  Draft changed. <button onClick={() => load(currentPlan)}>Open latest</button>
                </span>
              ) : error ? (
                <span role="alert">{error}</span>
              ) : notice ? (
                <span role="status" className="wc-ok">
                  {notice}
                </span>
              ) : (
                <span>
                  {chosen.length} selected · {plan.steps.length} {plan.steps.length === 1 ? 'step' : 'steps'}
                  {plan.delivery && !mailboxIssue && (
                    <>
                      {' '}
                      · {plan.delivery.mailboxIds.length} {plan.delivery.mailboxIds.length === 1 ? 'mailbox' : 'mailboxes'}
                    </>
                  )}
                  {' · '}No delivery scheduled
                </span>
              )}
            </div>
            <button disabled={busy || !!stale} className="wc-btn wc-primary" onClick={save}>
              <Check />
              {busy ? 'Saving…' : 'Save draft'}
            </button>
          </footer>
        </section>
      </div>
    </div>
  );
}
