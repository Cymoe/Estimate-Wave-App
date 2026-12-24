import { contactOrder } from '../../../convex/lib/fieldPlan';
import type { OutreachSource } from '../../lib/api';
import { sourceName } from './format';

type Connection = Pick<OutreachSource, 'name' | 'connected' | 'outOfCredit'>;

/** Staff reference only. Reading the plan never starts a lookup or checks a balance. */
export function LookupOrder({ sources }: { sources: Connection[] }) {
  const byName = new Map(sources.map(s => [s.name, s]));
  return (
    <details className="basis-full min-w-0 mt-1 bg-[#121212] border border-[#333333] text-sm text-gray-300">
      <summary className="cursor-pointer min-h-11 py-3 px-3 text-[#7fb0e0] hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#7fb0e0]">
        How phone and email lookups work
      </summary>
      <div className="space-y-3 border-t border-[#333333] p-3">
        <p>
          <strong className="text-white">Free sources first.</strong>{' '}
          For investors, Outreach checks the officers on file, saved replies, public records and free searches for each missing field. If a free search reaches its limit, the paid searches you approved carry on, and the free ones finish by themselves later.
        </p>
        <p>
          <strong className="text-white">Paid sources in order.</strong>{' '}
          Only approved lookups can use your credits with these providers. Your Outreach wallet is charged only for phones found. Only missing fields continue to the next eligible source.
        </p>
        <p>
          <strong className="text-white">Recent misses.</strong>{' '}
          For 30 days, Find retries a missing phone or email only with newly available sources. To repeat an earlier search, open the owner and choose Try again.
        </p>
        <dl aria-label="Paid source order" className="divide-y divide-[#333333] border-y border-[#333333]">
          {contactOrder.map(({ id, needs }, i) => {
            const source = byName.get(id);
            const status = !source ? 'Not listed' : !source.connected ? 'Not connected' : source.outOfCredit ? 'On hold' : 'Connected';
            return (
              <div key={id} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-2">
                <dt className="min-w-0">
                  <span className="text-white">{i + 1}. {sourceName(id)}</span>
                  <span className="block text-xs text-gray-400">{needs}</span>
                </dt>
                <dd className={source?.connected && !source.outOfCredit ? 'text-[#7fb0e0]' : 'text-gray-400'}>{status}</dd>
              </div>
            );
          })}
        </dl>
        <p>
          <strong className="text-white">Check before outreach.</strong>{' '}
          Verify email addresses and honor opt-outs. Screen phone numbers against Do Not Call (DNC) lists before use. Unscreened numbers stay private. A reply that may be the wrong person stays hidden, and the lookup moves on to the next source. A lookup sends no messages.
        </p>
      </div>
    </details>
  );
}
