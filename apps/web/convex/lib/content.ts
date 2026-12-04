// The Content tab's rules, kept apart from the database so they can be tested on their own: the starter ideas, how a
// script is asked for, and the checks a script must pass. The audience is painting company owners, not homeowners:
// numbers about our own ads may be said, but only numbers the app can back, and no promise of results.

/** The line every video ends with: how a viewer who wants help raises a hand. */
export const GROWTH_LINE = "If you run a painting company and want this done for you, DM me 'GROWTH'.";

export const SCRIPT_PARTS = ["HOOK", "SHOW", "SAY", "END"] as const;
export type ScriptParts = Record<(typeof SCRIPT_PARTS)[number], string>;

/** The tactics already done in the app, each with the facts it may use. Added once, on the owner's word. */
export const SEED_IDEAS: Array<{ title: string; notes: string }> = [
  {
    title: "How many ads to run in a town of 200,000",
    notes: "We run about 6 ads at $20 to $50 a day for a town of about 200,000. More ads than that split too little money between them for Meta to learn which one works.",
  },
  {
    title: "Our ad copy sounded like a robot",
    notes: "The first job site ads described the clip ('a painter sprays a cabinet door'). The fix: say what the work is (a lacquer finish), make one offer (a free quote), and never describe what the viewer can already see.",
  },
  {
    title: "Instagram's own buttons cover your ad's words",
    notes: "On tall Reels, Meta puts the page name at the top and its Get quote button at the bottom, right over our logo and captions. We moved everything into the clear middle, and every video is checked for it before it goes out.",
  },
  {
    title: "Stop uploading every ad twice",
    notes: "We were putting a square and a tall copy of each video in as two separate ads. Now one ad carries both sizes and Meta shows the right one in each place.",
  },
  {
    title: "Honest ads: no fake discounts, no 'limited time'",
    notes: "Our ads make no price, discount, guarantee or deadline. Real photos and clips of our own work, and a free quote as the only offer.",
  },
  {
    title: "Judge ads by cost per estimate, not cost per lead",
    notes: "A cheap lead that never books is worth nothing. For each ad we count what was spent, the leads, the estimates booked and the jobs sold.",
  },
  {
    title: "Answering every lead in minutes",
    notes: "An assistant writes back to each new lead within a couple of minutes, asks what they want painted and books the estimate visit. Film once it's live, with a real booking on screen.",
  },
  {
    title: "Finding investors who own 5+ properties",
    notes: "From the county tax roll, 178 companies own 5 or more properties. After the lookups, 95 of them had a phone or email; the rest didn't, so they get a letter instead.",
  },
  {
    title: "Setting up email on your own domain",
    notes: "Sending from our own domain took a few DNS records at the domain company; one wrong value kept it pending until it was fixed. Replies needed their own subdomain.",
  },
];

/** Which platform a pasted link is on, for the list. */
export function platformOf(url: string): string {
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return "Link";
  }
  if (/tiktok\.com$/.test(host)) return "TikTok";
  if (/instagram\.com$/.test(host)) return "Instagram";
  if (/(youtube\.com|youtu\.be)$/.test(host)) return "YouTube";
  if (/(facebook\.com|fb\.watch)$/.test(host)) return "Facebook";
  if (/(^|\.)(x\.com|twitter\.com)$/.test(host)) return "X";
  if (/linkedin\.com$/.test(host)) return "LinkedIn";
  return "Link";
}

/** The ads' own numbers, for a script to use: nothing else may be said as a number. */
export type AdNumbers = { running: number; spendCents: number; leads: number; estimates: number; jobs: number; jobCents: number };

const dollars = (cents: number) => `$${Math.round(cents / 100).toLocaleString("en-US")}`;

export function factsFrom(n: AdNumbers): string[] {
  const facts = [`Ads running now: ${n.running}`, `Spent on ads so far: ${dollars(n.spendCents)}`, `Leads from the ads: ${n.leads}`];
  if (n.leads > 0) facts.push(`Cost per lead: ${dollars(n.spendCents / n.leads)}`);
  facts.push(`Estimates booked from those leads: ${n.estimates}`);
  if (n.estimates > 0) facts.push(`Cost per estimate: ${dollars(n.spendCents / n.estimates)}`);
  facts.push(`Jobs sold from those leads: ${n.jobs}${n.jobs > 0 ? `, worth ${dollars(n.jobCents)}` : ""}`);
  return facts;
}

