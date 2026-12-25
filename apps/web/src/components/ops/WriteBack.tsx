import { useState } from 'react';
import { recordsAPI } from '../../lib/api';
import { errorText } from './records';
import { input, primary, secondary } from './ui';

/** Writes back to the office that was asked: opened with a tap, read over, then sent. */
export function WriteBack({ requestId, open, start = '', onSent }: { requestId: string; open: string; start?: string; onSent: () => void }) {
  const [text, setText] = useState<string | null>(null);
  const [state, setState] = useState<'write' | 'busy' | 'sent'>('write');
  const [error, setError] = useState<string | null>(null);
  if (state === 'sent') return <p role="status">Sent.</p>;
  if (text === null)
    return (
      <button type="button" className={`${secondary} min-h-[44px]`} onClick={() => setText(start)}>
        {open}
      </button>
    );
  const send = async () => {
    setState('busy');
    setError(null);
    try {
      const r = await recordsAPI.writeBack(requestId, text);
      if (!r.ok) throw new Error(r.error);
      setState('sent');
      onSent();
    } catch (err) {
      setError(`It wasn't sent: ${errorText(err)}`);
      setState('write');
    }
  };
  return (
    <div className="space-y-2">
      <textarea aria-label="Your reply" rows={6} className={input} value={text} disabled={state === 'busy'} onChange={(e) => setText(e.target.value)} />
      <div className="flex flex-wrap gap-2">
        <button type="button" className={`${primary} min-h-[44px]`} disabled={state === 'busy' || !text.trim()} onClick={send}>
          {state === 'busy' ? 'Sending…' : 'Send'}
        </button>
        <button type="button" className={`${secondary} min-h-[44px]`} disabled={state === 'busy'} onClick={() => setText(null)}>
          Cancel
        </button>
      </div>
      {error && (
        <p className="text-red-300" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
