import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ChevronLeft, MessagesSquare } from 'lucide-react';
import { centralDay } from '../../../convex/lib/emailOutreach';
import { inboxAPI } from '../../lib/api';
import { Inbox, type Thread, type Overview } from './Inbox';

export function InboxLink({ org, listId }: { org: string; listId?: string }) {
  const [allowed, setAllowed] = useState('');
  useEffect(() => {
    let active = true;
    inboxAPI
      ?.available(org)
      .then((ok) => {
        if (active && ok) setAllowed(org);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [org]);
  return allowed === org && org ? (
    <Link
      className="inline-flex min-h-[40px] items-center gap-2 text-sm font-medium text-[#7fb0e0] hover:underline"
      to={(listId ? '/outreach/' + encodeURIComponent(listId) : '/outreach') + '?view=communications'}
    >
      <MessagesSquare size={18} />
      Communications
    </Link>
  ) : null;
}

// Watch each bounded page separately, dropping any dependent subscriptions
// when a page boundary changes. No inbox rows are cached across accounts.
type Page = { rows: Thread[]; cursor: string | null; title?: string; business: string };
export function InboxView({ org, listId }: { org: string; listId?: string }) {
  const [params, setParams] = useSearchParams();
  const [summary, setSummary] = useState<Overview>();
  const [pages, setPages] = useState<Page[]>([]);
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);
  const [limit, setLimit] = useState(5);
  const [day, setDay] = useState(() => centralDay(Date.now()));
  useEffect(() => {
    const timer = window.setInterval(() => setDay(centralDay(Date.now())), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    let live = true;
    const stops: (() => void)[] = [];
    const batches: Page[] = [];
    function error() {
      if (live) {
        setFailed(true);
        setPages([]);
        setSummary(undefined);
      }
    }
    function subscribe(cursor: string | null, i: number) {
      if (!live || i >= limit) return;
      stops[i] = inboxAPI.page(
        org,
        listId,
        cursor,
        day,
        (page) => {
          if (!live) return;
          const previous = batches[i]?.cursor;
          batches[i] = page;
          if (previous !== page.cursor) {
            stops.splice(i + 1).forEach((stop) => stop());
            batches.length = i + 1;
            if (page.cursor) subscribe(page.cursor, i + 1);
          }
          setPages([...batches]);
        },
        error,
      );
    }
    const stopSummary = inboxAPI.overview(
      org,
      (s) => {
        if (live) setSummary(s);
      },
      error,
    );
    subscribe(null, 0);
    return () => {
      live = false;
      stopSummary();
      stops.forEach((stop) => stop());
    };
  }, [org, listId, attempt, limit, day]);

  const back = listId ? '/outreach/' + encodeURIComponent(listId) : '/outreach';
  const nav = (
    <>
      <Link to={back}>
        <ChevronLeft size={16} />
        {listId ? 'Back to list' : 'Outreach'}
      </Link>
      {listId && <Link to="/outreach?view=communications">All conversations</Link>}
    </>
  );
  if (failed)
    return (
      <div className="p-6 space-y-4">
        <div>{nav}</div>
        <p role="alert">Communications could not open for this account. Check that you are in the correct company.</p>
        <button
          className="p-3 border rounded"
          onClick={() => {
            setPages([]);
            setSummary(undefined);
            setFailed(false);
            retry((a) => a + 1);
          }}
        >
          Try again
        </button>
      </div>
    );
  if (!summary || !pages.length)
    return (
      <div role="status" className="p-6">
        Loading conversations…
      </div>
    );
  const rows = Array.from(new Map(pages.flatMap((p) => p.rows).map((r) => [r.id, r])).values());
  return (
    <Inbox
      rows={rows}
      overview={summary}
      connections={{
        startReplies: () => inboxAPI.startReplies(org),
        disconnectReplies: () => inboxAPI.disconnectReplies(org),
        connectLine: (data) => inboxAPI.connectLine(org, data),
        replyResult: params.get('replies'),
        clearResult: () => {
          const next = new URLSearchParams(params);
          next.delete('replies');
          setParams(next, { replace: true });
        },
      }}
      navigation={nav}
      business={[pages[0].business, pages[0].title].filter(Boolean).join(' · ')}
      more={
        pages[pages.length - 1].cursor &&
        (pages.length >= limit ? (
          <button onClick={() => setLimit((n) => n + 5)}>Load more · {rows.length} loaded</button>
        ) : (
          <p className="wi-muted">Loading more…</p>
        ))
      }
      onSave={(row, edit) => inboxAPI.manage(org, row.id, row.revision, edit)}
    />
  );
}
