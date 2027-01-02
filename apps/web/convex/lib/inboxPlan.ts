// The agent evaluates saved evidence when the inbox opens or changes. A due
// date is for human review. This module cannot schedule or send a message.
import { centralDay, isAutoReply, replyText } from "./emailOutreach";

type Channel = "call" | "email" | "text";
type Event = {
  at: string;
  channel: Channel | "note";
  direction: "in" | "out" | "internal";
  status: string;
  body: string;
  subject?: string;
  draft?: boolean;
};

type Input = {
  today: string;
  name: string;
  sender: string;
  business: string;
  events: Event[];
  restricted: boolean;
  paused: boolean;
  done: boolean;
  due?: string;
  task?: string;
};

export type FollowUpPlan = {
  state: "review" | "due" | "planned" | "paused" | "blocked" | "done" | "new";
  title: string;
  reason: string;
  due?: string;
  suggestion?: string;
  channel?: Channel;
};

const label = (event: Event) =>
  event.status
    .trim()
    .toLowerCase()
    .replace(/[-_ ]+/g, " ");

/** Only inspect the incoming words, never our own footer or instructions in a draft. */
export function requestsStop(body: string): boolean {
  const text = replyText(body).replace(/’/g, "'").trim();
  const first = text
    .split("\n")[0]
    .replace(/[^a-z]+/gi, " ")
    .trim();
  return (
    /^(please )?(stop( ?all)?|unsubscribe( me)?|opt ?out|revoke|cancel|end|quit|remove me)( please)?$/i.test(first) ||
    /\b(?:do not|don't|never) (?:contact|call|text|e-?mail|message)\b|\bstop (?:contacting|calling|texting|messaging|e-?mailing|sending)\b|\b(?:remove (?:me|us) from|take (?:me|us) off)\b|\bno more (?:calls|texts|messages|e-?mails)\b/i.test(
      text,
    )
  );
}

function blocked(event: Event) {
  if (event.draft || event.channel === "note") return false;
  if (
    /^(stopped|stop|opted out|unsubscribed|do not (call|contact)|don['’]t call again|not interested|wrong number|blocked)$/.test(
      label(event),
    )
  )
    return true;
  return (
    event.direction === "in" && event.channel !== "call" && (requestsStop(event.body) || (event.subject && requestsStop(event.subject)))
  );
}

// Advance calendar dates, not 24 hours on the Chicago clock across a DST change.
function afterWeekdays(day: string, count: number) {
  const d = new Date(day + "T12:00:00Z");
  while (count > 0) {
    d.setUTCDate(d.getUTCDate() + 1);
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) count--;
  }
  return d.toISOString().slice(0, 10);
}

// Never copy incoming text or prospect details into a draft. The user reviews
// the wording in the conversation before deciding whether to save it.
function suggestion(message: string, { sender, business }: Input) {
  const signature = [sender, business]
    .map((s) => s.trim())
    .filter((s) => s && !/[:/@\n]|\.\w/.test(s))
    .join("\n");
  return { channel: "email" as const, suggestion: signature ? message + "\n\n" + signature : message };
}

function incoming(event: Event, input: Input, alreadyDrafted: boolean): FollowUpPlan {
  if (event.channel === "call") {
    const missed = /^(busy|no answer|missed( call)?|failed|canceled|voicemail)$/.test(label(event));
    return {
      state: "review",
      title: missed ? "Review the missed call" : "Review the incoming call",
      reason: "Check the call outcome and any voicemail before deciding on a callback.",
    };
  }
  const text = replyText(event.body);
  if (isAutoReply(event.subject) || isAutoReply(text) || isAutoReply(event.status)) {
    return { state: "review", title: "Check the automatic reply", reason: "Check the address or return date. No reply is suggested." };
  }
  if (
    /\b(pric(?:es?|ing)|quote|estimate|cost|rates?|bid|complaint|damage|insurance|w-?9|bank|payment|contract)\b/i.test(
      [event.subject, text].join(" "),
    )
  ) {
    return { state: "review", title: "Review the request yourself", reason: "Confirm the scope and details before responding." };
  }
  if (
    event.channel === "email" &&
    !alreadyDrafted &&
    /^(?:(?:can|could|would|will) you )?(?:please )?(?:send|share|provide|forward|email) (?:us |me )?(?:your |the )?(?:vendor|contractor|company) (?:info(?:rmation)?|packet|sheet|details|profile)\b/i.test(
      text,
    )
  ) {
    return {
      state: "review",
      title: "Review the vendor request",
      reason: "Check what they asked for before using this draft.",
      ...suggestion(
        "Thanks for asking about our services. We handle preventive maintenance, painting and drywall repair. Do you have a vendor application or checklist we should use?",
        input,
      ),
    };
  }
  return {
    state: "review",
    title: event.channel === "text" ? "Review the incoming text" : "Review the reply",
    reason: "Read the message and choose the next step. Automatic follow-up is on hold.",
  };
}

