import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { ChevronLeft, MessagesSquare, Megaphone } from 'lucide-react';
import { centralDay } from '../../../convex/lib/emailOutreach';
import { inboxAPI, outreachAPI } from '../../lib/api';
import { Inbox, type Thread, type Overview } from './Inbox';

import { Campaigns } from './Campaigns';
import type { Book, Plan } from './campaignPlan';
import type { MailboxSnapshot } from './smartleadPlan';

const basePath = (id?: string) => (id ? '/outreach/' + encodeURIComponent(id) : '/outreach');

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
    <nav className="inline-flex items-center gap-5 min-h-[40px] text-sm font-medium text-[#7fb0e0]" aria-label="Outreach tools">
      <Link className="inline-flex min-h-[40px] items-center gap-2 hover:underline" to={basePath(listId) + '?view=communications'}>
        <MessagesSquare size={18} /> Communications
      </Link>
      <Link className="inline-flex min-h-[40px] items-center gap-2 hover:underline" to={basePath(listId) + '?view=campaigns'}>
        <Megaphone size={18} /> Campaigns
      </Link>
    </nav>
  ) : null;
}

// Watch each bounded page separately, dropping any dependent subscriptions
// when a page boundary changes. No inbox rows are cached across accounts.
type Page = { rows: Thread[]; cursor: string | null; title?: string; business: string };
type CampaignContext = { books: Book[]; sender: string; listId: string; plans: Plan[] };
export function InboxView({ org, listId, campaign }: { org: string; listId?: string; campaign?: CampaignContext }) {
  const navigate = useNavigate();
  const { state } = useLocation();
  const requested =
    !campaign && state?.campaignList === listId && typeof state?.campaignContact === 'string' ? state.campaignContact : undefined;
  const [params, setParams] = useSearchParams();
  const [summary, setSummary] = useState<Overview>();
  const [snapshot, setSnapshot] = useState<MailboxSnapshot | null>();
  const [refresh, setRefresh] = useState(0);
  const campaignList = campaign?.listId;
  useEffect(() => {
    // Subscribe to the saved connection only for an authorized campaign.
    // Opening a list never touches the provider.
    if (!campaignList) return;
    let live = true;
    const stop = inboxAPI.mailboxSnapshot(
      org,
      (s) => {
        if (live) setSnapshot(s);
      },
      () => {
        if (live) setSnapshot(null);
      },
    );
    return () => {
      live = false;
      stop();
    };
  }, [org, campaignList, refresh]);
  const [pages, setPages] = useState<Page[]>([]);
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);
  const [limit, setLimit] = useState(
    requested && Number.isInteger(state?.loadedPages) ? Math.max(5, Math.min(100, state.loadedPages)) : 5,
  );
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
      {summary && <Link to={back + '?view=campaigns'}>Campaigns</Link>}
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
  const more =
    pages[pages.length - 1].cursor &&
    (pages.length >= limit ? (
      <button onClick={() => setLimit((n) => n + 5)}>Load more · {rows.length} loaded</button>
    ) : (
      <p className="wi-muted">Loading more…</p>
    ));
  if (campaign) {
    const book = campaign.books.find((b) => b.id === campaign.listId)!;
    return (
      <Campaigns
        rows={rows}
        overview={summary}
        business={pages[0].business}
        sender={campaign.sender}
        smartlead={{
          snapshot,
          retry: () => {
            setSnapshot(undefined);
            setRefresh((n) => n + 1);
          },
          actions: summary.setup?.canConnect
            ? {
                connect: (revision, key, emails) => inboxAPI.connectSmartlead(org, revision, key, emails),
                refresh: (revision) => inboxAPI.refreshSmartlead(org, revision),
                disconnect: (revision) => inboxAPI.disconnectSmartlead(org, revision),
              }
            : undefined,
        }}
        book={book}
        books={campaign.books}
        plans={campaign.plans}
        more={more}
        onBack={() => navigate(back)}
        onList={(id) => navigate(basePath(id) + '?view=campaigns')}
        onSave={(plan) => inboxAPI.savePlan(org, campaign.listId, plan)}
        onOpen={(row) =>
          navigate(back + '?view=communications', {
            state: row ? { campaignList: listId, campaignContact: row.id, loadedPages: pages.length } : null,
          })
        }
      />
    );
  }
  if (requested && !rows.some((row) => row.id === requested))
    return (
      <div className="p-6 space-y-4">
        {nav}
        <p role="status">{more ? 'Looking for the selected conversation…' : 'This contact is no longer in this list.'}</p>
        {more}
      </div>
    );
  return (
    <Inbox
      initialContact={requested}
      rows={rows}
      overview={summary}
      connections={{
        startReplies: () => inboxAPI.startReplies(org),
        disconnectReplies: () => inboxAPI.disconnectReplies(org),
        connectLine: (data) => inboxAPI.connectLine(org, data),
        findNumbers: (data) => inboxAPI.findNumbers(org, data),
        replyResult: params.get('replies'),
        clearResult: () => {
          const next = new URLSearchParams(params);
          next.delete('replies');
          setParams(next, { replace: true });
        },
      }}
      navigation={nav}
      business={[pages[0].business, pages[0].title].filter(Boolean).join(' · ')}
      more={more}
      onSave={(row, edit) => inboxAPI.manage(org, row.id, row.revision, edit)}
    />
  );
}

