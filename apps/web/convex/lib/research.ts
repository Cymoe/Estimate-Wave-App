// The research column: Claude reads the web about one property owner and
// answers a question in a few sentences, with where it read it. Nothing
// here touches the database or the wallet; the Node action runs it and
// outreach.ts charges an answer.
import { callClaude, type Block } from "./claude";
import { isCompanyName, type TraceInput } from "./skipTrace";

export type Research = { answer: string; sources: Array<{ title: string; url: string }>; found: boolean };

/** The question asked about a company the state records name no one for: the waterfall's last decision-maker step. */
export const WHO_RUNS_IT =
  "Who owns or runs this company? Name the owner, managing member, officer or registered agent only if a public record or the company's own site says so, and give the source.";

/** What the answer starts with when the web had nothing specific; the cell is then free. */
export const NOTHING = "NOTHING FOUND";

const SYSTEM = `You research property owners in Midland, Texas for a contractor who wants to reach them about work on their buildings. You are given one owner from the county appraisal roll (a person or a company, sometimes the person behind the company), their mailing address and the property they own, and a question. Search the web and answer the question in two to four plain sentences a contractor can read in a glance: what the owner is, what they do, and anything that bears on the question. Prefer specific, recent facts (a business at the address, a permit, a news item, a listing, a sale) over generalities. Name the owner's business if there is one.
If the web has nothing specific about this owner or property, answer with exactly "${NOTHING}" followed by one short sentence on what you checked. Never guess at a phone number or email, never describe a different person with the same name, and never repeat the roll's own facts as if they were findings.
When you found something, end with one line that starts "Sources:" followed by the full addresses of the pages your answer rests on, separated by spaces.`;

const str = (x: unknown): string | undefined => (typeof x === "string" && x.trim() ? x.trim() : undefined);

/** The owner and property as the question's subject. */
export function subject(input: TraceInput): string {
  // A realtor: the person is the row, from their license, and the company is the brokerage they work with.
  if (input.person?.source === "trec") {
    return [`Licensed real estate ${/broker/i.test(input.person.title ?? "") ? "broker" : "agent"} in ${input.mailing.city ?? "Midland"}, ${input.mailing.state ?? "TX"}: ${input.person.name}${input.person.title ? ` (${input.person.title})` : ""}`, input.company ? `Brokerage: ${input.company}` : ""].filter(Boolean).join("\n");
  }
  const lines = [
    input.company ? `Company owner on the roll: ${input.company}` : `Owner on the roll: ${input.name}`,
    input.person ? `Person behind the company (state records): ${input.person.name}${input.person.title ? `, ${input.person.title}` : ""}${input.person.address ? `, ${input.person.address}` : ""}` : "",
    input.property ? `Property: ${input.property.address}, ${input.property.city}, ${input.property.state}${input.property.zip ? ` ${input.property.zip}` : ""}` : "",
    input.mailing.address ? `Mailing address: ${[input.mailing.address, input.mailing.city, input.mailing.state, input.mailing.zip?.slice(0, 5)].filter(Boolean).join(", ")}` : "",
  ];
  return lines.filter(Boolean).join("\n");
}

/** Asks Claude, with web search, one question about one owner. */
export async function researchOwner(input: TraceInput, question: string, ask: typeof callClaude = callClaude): Promise<Research> {
  const { content } = await ask({
    max_tokens: 2048,
    output_config: { effort: "low" },
    system: [{ type: "text", text: SYSTEM, cache_control: { type: "ephemeral" } }],
    tools: [{ type: "web_search_20260209", name: "web_search", max_uses: 5 }],
    messages: [{ role: "user", content: `${subject(input)}\n\nQuestion: ${question}` }],
  });
  return readResearch(content);
}