export function planFollowUp(input: Input): FollowUpPlan {
  const { today, events, due, task } = input;
  if (input.restricted || events.some(blocked)) {
    return { state: "blocked", title: "Do not contact", reason: "A restriction or a recorded outcome stops follow-up." };
  }
  if (input.paused) return { state: "paused", title: "Follow-up paused", reason: "Resume to review the next step." };
  if (input.done) return { state: "done", title: "Complete", reason: "No further action planned." };
  if (due || task) {
    return {
      state: !due || due <= today ? "due" : "planned",
      title: task || "Review this conversation",
      reason: "You set this reminder.",
      ...(due && { due }),
    };
  }

  // Never let a new note, a draft, or a pending delivery count as a real contact.
  const history = events.filter((e) => !e.draft && label(e) !== "draft" && e.channel !== "note");
  if (history.some((e) => !Number.isFinite(Date.parse(e.at)))) {
    return { state: "review", title: "Check the history", reason: "An activity date is missing or unclear." };
  }
  const latest = history.sort(
    (a, b) => Date.parse(b.at) - Date.parse(a.at) || Number(b.direction === "in") - Number(a.direction === "in"),
  )[0];
  const draft = events.find(
    (e) => e.channel !== "note" && (e.draft || label(e) === "draft") && (!latest || Date.parse(e.at) >= Date.parse(latest.at)),
  );
  if (latest?.direction === "in") return incoming(latest, input, !!draft);
  if (latest) {
    const status = label(latest);
    const attempt = latest.channel === "call" && /^(attempt(ed)?|no answer|busy|(left )?voicemail)$/.test(status);
    const sent = latest.channel !== "call" && /^(sent( from phone)?|delivered)$/.test(status);
    if (latest.direction !== "out" || (!attempt && !sent)) {
      return {
        state: "review",
        title: latest.channel === "call" ? "Review the call outcome" : "Check the message status",
        reason: "Confirm the next step before following up.",
      };
    }
    const day = /^\d{4}-\d{2}-\d{2}$/.test(latest.at) ? latest.at : centralDay(Date.parse(latest.at));
    const next = afterWeekdays(day, attempt && !status.includes("voicemail") ? 1 : 2);
    const suggestEmail = latest.channel === "email" && next <= today && !draft;
    return {
      state: next <= today ? "due" : "planned",
      due: next,
      ...(suggestEmail &&
        suggestion(
          "I’m following up on my earlier email. Are you the right person to ask about vendor approvals, or should I speak with someone else?",
          input,
        )),
      title: attempt ? "Review a callback" : "Check for a reply",
      reason: attempt ? "Check for a return call before trying again." : "Check for replies outside this inbox before following up.",
    };
  }

  if (draft && draft.channel !== "note") {
    return {
      state: "review",
      channel: draft.channel,
      title: "Review the saved draft",
      reason: "Check the recipient and wording. The draft has not been sent.",
    };
  }
  const who = [input.sender.trim(), input.business.trim()].filter(Boolean).join(" with ");
  const where = input.name.trim() ? ` at ${input.name.trim()}` : "";
  return {
    state: "new",
    channel: "call",
    title: "Prepare an introduction",
    reason: "Check the office number and vendor contact first.",
    ...(who && {
      suggestion: `Hi, this is ${who}. Who handles vendor approvals${where} for preventive maintenance, painting and drywall repair?`,
    }),
  };
}
