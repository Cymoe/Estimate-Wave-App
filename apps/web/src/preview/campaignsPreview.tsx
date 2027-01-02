// No authenticated client, provider, cookies or browser persistence.
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../index.css';
import '../components/outreach/inbox.css';
import '../components/outreach/campaigns.css';
import '../components/outreach/smartlead.css';
import { Campaigns } from '../components/outreach/Campaigns';
import { type Plan, newPlan } from '../components/outreach/campaignPlan';
import { Inbox, type Thread, type Overview, type Edit } from '../components/outreach/Inbox';
import { centralDay } from '../../convex/lib/emailOutreach';
import { planFollowUp, requestsStop } from '../../convex/lib/inboxPlan';

const books = [
  { id: 'local', title: 'Midland property managers' },
  { id: 'commercial', title: 'Odessa office buildings' },
];
const snapshot = {
  revision: 1,
  connected: true,
  mailboxes: [
    { id: 1, email: 'sam@pecos.example', active: true, cap: 30 },
    { id: 2, email: 'team@pecos.example', active: true, cap: 30 },
    { id: 3, email: 'office@pecos.example', active: false, cap: 0 },
  ],
};
const openMailboxes = new URLSearchParams(window.location.search).get('panel') === 'smartlead';
const business = 'Pecos Lantern Property Care';
const sender = 'Sam';
const overview: Overview = { unmatched: [], more: false, capture: false, setup: { phone: 'off', gmail: 'off', canConnect: false } };
type Row = Omit<Thread, 'plan'> & { paused?: boolean; restricted?: boolean; done?: boolean; task?: string; due?: string };
const names = [
  ['Juniper Bend Management', 'Eva Soto'],
  ['Desert Elm Properties', 'Robin Taylor'],
  ['Cottonwood Leasing', 'Avery Chen'],
  ['Blue Arroyo Partners', 'Alex Parker'],
  ['Westline Realty', 'Lee Ray'],
  ['Mockingbird Offices', 'Jordan Park'],
  ['Saltbrush Commercial', 'Casey Day'],
];
function data(): Row[] {
  return names.map(([name, person], i) => ({
    id: String(i),
    name,
    person,
    revision: 0,
    phone: '+1432555010' + i,
    email: 'office' + i + '@example.test',
    truncated: false,
    paused: i === 4,
    context: i < 5 ? 'Midland · Commercial property management' : 'Odessa · Office properties',
    events: [
      {
        channel: 'email',
        direction: 'out',
        id: 'draft' + i,
        at: new Date(Date.now() - 86400000).toISOString(),
        status: 'Draft',
        draft: true,
        subject: 'Vendor requirements at ' + name,
        body:
          'Hello ' +
          person.split(' ')[0] +
          ',\n\nWho handles vendor registration for ' +
          name +
          '? We provide preventive maintenance, painting and drywall repair.\n\nThank you,\nSam',
      },
    ],
  }));
}
export function Demo() {
  const [book, setBook] = useState(books[0]);
  const [contacts, setContacts] = useState(data);
  const [plans, setPlans] = useState<Record<string, Plan[]>>({});
  const [open, setOpen] = useState<string | null>(null);
  const [reset, setReset] = useState(0);
  const rows = contacts
    .filter((c) => Number(c.id) < 5 === (book.id === 'local'))
    .map((c) => ({
      ...c,
      plan: planFollowUp({
        ...c,
        today: centralDay(Date.now()),
        business,
        sender,
        restricted: !!c.restricted,
        paused: !!c.paused,
        done: !!c.done,
      }),
    }));
  function update(id: string, edit: Edit) {
    setContacts((previous) =>
      previous.map((row) => {
        if (row.id !== id) return row;
        const next = { ...row, revision: row.revision + 1 };
        if (edit.kind === 'log' || edit.kind === 'draft') {
          const draft = edit.kind === 'draft',
            status = draft ? 'Draft' : edit.status;
          const inbound = status === 'Received' || status === 'Incoming call';
          next.events = row.events.concat({
            id: 'msg' + next.revision,
            at: new Date().toISOString(),
            channel: edit.channel,
            status,
            direction: inbound ? 'in' : edit.channel === 'note' ? 'internal' : 'out',
            body: edit.body,
            draft,
          });
          next.restricted = next.restricted || status === 'Do not contact' || (inbound && requestsStop(edit.body));
          next.done = false;
          next.task = undefined;
          next.due = undefined;
        } else if (edit.kind === 'remind') Object.assign(next, { task: edit.task, due: edit.due, paused: false, done: false });
        else if (edit.kind === 'pause' || edit.kind === 'resume') next.paused = edit.kind === 'pause';
        else if (edit.kind === 'complete' || edit.kind === 'reopen')
          Object.assign(next, { done: edit.kind === 'complete', paused: false, due: undefined, task: undefined });
        return next;
      }),
    );
  }
  const example: Plan = {
    ...newPlan(rows, []),
    id: 'sample',
    revision: 1,
    updatedAt: new Date().toISOString(),
    delivery: { revision: 1, mailboxIds: [1], start: 5, increase: 5, cap: 30 },
  };
  const list = plans[book.id] ?? [example];
  const replied = rows[0].events.some((e) => e.direction === 'in');
  return (
    <>
      <div id="demo-bar">
        <span>
          Sample only<span> · Changes reset on reload</span>
        </span>
        <button
          disabled={replied}
          onClick={() =>
            update(rows[0].id, {
              kind: 'log',
              channel: 'text',
              status: 'Received',
              body: 'Could you walk the vacant suite with me on Tuesday? Please bring your vendor paperwork.',
            })
          }
        >
          {replied ? 'Reply received' : 'Simulate reply'}
        </button>
        <button
          onClick={() => {
            setContacts(data());
            setPlans({});
            setOpen(null);
            setBook(books[0]);
            setReset((n) => n + 1);
          }}
        >
          Reset demo
        </button>
      </div>
      {open === null ? (
        <Campaigns
          key={book.id + reset}
          business={business}
          sender={sender}
          book={book}
          books={books}
          rows={rows}
          overview={overview}
          sample
          plans={list}
          smartlead={{ snapshot }}
          showMailboxes={openMailboxes && !reset && !plans[book.id] && book.id === books[0].id}
          onList={(id) => setBook(books.find((b) => b.id === id)!)}
          onOpen={(r) => setOpen(r?.id || '')}
          onSave={async (draft) => {
            const saved = {
              ...draft,
              id: draft.id || 'plan' + list.length,
              revision: draft.revision + 1,
              updatedAt: new Date().toISOString(),
            };
            setPlans({ ...plans, [book.id]: [saved, ...list.filter((p) => p.id !== saved.id)] });
            return saved;
          }}
        />
      ) : (
        <Inbox
          rows={rows}
          initialContact={open}
          business={business}
          overview={overview}
          navigation={
            <button style={{ color: '#92c2fd' }} onClick={() => setOpen(null)}>
              ← Campaigns
            </button>
          }
          onSave={async (r, edit) => update(r.id, edit)}
        />
      )}
    </>
  );
}
createRoot(document.getElementById('preview')!).render(<Demo />);