/** The answer's text and every page it cited, from the response's blocks. */
export function readResearch(content: Block[]): Research {
  const parts: string[] = [];
  const sources = new Map<string, { title: string; url: string }>();
  for (const block of content) {
    if (block.type !== "text") continue;
    const text = str(block.text);
    if (text) parts.push(text);
    for (const c of Array.isArray(block.citations) ? (block.citations as Array<Record<string, unknown>>) : []) {
      const url = str(c.url);
      if (url && !sources.has(url)) sources.set(url, { title: str(c.title) ?? url.replace(/^https?:\/\//, "").slice(0, 60), url });
    }
  }
  let answer = parts.join(" ").replace(/\s+/g, " ").trim();
  // The pages it says it rests on ("Sources: https://…"): with web search that filters its results in code, the answer
  // can come back without citations on its sentences, so its own list (and any address in the text) is read too.
  const tail = answer.match(/\s*\bSources?:\s*((?:\S+\s*)+)$/i);
  if (tail && /https?:\/\//.test(tail[1])) answer = answer.slice(0, tail.index).trim();
  for (const url of (tail?.[0] ?? "").concat(" ", answer).match(/https?:\/\/[^\s)\]>,;"']+/g) ?? []) {
    const clean = url.replace(/[.,;:]+$/, "");
    if (!sources.has(clean)) sources.set(clean, { title: clean.replace(/^https?:\/\//, "").slice(0, 60), url: clean });
  }
  // Still none: the pages its searches brought back, which it read.
  if (sources.size === 0) {
    for (const block of content) {
      if (block.type !== "web_search_tool_result" || !Array.isArray(block.content)) continue;
      for (const r of block.content as Array<Record<string, unknown>>) {
        const url = str(r.url);
        if (url && !sources.has(url)) sources.set(url, { title: str(r.title) ?? url.replace(/^https?:\/\//, "").slice(0, 60), url });
      }
    }
  }
  return { answer, sources: [...sources.values()], found: answer.length > 0 && !answer.toUpperCase().startsWith(NOTHING) };
}

const NAME_SCHEMA = {
  type: "object",
  properties: { found: { type: "boolean" }, name: { type: "string" }, title: { type: "string" } },
  required: ["found", "name", "title"],
  additionalProperties: false,
};

const NAME_SYSTEM = `You read one research note about a company that owns property in Texas, and say who runs it. Return the one living person the note names as the company's owner, managing member, member, manager, officer, director or registered agent, but only when the note itself says which public record (a state filing, the appraisal district, a court or permit record) or the company's own website names them, or cites a page for it. If it names more than one, pick the most senior: an owner or managing member before an officer, an officer before a registered agent. If the note names nobody, names only a company or a registered-agent firm, only guesses ("may be", "likely", "possibly"), or names a person with no record or site behind it, answer found false with empty strings. Write the name the way a person writes it (First Last, with a middle initial if given) and the title in a few words.`;

/**
 * The person a "who runs this company" research answer names, for the Decision maker column: only when the answer
 * says which record or the company's own site names them (or cites a page for it); never a company, never a guess.
 */
export async function personFromResearch(
  company: string,
  answer: string,
  sources: Array<{ url: string }>,
  ask: typeof callClaude = callClaude,
  why: (reason: "no answer" | "nobody named" | "not a person") => void = () => {},
): Promise<{ name: string; title?: string } | undefined> {
  if (!answer.trim()) return void why("no answer");
  const { content } = await ask({
    max_tokens: 300,
    output_config: { effort: "low", format: { type: "json_schema", schema: NAME_SCHEMA } },
    system: NAME_SYSTEM,
    messages: [{ role: "user", content: `Company: ${company}\n\nResearch note: ${answer}\n\nPages the note cited: ${sources.map((s) => s.url).join(", ") || "none listed"}` }],
  });
  const text = content.find((b) => b.type === "text")?.text;
  let out: { found?: unknown; name?: unknown; title?: unknown };
  try {
    out = JSON.parse(typeof text === "string" ? text : "{}");
  } catch {
    return void why("nobody named");
  }
  const name = str(out.name)?.replace(/\s+/g, " ");
  if (out.found !== true || !name) return void why("nobody named");
  // A person: two words at least, and not a company's name ("CT Corporation System", "Smith Holdings LLC").
  if (name.split(" ").length < 2 || isCompanyName(name)) return void why("not a person");
  const title = str(out.title);
  return { name, ...(title ? { title } : {}) };
}
