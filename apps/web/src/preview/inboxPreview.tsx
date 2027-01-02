// A separate preview entry point. No app startup, authenticated clients, storage or delivery.
import { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../index.css';
import '../components/outreach/inbox.css';
import { Inbox, type Thread, type Overview, type Edit } from '../components/outreach/Inbox';
import { centralDay } from '../../convex/lib/emailOutreach';
import { planFollowUp, requestsStop } from '../../convex/lib/inboxPlan';

const business = 'Pecos Lantern Property Care';
type Entry = Thread['events'][number];
type Sample = Omit<Thread, 'plan'> & {
  restricted?: boolean;
  paused?: boolean;
  done?: boolean;
  due?: string;
  task?: string;
};
type Model = { contacts: Sample[]; overview: Overview };

// Sample office activity falls on weekdays, between 9 am and 4 pm Central.
function officeTime(offset: number, hour = 15, minute = 0) {
  const d = new Date(centralDay(Date.now()) + 'T12:00:00Z');
  while (offset) {
    d.setUTCDate(d.getUTCDate() + Math.sign(offset));
    if (![0, 6].includes(d.getUTCDay())) offset -= Math.sign(offset);
  }
  d.setUTCHours(hour, minute);
  return d.toISOString();
}

function sampleData(): Model {
  const sample = (
    id: string,
    name: string,
    person: string,
    context: string,
    events: Entry[],
    options: Partial<Sample> = {},
  ): Sample => ({
    id,
    name,
    person,
    context,
    revision: 0,
    truncated: false,
    events,
    phone: '+1432555010' + id,
    email: person.split(' ')[0].toLowerCase() + '@example.com',
    ...options,
  });
  return {
    contacts: [
      sample('1', 'Juniper Bend Management', 'Eva Soto', 'Midland · Office suites on Loop 250', [
        {
          id: 'intro',
          at: officeTime(-3),
          channel: 'email',
          direction: 'out',
          status: 'Sent',
          subject: 'Joining your vendor list',
          body: 'Hi Eva, who handles new vendors for painting and drywall repairs in your Midland offices?',
        },
        {
          id: 'call',
          at: officeTime(-2, 16, 10),
          channel: 'call',
          direction: 'out',
          status: 'Connected',
          body: 'Eva manages vendor approvals. She asked us to look at a suite between tenants.',
        },
        {
          id: 'note',
          at: officeTime(-2, 16, 16),
          channel: 'note',
          direction: 'internal',
          status: 'Note',
          body: 'Ask about building access and parking at the service entrance.',
        },
        {
          id: 'reply',
          at: officeTime(-1, 15, 15),
          channel: 'text',
          direction: 'in',
          status: 'Received',
          body: 'Could you email your vendor sheet? Suite 204 needs drywall patches and a repaint. Can you walk it with me next week?',
        },
        {
          id: 'draft',
          at: officeTime(-1, 15, 30),
          channel: 'email',
          direction: 'internal',
          status: 'Draft',
          draft: true,
          subject: 'Suite 204 walkthrough',
          body: 'Hi Eva, thanks for the details. Which mornings work for a walkthrough? Is there a vendor form you’d like us to include with our sheet?',
        },
      ]),
      sample('2', 'Copper Finch Offices', 'Jamie Bell', 'Odessa · Commercial offices', [
        {
          id: 'missed',
          at: officeTime(-3, 17),
          channel: 'call',
          direction: 'out',
          status: 'Voicemail',
          body: 'Left a message asking for the facilities coordinator.',
        },
      ]),
      sample(
        '3',
        'Bent Rail Partners',
        'Taylor Hart',
        'Midland · Medical offices',
        [
          {
            id: 'enroll',
            at: officeTime(-2, 21),
            channel: 'email',
            direction: 'in',
            status: 'Reply',
            body: 'Our vendor coordinator returns next week. Please check back with her then.',
          },
        ],
        { due: centralDay(Date.parse(officeTime(3))), task: 'Check back with the vendor coordinator' },
      ),
      sample('4', 'Blue Arroyo Retail', 'Priya Fox', 'Odessa · Retail plazas', []),
      sample(
        '5',
        'Canyon Quill Properties',
        'Owen Gray',
        'Midland · Mixed-use buildings',
        [
          {
            id: 'hold',
            at: officeTime(-5),
            channel: 'note',
            direction: 'internal',
            status: 'Note',
            body: 'Wait until the ownership transition is complete.',
          },
        ],
        { paused: true },
      ),
      sample(
        '6',
        'Mesa Elm Center',
        'Nora King',
        'Odessa · Business park',
        [{ id: 'stop', at: officeTime(-4), channel: 'text', direction: 'in', status: 'stopped', body: 'STOP' }],
        { restricted: true },
      ),
      sample(
        '7',
        'Saltbush Yard Offices',
        'Andi Lee',
        'Midland · Industrial suites',
        [
          {
            id: 'thanks',
            at: officeTime(-6),
            channel: 'email',
            direction: 'in',
            status: 'Reply',
            body: 'Thank you, we have everything for the vendor file.',
          },
        ],
        { done: true },
      ),
    ],
    overview: {
      number: '+14325550110',
      setup: { phone: 'connected', forwardTo: '+14325550120', gmail: 'connected', canConnect: false },
      mailbox: 'office@example.com',
      capture: false,
      more: false,
      unmatched: [
        {
          id: 'unknown',
          at: officeTime(-1, 20, 20),
          phone: '+14325550111',
          channel: 'text',
          status: 'received',
          body: 'Eva here. The entry for Suite 204 is on the east side.',
        },
      ],
    },
  };
}

function thread({ restricted = false, paused = false, done = false, due, task, ...row }: Sample): Thread {
  const plan = planFollowUp({ ...row, restricted, paused, done, due, task, today: centralDay(Date.now()), sender: 'Sam', business });
  return { ...row, plan };
}

function update(model: Model, row: Thread, edit: Edit): Model {
  const prior = model.contacts.find((c) => c.id === row.id);
  if (!prior || prior.revision !== row.revision) throw Error('This conversation changed. Review it again.');
  if (row.plan.state === 'blocked' && edit.kind !== 'log' && edit.kind !== 'link') throw Error('Follow-up is blocked.');
  let overview = model.overview;
  const next = { ...prior, revision: prior.revision + 1 };
  const review = { task: undefined, due: undefined, done: false };

  if (edit.kind === 'link') {
    const event = overview.unmatched.find((e) => e.id === edit.eventId);
    if (!event) throw Error('That item is unavailable.');
    overview = { ...overview, unmatched: overview.unmatched.filter((e) => e.id !== event.id) };
    next.events = [...prior.events, { ...event, direction: 'in' as const }].sort((a, b) => a.at.localeCompare(b.at));
    next.restricted ||= !!event.stop;
    Object.assign(next, review);
  } else if (edit.kind === 'log' || edit.kind === 'draft') {
    const { channel } = edit;
    const body = edit.body.trim();
    const draft = edit.kind === 'draft';
    const status = draft ? 'Draft' : edit.status;
    if (body.length > 4000 || (!body && (draft || channel !== 'call') && status !== 'Do not contact')) {
      throw Error('Enter up to 4,000 characters.');
    }
    const direction =
      draft || channel === 'note' ? 'internal' : ['Received', 'Incoming call', 'Do not contact'].includes(status) ? 'in' : 'out';
    next.events = [
      ...prior.events,
      { id: row.id + '-' + next.revision, at: new Date().toISOString(), body, direction, draft, channel, status },
    ];
    next.restricted ||= !draft && (status === 'Do not contact' || (status === 'Received' && requestsStop(body)));
    if (!draft && channel !== 'note') Object.assign(next, review);
  } else if (edit.kind === 'remind') {
    const task = edit.task.trim();
    const due = edit.due;
    if (
      !task ||
      task.length > 180 ||
      !/^\d{4}-\d\d-\d\d$/.test(due) ||
      !Number.isFinite(Date.parse(due)) ||
      new Date(due).toISOString().slice(0, 10) !== due ||
      due < centralDay(Date.now())
    )
      throw Error('Choose today or later and a short reminder.');
    Object.assign(next, { task, due, done: false, paused: false });
  } else if (edit.kind === 'pause' || edit.kind === 'resume') {
    next.paused = edit.kind === 'pause';
  } else {
    Object.assign(next, review, { done: edit.kind === 'complete', paused: false });
  }
  return { overview, contacts: model.contacts.map((c) => (c.id === next.id ? next : c)) };
}

export function Preview() {
  const [model, setModel] = useState(sampleData);
  const latest = useRef(model);
  const [reset, setReset] = useState(0);
  const [arrived, setArrived] = useState(false);
  const replace = (data: Model) => {
    latest.current = data;
    setModel(data);
  };
  return (
    <>
      <div id="preview-strip">
        <span>Sample only</span>
        <button
          type="button"
          disabled={arrived}
          onClick={() => {
            const current = latest.current;
            const selected = current.contacts[0];
            const incoming = ([
              ['call', 'Completed', 'Forwarded call · completed'],
              ['text', 'Received', 'The suite is open for a walk-through on Tuesday.'],
              ['email', 'Reply', 'Can you meet me at Suite 204 at 10 on Tuesday? I’ll bring the vendor forms.'],
            ] as const).map(([channel, status, body], i): Entry => ({
              channel, direction: 'in', id: 'received-' + i, status, body, at: new Date(Date.now() - 2 + i).toISOString(),
            }));
            replace({
              ...current,
              contacts: [
                { ...selected, revision: selected.revision + 1, events: selected.events.concat(incoming), done: false, due: undefined, task: undefined },
                ...current.contacts.slice(1),
              ],
            });
            setArrived(true);
            setReset((n) => n + 1);
          }}
        >
          {arrived ? 'Juniper updated' : 'Simulate replies'}
        </button>
        <button
          type="button"
          onClick={() => {
            replace(sampleData());
            setArrived(false);
            setReset((n) => n + 1);
          }}
        >
          Reset demo
        </button>
      </div>
      <Inbox
        key={reset}
        rows={model.contacts.map(thread)}
        overview={model.overview}
        business={business}
        onSave={async (row: Thread, edit: Edit) => replace(update(latest.current, row, edit))}
      />
    </>
  );
}

createRoot(document.getElementById('preview')!).render(<Preview />);
