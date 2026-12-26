import { prospectGuide } from '../../lib/prospectGuide';

/** The imported call guide stays separate from saved contacts, call history and paid lookups. */
export function ProspectNotes({ notes, contact }: { notes: string; contact?: string }) {
  const guide = prospectGuide(notes);
  if (!guide) return <p className="break-words text-sm text-gray-400">{notes}</p>;
  return (
    <div className="space-y-1 border-l-2 border-[#336699] pl-3 text-sm [overflow-wrap:anywhere]">
      <p className="text-xs text-gray-400">Call list{guide.priority && ` · ${guide.priority}`}</p>
      <p className="font-medium text-[#8dc2f7]">Ask for {contact || guide.ask}</p>
      <p className="text-gray-100">{guide.question}</p>
      {contact && contact !== guide.ask && <p className="text-xs text-gray-400">Original suggestion · {guide.ask}</p>}
      <p className="text-gray-300">
        {guide.detail?.split(/(https:\/\/\S+)/).map((part, i) =>
          part.startsWith('https://') ? (
            <a key={i} href={part} target="_blank" rel="noopener noreferrer" className="text-xs text-[#8dc2f7] underline">{part}</a>
          ) : part,
        )}
      </p>
    </div>
  );
}
