import type { Listed } from './sameList';

/** A heads-up before a second copy of a list: open the one there is, or save another anyway. */
export function AlreadyHaveList({ list, busy, onOpen, onSaveAnyway }: { list: Listed; busy: boolean; onOpen: () => void; onSaveAnyway: () => void }) {
  const button = 'min-h-[44px] px-4 text-sm font-medium disabled:opacity-50';
  return (
    <div role="status" className="w-full space-y-3 text-left" data-testid="same-list">
      <div>
        <p className="text-base font-semibold text-white">You already have this list</p>
        <p className="text-sm text-gray-400">
          {list.title} · {list.rowCount.toLocaleString('en-US')} {list.rowCount === 1 ? 'owner' : 'owners'}
        </p>
      </div>
      <div className="flex flex-wrap gap-3">
        <button type="button" onClick={onOpen} disabled={busy} className={`${button} bg-[#336699] hover:bg-[#2a5580] text-white`}>
          Open it
        </button>
        <button type="button" onClick={onSaveAnyway} disabled={busy} className={`${button} text-gray-300 border border-[#333333] hover:bg-[#2A2A2A]`}>
          {busy ? 'Saving…' : 'Save another copy'}
        </button>
      </div>
    </div>
  );
}