/** The system prompt and the one message that ask for a script. */
export function scriptPrompt(idea: { title: string; notes?: string }, facts: string[], example?: { hook: string; why?: string } | null, problems: string[] = []) {
  const system = [
    "You write short vertical videos (30 to 60 seconds, Reels, TikTok, Shorts) for the owner of GoodFit Painting, a painting company in Midland, Texas, who also runs ads and lead follow-up for other painting companies.",
    "The viewer is another painting company owner. The owner talks to camera like a tradesman, plainly, in first person, about what he actually did, and shows his screen or the job.",
    "Honesty rules: use only the numbers in the facts and notes given. Any number you would want but weren't given, write as a blank in square brackets, like [cost per lead]. Never promise results (no guarantees, no 'double your jobs', no '10x').",
    "No hype words, no emojis, no hashtags, no timings.",
    "Answer with exactly four lines and nothing else:",
    "HOOK: what he says in the first two seconds, one sentence that stops the scroll.",
    "SHOW: what is on screen while he talks.",
    "SAY: the body, three to five short sentences: the problem, what he did, the number, what's next.",
    `END: ${GROWTH_LINE}`,
  ].join("\n");
  const lines = [`The video: ${idea.title}`];
  if (idea.notes?.trim()) lines.push(`What happened (the facts to use): ${idea.notes.trim()}`);
  lines.push(`His ads' numbers today:\n${facts.map((f) => `- ${f}`).join("\n")}`);
  if (example) lines.push(`Copy the shape of this video that did well (its structure, not its words): hook "${example.hook}"${example.why ? `, which worked because ${example.why}` : ""}.`);
  if (problems.length) lines.push(`Your last draft had problems, fix them: ${problems.join("; ")}.`);
  return { system, messages: [{ role: "user", content: lines.join("\n\n") }] };
}

/** The four parts out of an answer, in order; missing parts are empty. */
export function partsOf(text: string): ScriptParts {
  const out: ScriptParts = { HOOK: "", SHOW: "", SAY: "", END: "" };
  for (const line of text.split("\n")) {
    const m = /^\s*\**\s*(HOOK|SHOW|SAY|END)\s*\**\s*:\s*(.*)$/i.exec(line);
    // "**HOOK:** text": the bold's closing stars land after the colon.
    if (m) out[m[1].toUpperCase() as keyof ScriptParts] = m[2].replace(/^\*+\s*/, "").trim();
  }
  return out;
}

/** The script as it is stored: the four parts, one per line. */
export const scriptText = (parts: ScriptParts) => SCRIPT_PARTS.map((p) => `${p}: ${parts[p]}`).join("\n");

const numbersIn = (text: string) =>
  (text.replace(/\[[^\]]*\]/g, " ").match(/\d[\d,]*(\.\d+)?/g) ?? []).map((n) => n.replace(/,/g, "").replace(/\.0+$/, ""));

const PROMISE = /guarantee|double your|triple your|\b\d+x\b|overnight success|risk[- ]free|you will get|you'll get \d/i;

/** What is wrong with a script: a missing part, a changed last line, a number nothing backs, a promise of results. */
export function scriptProblems(script: string, allowed: string[]): string[] {
  const parts = partsOf(script);
  const problems: string[] = [];
  for (const p of SCRIPT_PARTS) if (!parts[p]) problems.push(`no ${p} line`);
  if (parts.END && parts.END !== GROWTH_LINE) problems.push(`the END line must be exactly: ${GROWTH_LINE}`);
  const backed = new Set(numbersIn(allowed.join(" ")));
  // Counting words said as digits ("3 things") are fine; anything bigger must come from the facts.
  const unbacked = [...new Set(numbersIn(script))].filter((n) => !backed.has(n) && !(Number.isInteger(Number(n)) && Number(n) <= 10));
  if (unbacked.length) problems.push(`numbers the app can't back: ${unbacked.join(", ")} (use a [blank] instead)`);
  if (PROMISE.test(script)) problems.push("promises results");
  return problems;
}
