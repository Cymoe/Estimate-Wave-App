import { useState } from 'react';
import { ageRange, isBoomer, validBirthYear, type OwnerAge } from '../../../convex/lib/ownerAge';
import { outreachAPI, type OutreachContact } from '../../lib/api';

export function AgeBadge({ age }: { age?: OwnerAge }) {
  if (!age || !validBirthYear(age.year)) return null;
  const boomer = isBoomer(age.year);
  return (
    <span
      className={
        'mt-1 block w-fit text-xs tabular-nums ' +
        (boomer ? 'text-amber-200 bg-amber-400/10 border border-amber-400/30 px-1.5 py-0.5' : 'text-gray-400')
      }
      title={'Born in ' + age.year + ' · ' + (age.domain ? 'Reported by ' + age.domain : 'Entered by your team')}
    >
      {boomer ? 'Baby Boomer · ' : ''}Age {ageRange(age.year)}
    </span>
  );
}

export function OwnerAgeEditor({
  row,
  organizationId,
  onUpdate,
}: {
  row: OutreachContact;
  organizationId: string;
  onUpdate: (age?: OwnerAge) => void;
}) {
  const age = row.ownerAge;
  const [editing, edit] = useState(false);
  const [value, setValue] = useState(age ? String(age.year) : '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async (year: number | null) => {
    if (busy) return;
    if (year !== null && (!/^\d{4}$/.test(value) || !validBirthYear(year))) {
      setError('Enter a valid four-digit birth year for an adult.');
      return;
    }
    setBusy(true);
    try {
      const saved = await outreachAPI.setBirthYear(organizationId, row.id, row.key, year);
      onUpdate(saved ?? undefined);
      edit(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save birth year.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <section aria-label="Owner age" className="border-l-2 border-[#336699] pl-3 text-sm text-gray-300">
      <div className="flex items-center justify-between gap-3">
        {age ? <AgeBadge age={age} /> : <span>Age unknown</span>}
        {!editing && (
          <button
            type="button"
            className="min-h-[40px] text-[#99caff]"
            onClick={() => {
              setError('');
              setValue(age ? String(age.year) : '');
              edit(true);
            }}
          >
            {age ? 'Edit birth year' : 'Add birth year'}
          </button>
        )}
      </div>
      {age && (
        <p className="break-words text-xs text-gray-400">
          Born in {age.year} · {age.domain ? 'Public match from ' + age.domain : 'Entered by your team'} ·{' '}
          {age.recordedAt.slice(0, 10)}
        </p>
      )}
      {editing && (
        <div>
          <div className="flex items-center gap-3 flex-wrap py-2">
            <input
              aria-label="Birth year"
              type="text"
              inputMode="numeric"
              autoComplete="off"
              maxLength={4}
              placeholder="YYYY"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              disabled={busy}
              className="w-20 min-h-[40px] border border-[#444] bg-black px-2 text-white"
            />
            <button
              type="button"
              className="min-h-[40px] bg-[#336699] px-3 text-white"
              disabled={busy}
              onClick={() => void save(Number(value))}
            >
              Save year
            </button>
            <button type="button" disabled={busy} onClick={() => edit(false)}>
              Cancel
            </button>
            {age && (
              <button type="button" className="min-h-[40px] text-gray-400" disabled={busy} onClick={() => void save(null)}>
                Remove year
              </button>
            )}
          </div>
          <p className="text-xs text-gray-400">
            Use a confirmed birth year. Removing it keeps future searches from adding it back for this owner.
          </p>
          {error && (
            <p role="alert" className="text-amber-300">
              {error}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
