import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ChevronRight, Mail, PhoneIncoming, X } from 'lucide-react';
import type { Overview } from './Inbox';

export type ConnectionActions = {
  connectLine: (data: {
    number: string;
    forwardTo: string;
    accountSid: string;
    token: string;
  }) => Promise<{ ok: boolean; message: string }>;
  startReplies: () => Promise<{ url: string }>;
  disconnectReplies: () => Promise<void>;
  replyResult: string | null;
  clearResult: () => void;
};

type Panel = 'phone' | 'gmail';
const displayPhone = (s: string) => s.replace(/^\+1(\d{3})(\d{3})(\d{4})$/, '($1) $2-$3');
function localNumber(input: string) {
  const digits = input.replace(/[\s().-]/g, '').replace(/^\+?1/, '');
  return /^432(?![2-9]11)[2-9]\d{6}$/.test(digits) ? '+1' + digits : '';
}

function LineSetup({ overview, connect }: { overview: Overview; connect?: ConnectionActions['connectLine'] }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const connected = overview.setup ? overview.setup.phone === 'connected' : !!overview.number;
  const pending = overview.setup?.phone === 'pending';

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!connect || busy || connected) return;
    const form = e.currentTarget;
    const field = (key: string) => form.elements.namedItem(key) as HTMLInputElement;
    const number = localNumber(field('number').value);
    const forwardTo = localNumber(field('forwardTo').value);
    if (!number || !forwardTo || number === forwardTo) {
      setError('Enter two different 432 numbers. The second number is where your calls will ring.');
      return;
    }
    const accountSid = field('accountSid').value.trim();
    const token = field('token').value.trim();
    if (!/^AC[0-9a-f]{32}$/i.test(accountSid) || !/^[0-9a-f]{32}$/i.test(token)) {
      setError('Check the Account SID and Auth Token in your dedicated Twilio account.');
      return;
    }
    // Credentials are only read on submission. Never persist them in state or include them in failure details.
    field('token').value = '';
    field('accountSid').value = '';
    setError('');
    setBusy(true);
    try {
      const result = await connect({ number, forwardTo, accountSid, token });
      if (result.ok) setSaved('Line connected. Incoming calls now forward to ' + displayPhone(forwardTo) + '.');
      else setError(result.message || 'The line could not be verified. Check your Twilio settings.');
    } catch {
      setError('Could not confirm the connection. Check the line status before trying again.');
    } finally {
      setBusy(false);
    }
  }

  if (connected || saved) {
    return (
      <>
        <p role="status">{saved || (overview.number && displayPhone(overview.number))}</p>
        {!saved && (
          <p>Incoming calls forward to {overview.setup?.forwardTo ? displayPhone(overview.setup.forwardTo) : 'the configured phone'}.</p>
        )}
        <p>Calls and incoming texts appear in the conversation. Check Unmatched for numbers that need a contact.</p>
      </>
    );
  }
  return (
    <>
      {pending && <p role="alert">Setup is incomplete. Check the existing number before reconnecting it.</p>}
      <p>
        Use a paid Twilio account or subaccount with one unused 432 voice and SMS number. It must have no Messaging Services or custom
        routing. The number and forwarding destination must be different 432 numbers.
      </p>
      {connect && (
        <form className="wi-connection-form" method="post" autoComplete="off" onSubmit={submit}>
          <div className="wi-connection-pair">
            <label>
              Dedicated 432 number
              <input type="tel" name="number" required defaultValue={overview.number} autoComplete="off" />
            </label>
            <label>
              Forward calls to
              <input type="tel" name="forwardTo" required defaultValue={overview.setup?.forwardTo} autoComplete="off" />
            </label>
          </div>
          <label>
            Twilio Account SID
            <input name="accountSid" required autoComplete="off" autoCapitalize="none" spellCheck={false} />
          </label>
          <label>
            Twilio Auth Token
            <input type="password" name="token" required autoComplete="new-password" autoCapitalize="none" spellCheck={false} />
          </label>
          <p>This connects incoming calls and texts. Twilio charges for usage and may reply to opt-out keywords. No test calls or messages.</p>
          {error && <p role="alert">{error}</p>}
          <button type="submit" className="wi-primary" disabled={busy}>
            {busy ? 'Connecting…' : 'Connect and forward calls'}
          </button>
        </form>
      )}
    </>
  );
}

function replyError(result: string | null) {
  if (result === 'wrong') return 'Choose the same Gmail account shown above.';
  if (result === 'denied') return 'Google access was declined. Your existing setup is unchanged.';
  if (result === 'expired') return 'The connection request expired. Please start again.';
  if (result === 'failed') return 'Google could not confirm access. Please try again.';
  return '';
}

