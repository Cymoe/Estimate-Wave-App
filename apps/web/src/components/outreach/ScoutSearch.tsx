import React, { useState } from 'react';
import type { OutreachListSummary } from '../../lib/api';

export function ScoutSearch({ scout }: { scout: NonNullable<OutreachListSummary['scout']> }) {
  const [status, setStatus] = useState('');
  const search = [scout.prompt, 'Criteria: ' + scout.criteria, 'Offer: ' + scout.offer,
    'Find new matches only. Exclude previous contacts. Save for review without scheduling or sending.'].join('\n\n');
  async function copy() {
    try {
      await navigator.clipboard.writeText(search);
      setStatus('Copied. Paste into your agent chat to request new matches.');
    } catch {
      setStatus('Select and copy the search below.');
    }
  }
  return (
    <details className="my-2 shrink-0 border border-[#333] bg-[#171717] px-4 text-sm text-gray-200">
      <summary className="cursor-pointer py-3 font-medium text-blue-300">Webb Leads Scout · Saved search</summary>
      <div className="max-h-[40vh] space-y-3 overflow-y-auto pb-4 [overflow-wrap:anywhere]">
        <p className="whitespace-pre-wrap">{scout.prompt}</p>
        <p><strong>What qualifies</strong> · {scout.criteria}</p>
        <p><strong>Offer</strong> · {scout.offer}</p>
        <button className="min-h-11 border border-[#555] px-3 hover:bg-white/10" type="button" onClick={copy}>Copy search for chat</button>
        <p role="status">{status}</p>
        {status.startsWith('Select') && <textarea aria-label="Search to copy" className="w-full bg-black p-2" rows={5} readOnly value={search} onFocus={e => e.target.select()} />}
      </div>
    </details>
  );
}