// Recheck access before reading even the list names. The server also enforces
// the private company pin, owner role and list membership on every save.
export function CampaignRoute({ org, listId, sender }: { org: string; listId?: string; sender: string }) {
  const [books, setBooks] = useState<Book[]>();
  const [plans, setPlans] = useState<Plan[]>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    let stop: (() => void) | undefined;
    const failure = () => {
      if (live) {
        setFailed(true);
        setBooks(undefined);
        setPlans(undefined);
      }
    };
    async function start() {
      const ok = await inboxAPI.available(org);
      if (!live) return;
      if (!ok) return failure();
      const choices = (await outreachAPI.lists(org)).filter((b) => !b.archived).map(({ id, title }) => ({ id, title }));
      if (!live) return;
      if (listId && !choices.some((b) => b.id === listId)) return failure();
      setBooks(choices);
      if (listId)
        stop = inboxAPI.plans(
          org,
          listId,
          (items) => {
            if (live) setPlans(items);
          },
          failure,
        );
    }
    void start().catch(failure);
    return () => {
      live = false;
      stop?.();
    };
  }, [org, listId, attempt]);
  if (failed)
    return (
      <div className="p-6 space-y-4">
        <Link to="/outreach">Back to Outreach</Link>
        <p role="alert">Campaigns could not open. Check the selected account and active list.</p>
        <button
          className="p-3 border rounded"
          onClick={() => {
            setFailed(false);
            setAttempt((a) => a + 1);
          }}
        >
          Try again
        </button>
      </div>
    );
  if (!books || (listId && !plans))
    return (
      <p role="status" className="p-6">
        Loading campaigns…
      </p>
    );
  if (!listId || !plans)
    return (
      <div className="wc-campaign wc-picker">
        <nav>
          <Link to="/outreach">← Outreach</Link>
          <Link className="wc-comms" to="/outreach?view=communications">
            Communications
          </Link>
        </nav>
        <h1>Campaigns</h1>
        <p>
          {books.length
            ? 'Choose an Outreach list to review its campaigns or start a draft.'
            : 'Save a list in Outreach to start a campaign.'}
        </p>
        {books.map((book) => (
          <Link key={book.id} className="wc-btn" to={basePath(book.id) + '?view=campaigns'}>
            {book.title} →
          </Link>
        ))}
      </div>
    );
  return <InboxView org={org} listId={listId} campaign={{ books, sender, listId, plans }} />;
}
