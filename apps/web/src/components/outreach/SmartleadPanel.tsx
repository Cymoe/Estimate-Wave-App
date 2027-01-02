import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Check, Inbox, LockKeyhole, RefreshCw, SlidersHorizontal, Unplug, X } from 'lucide-react';
import type { Delivery, PlanInput } from './campaignPlan';
import {
  senderIssue,
  targetLimit,
  weeklyLimits,
  type ConnectionResult,
  type MailboxActions,
  type MailboxSnapshot,
  type SmartleadContext,
} from './smartleadPlan';

type Props = {
  business: string;
  plan: PlanInput;
  context: SmartleadContext;
  sample?: boolean;
  onApply: (delivery?: Delivery) => void;
  onClose: () => void;
};

function ConnectionForm({
  snapshot,
  busy,
  business,
  onConnect,
  onCancel,
}: {
  snapshot: MailboxSnapshot;
  busy: boolean;
  business: string;
  onConnect: (key: string, emails: string[]) => void;
  onCancel: () => void;
}) {
  const [error, setError] = useState('');
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const form = e.currentTarget;
    const field = form.elements.namedItem('token') as HTMLInputElement;
    const emails = (form.elements.namedItem('senders') as HTMLTextAreaElement).value
      .trim()
      .split(/[\s,;]+/)
      .map((s) => s.toLowerCase());
    if (
      emails.length > 10 ||
      new Set(emails).size !== emails.length ||
      emails.some((s) => s.length > 254 || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(s))
    ) {
      setError('Enter up to 10 distinct sender addresses, one per line.');
      return;
    }
    const key = field.value.trim();
    field.value = '';
    if (!key) return setError('Enter a dedicated Smartlead API key.');
    setError('');
    onConnect(key, emails);
  }
  return (
    <form className="sl-form" onSubmit={submit} autoComplete="off" method="post">
      <h3>{snapshot.connected ? 'Update mailboxes' : 'Connect Smartlead'}</h3>
      <p>
        Use a dedicated API key from Smartlead settings for <b>{business}</b>. Webb Leads encrypts the key and uses it only to read
        mailbox details.
      </p>
      <label>
        Sender addresses
        <textarea
          name="senders"
          required
          autoComplete="off"
          autoCapitalize="none"
          disabled={busy}
          spellCheck={false}
          defaultValue={snapshot.mailboxes.map((m) => m.email).join('\n')}
          rows={3}
          placeholder="One address per line"
        />
      </label>
      <small>Only these addresses will appear. Include every sender you want to keep, up to 10.</small>
      <label>
        Dedicated API key
        <input name="token" type="password" autoComplete="new-password" required maxLength={1024} disabled={busy} spellCheck={false} />
      </label>
      {snapshot.connected && <p>Replacing the connection requires reselecting senders on saved drafts.</p>}
      {error && (
        <p className="sl-warning" role="alert">
          {error}
        </p>
      )}
      <div className="sl-actions">
        <button className="wc-btn wc-primary" disabled={busy} type="submit">
          {busy ? 'Checking…' : 'Verify and connect'}
        </button>
        {snapshot.connected && (
          <button type="button" disabled={busy} onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}

function Ramp({ value, status, set }: { value: Delivery; status: MailboxSnapshot; set: (d: Delivery) => void }) {
  const max = targetLimit(status.mailboxes, value.mailboxIds);
  const limits = weeklyLimits(value);
  const fields = [
    ['start', 'Start per day', 1, value.cap],
    ['increase', 'Add each week', 0, value.cap],
    ['cap', 'Daily ceiling', 1, max],
  ] as const;
  const valid =
    value.start > 0 &&
    value.increase >= 0 &&
    value.cap >= value.start &&
    value.cap <= max &&
    value.increase <= value.cap &&
    [value.start, value.increase, value.cap].every(Number.isInteger);
  const target = value.increase === 0 ? value.start : value.cap;
  const count = value.mailboxIds.length;
  return (
    <div className="sl-ramp">
      <div className="sl-label">
        <h3>Sending ramp</h3>
        <small>Per mailbox</small>
      </div>
      <div className="sl-inputs">
        {fields.map(([key, label, min, high]) => (
          <label key={key}>
            {label}
            <input
              aria-label={label}
              type="number"
              min={min}
              max={high || 200}
              inputMode="numeric"
              value={Number.isFinite(value[key]) ? value[key] : ''}
              onChange={(e) => set({ ...value, [key]: e.target.valueAsNumber })}
            />
          </label>
        ))}
      </div>
      {valid ? (
        <div className="sl-forecast">
          <div className="sl-label">
            <b>Daily limit per mailbox</b>
            <small>First 6 weeks</small>
          </div>
          <div className="sl-bars" role="img" aria-label={limits.map((l) => 'Week ' + l.week + ', ' + l.each + ' per day').join('. ')}>
            {limits.map(({ week, each }) => (
              <div key={week}>
                <b>{each}</b>
                <span style={{ height: Math.max(4, (68 * each) / limits[5].each) }} />
                <small>W{week}</small>
              </div>
            ))}
          </div>
          <div className="sl-total" aria-live="polite">
            <span>{count ? 'Combined daily limit' : 'Select a mailbox for totals'}</span>
            {!!count && (
              <b>
                {limits[0].total}
                {target > value.start && <> → {target * count}</>}
              </b>
            )}
          </div>
        </div>
      ) : (
        <p className="sl-warning" role="alert">
          Use whole numbers within the selected mailbox limits.
        </p>
      )}
      <small>
        Each week represents five sending days. Follow-ups count toward the limit. Set the increase to 0 for a fixed daily limit.
      </small>
    </div>
  );
}

// A selection never survives a change of connection by matching provider IDs alone.
function Selection({
  plan,
  snapshot,
  onApply,
  busy,
}: {
  plan: PlanInput;
  snapshot: MailboxSnapshot;
  onApply: Props['onApply'];
  busy: boolean;
}) {
  const previous = plan.delivery;
  const stale = !!previous && snapshot.revision !== previous.revision;
  const [value, setValue] = useState<Delivery>(() => ({
    revision: snapshot.revision,
    mailboxIds: stale ? [] : (previous?.mailboxIds ?? []),
    start: previous?.start ?? 5,
    increase: previous?.increase ?? 5,
    cap: previous?.cap ?? 30,
  }));
  function toggle(id: number) {
    const mailboxIds = value.mailboxIds.includes(id) ? value.mailboxIds.filter((n) => n !== id) : [...value.mailboxIds, id];
    setValue({ ...value, mailboxIds });
  }
  const issue = !plan.steps.some((s) => s.channel === 'email')
    ? 'Add an email step to this draft before choosing mailboxes.'
    : senderIssue(value, snapshot);
  return (
    <>
      {stale && (
        <p className="sl-warning" role="alert">
          The mailbox connection changed. Choose senders again for this draft.
        </p>
      )}
      <fieldset className="sl-grid" disabled={busy}>
        <div>
          <div className="sl-label">
            <h3>Mailboxes</h3>
            <small>{value.mailboxIds.length} selected</small>
          </div>
          <div className="sl-boxes">
            {snapshot.mailboxes.map((box) => (
              <label key={box.id} className="sl-box" data-picked={value.mailboxIds.includes(box.id)}>
                <input
                  type="checkbox"
                  aria-label={box.email}
                  checked={value.mailboxIds.includes(box.id)}
                  disabled={!box.active}
                  onChange={() => toggle(box.id)}
                />
                <span>
                  <b>{box.email}</b>
                  <small>{box.active ? 'Connected · ' + box.cap + ' per day' : 'Unavailable · Check Smartlead'}</small>
                </span>
              </label>
            ))}
          </div>
          <small>The lowest limit among your selected mailboxes sets the maximum for this draft.</small>
        </div>
        <Ramp value={value} set={setValue} status={snapshot} />
      </fieldset>
      <div className="sl-controls">
        <div>
          {issue ? (
            <span className="sl-warning" role="status">
              {issue}
            </span>
          ) : (
            <small>Apply, then save the draft. Smartlead settings will stay unchanged.</small>
          )}
        </div>
        <button className="wc-btn wc-primary" disabled={busy || !!issue} onClick={() => onApply(value)}>
          <Check /> Apply to draft
        </button>
      </div>
    </>
  );
}

export function SmartleadPanel({ business, plan, context, sample, onApply, onClose }: Props) {
  const { snapshot, actions, retry } = context;
  const dialog = useRef<HTMLDialogElement>(null);
  const [configuring, setConfiguring] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ConnectionResult>();
  const live = !sample && ['https://www.webbleads.com', 'https://webbleads.com'].includes(window.location.origin);
  const controls = live ? actions : undefined;
  const connect = !snapshot?.connected || configuring;
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  async function run(fn: (api: MailboxActions, version: number) => Promise<ConnectionResult>) {
    if (!snapshot || !controls || busy) return;
    setResult(undefined);
    setBusy(true);
    try {
      const response = await fn(controls, snapshot.revision);
      setResult(response);
      if (response.ok) setConfiguring(false);
    } catch {
      setResult({ ok: false, message: 'Unable to confirm the connection. Check the account and try again.' });
    } finally {
      setBusy(false);
    }
  }
  return (
    <dialog
      ref={dialog}
      className="sl-panel"
      aria-labelledby="sl-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
    >
      <div className="sl-top">
        <div className="sl-icon">
          <Inbox />
        </div>
        <div>
          <h2 id="sl-title">Smartlead</h2>
          <small>{business}</small>
        </div>
        <span className="sl-lock">
          <LockKeyhole /> Sending off
        </span>
        <button aria-label="Close Smartlead" onClick={onClose} disabled={busy}>
          <X />
        </button>
      </div>
      <div className="sl-inner">
        {result && (
          <p className={result.ok ? 'wc-ok' : 'sl-warning'} role="status">
            {result.message}
          </p>
        )}
        {!snapshot ? (
          snapshot === null ? (
            <p className="sl-warning" role="alert">
              Mailbox access unavailable. Check the company and its connected mailbox.{' '}
              {retry && <button onClick={retry}>Try again</button>}
            </p>
          ) : (
            <p role="status">Checking mailbox access…</p>
          )
        ) : connect ? (
          controls ? (
            <ConnectionForm
              key={snapshot.revision}
              business={business}
              snapshot={snapshot}
              busy={busy}
              onConnect={(key, emails) => run((api, rev) => api.connect(rev, key, emails))}
              onCancel={() => setConfiguring(false)}
            />
          ) : (
            <p>
              {live
                ? 'Check the account owner and connected company mailbox to use Smartlead.'
                : 'Connect only from the live company account. This preview never takes credentials.'}
            </p>
          )
        ) : (
          <>
            <div className="sl-info">
              <span>
                {sample
                  ? 'Sample mailboxes · No provider connection'
                  : snapshot.checkedAt
                    ? 'Last checked ' +
                      new Date(snapshot.checkedAt).toLocaleString('en-US', {
                        dateStyle: 'medium',
                        timeStyle: 'short',
                        timeZone: 'America/Chicago',
                      }) +
                      ' CT'
                    : 'Last check unavailable'}
              </span>
              {controls && (
                <button disabled={busy} onClick={() => run((api, rev) => api.refresh(rev))}>
                  <RefreshCw /> Refresh
                </button>
              )}
            </div>
            <Selection key={snapshot.revision} plan={plan} snapshot={snapshot} onApply={onApply} busy={busy} />
          </>
        )}
        <div className="sl-actions">
          {plan.delivery && !configuring && (
            <button disabled={busy} onClick={() => onApply(undefined)}>
              Remove from draft
            </button>
          )}
          {controls && snapshot?.connected && !configuring && (
            <>
              <button
                disabled={busy}
                onClick={() => {
                  setResult(undefined);
                  setConfiguring(true);
                }}
              >
                <SlidersHorizontal /> Manage mailboxes
              </button>
              <button
                disabled={busy}
                onClick={() => {
                  if (window.confirm('Disconnect Smartlead for this company? Saved drafts will need their mailboxes reviewed.'))
                    void run((api, rev) => api.disconnect(rev));
                }}
              >
                <Unplug /> Disconnect
              </button>
            </>
          )}
        </div>
        <div className="sl-foot">
          <LockKeyhole /> No contacts or drafts go to Smartlead. No mail is scheduled.
        </div>
      </div>
    </dialog>
  );
}