function MailSetup({ overview, actions }: { overview: Overview; actions?: ConnectionActions }) {
  const status = overview.setup?.gmail ?? 'off';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(replyError(actions?.replyResult ?? null));
  const [confirm, setConfirm] = useState(false);
  const [removed, setRemoved] = useState(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  async function update(disconnect: boolean) {
    if (!actions || busy) return;
    setError('');
    setBusy(true);
    try {
      if (disconnect) {
        await actions.disconnectReplies();
        setRemoved(true);
        setConfirm(false);
      } else {
        const { url } = await actions.startReplies();
        const target = new URL(url);
        if (target.origin !== 'https://accounts.google.com' || target.pathname !== '/o/oauth2/v2/auth') throw new Error();
        if (mounted.current) window.location.assign(target.href);
      }
    } catch {
      setError('Could not confirm the change. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  }
  const checked = overview.setup?.lastCheckedAt;
  return (
    <>
      <strong>{overview.mailbox || 'No sending mailbox connected'}</strong>
      <p>
        Google grants read-only access to Gmail. Outreach checks only conversations started by emails sent through Outreach from this
        mailbox.
      </p>
      {!overview.mailbox && <p>Connect a sender in Outreach first.</p>}
      {status === 'connected' && <p role="status">Reply sync is on.</p>}
      {status === 'retry' && <p role="alert">The last check failed. Outreach will try again.</p>}
      {status === 'reconnect' && <p role="alert">Reconnect Google to resume reply checks.</p>}
      {status === 'off' && removed && <p role="status">Reply sync disconnected. Your sending mailbox is unchanged.</p>}
      {checked && (
        <p>
          Last checked {new Date(checked).toLocaleString('en-US', { timeZone: 'America/Chicago', dateStyle: 'medium', timeStyle: 'short' })}{' '}
          CT
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      {actions && overview.mailbox && (
        <>
          {!confirm && (status === 'off' || status === 'reconnect') && (
            <button className="wi-primary" onClick={() => update(false)} disabled={busy}>
              {busy ? 'Connecting…' : 'Continue with Google'}
            </button>
          )}
          {status !== 'off' &&
            (confirm ? (
              <>
                <p>Stop checking Gmail replies? Existing conversations and the sending mailbox will stay in place.</p>
                <div className="wi-actions">
                  <button disabled={busy} onClick={() => setConfirm(false)}>
                    Cancel
                  </button>
                  <button disabled={busy} onClick={() => update(true)}>
                    Stop checking replies
                  </button>
                </div>
              </>
            ) : (
              <button disabled={busy} onClick={() => setConfirm(true)}>
                Disconnect reply sync
              </button>
            ))}
        </>
      )}
    </>
  );
}

export function InboxConnections({ overview, actions }: { overview: Overview; actions?: ConnectionActions }) {
  const [panel, setPanel] = useState<Panel | null>(actions?.replyResult ? 'gmail' : null);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current;
    if (!el || !panel) return;
    el.showModal();
    return () => el.close();
  }, [panel]);
  function close() {
    if (actions?.replyResult) actions.clearResult();
    setPanel(null);
  }
  const live = actions && ['https://www.webbleads.com', 'https://webbleads.com'].includes(window.location.origin);
  const allowed = live && overview.setup?.canConnect ? actions : undefined;
  const line = overview.setup?.phone || (overview.number ? 'connected' : 'off');
  const mail = overview.setup?.gmail ?? 'off';
  const phoneLabel =
    line === 'connected' && overview.number ? displayPhone(overview.number) : line === 'pending' ? 'Resume setup' : 'Set up';
  const mailLabel = {
    connected: 'Sync on',
    off: overview.capture ? 'Reply capture' : 'Connect',
    retry: 'Retrying',
    reconnect: 'Reconnect',
  }[mail];
  return (
    <div className="wi-setup">
      <button type="button" onClick={() => setPanel('phone')} aria-haspopup="dialog">
        <PhoneIncoming size={16} /> 432 line
        <span className={line === 'connected' ? 'wi-ready' : ''}>{phoneLabel}</span>
        <ChevronRight size={14} />
      </button>
      <button type="button" onClick={() => setPanel('gmail')} aria-haspopup="dialog">
        <Mail size={16} /> Gmail replies
        <span className={mail === 'connected' ? 'wi-ready' : ''}>{mailLabel}</span>
        <ChevronRight size={14} />
      </button>
      {panel && (
        <dialog className="wi-connection" ref={dialog} onCancel={close} aria-labelledby="wi-connection-title">
          <div className="wi-between">
            <h2 id="wi-connection-title">{panel === 'phone' ? 'Calls and texts' : 'Gmail replies'}</h2>
            <button type="button" aria-label="Close setup" onClick={close}>
              <X size={18} />
            </button>
          </div>
          {!live && <p className="wi-preview-info">Preview only. Connections are disabled.</p>}
          {live && !allowed && <p role="alert">Connection setup is unavailable. Check your active mailbox and owner access.</p>}
          {panel === 'phone' ? (
            <LineSetup overview={overview} connect={allowed?.connectLine} />
          ) : (
            <MailSetup overview={overview} actions={allowed} />
          )}
          <small>Sending stays off. Follow-ups are internal reminders.</small>
        </dialog>
      )}
    </div>
  );
}
