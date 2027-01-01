// The rules of the dialog that splits a ticket (task P33.SS1.SH2.T9): what it reads of the ticket, which new ticket each step,
// Target and file goes to, what keeps it from being saved, and the file for `fleetctl task split` (src/task-split.ts, whose head
// describes it). With an agent at work on the ticket (`agent` of the facts, as `task split --check` says it; task P33.SS1.SH2.T3)
// one of them stays with that agent (`stays` of the draft) and the save starts an agent for each other one. No gpui and no herdr import, so it loads in tests; ticketsplit.js draws it.
//
// How a description is read is that of src/proof.ts (judgedSteps) and src/clashes.ts (taskFiles, sameFiles), which the save uses:
// test/ticket-split-model.test.ts holds the copies here against them.
import { TITLE_MAX } from "./planedit.js";

const str = (x) => (x == null ? "" : String(x));
/** "1", "1 and 2", "1, 2 and 3". */
export const listed = (l) => (l.length < 2 ? str(l[0]) : `${l.slice(0, -1).join(", ")} and ${l[l.length - 1]}`);

// ------------------------------------------------------------ reading a description
/** Where the try-it part begins (its heading) and what it holds; null when there is none. */
function tryIt(desc) {
  const marks = [...desc.matchAll(/\btry it\b(?:\*\*)?[ \t]*[:.]/gi)];
  const m = marks[marks.length - 1] ?? /^#{1,6}[ \t]+try it\b/im.exec(desc);
  if (!m) return null;
  const rest = desc.slice(m.index + m[0].length);
  const end = rest.search(/\n#{1,6} |(?:^|\s)(?:Ticket|Spec|Acceptance|Done when):/);
  return { at: m.index, text: end < 0 ? rest : rest.slice(0, end), after: end < 0 ? "" : rest.slice(end) };
}
/** The try-it steps a ticket is judged by, { step, text }: those it was prepared with, else those of its details. */
export function judgedSteps(item) {
  if (item.prepared) return item.prepared.try.map((text, i) => ({ step: i + 1, text }));
  const s = tryIt(str(item.desc))?.text;
  if (!s || !s.trim()) return [];
  const masked = s.replace(/`[^`]*`/g, (x) => "`".repeat(x.length)); // numbers inside a command are no step marks
  const marks = [...masked.matchAll(/(?:^|\s)(?:\((\d{1,2})\)|(\d{1,2})[.)])(?=\s)/g)];
  if (!marks.length) return [{ step: 1, text: s }];
  return marks.map((m, i) => ({ step: Number(m[1] ?? m[2]), text: s.slice(m.index + m[0].length, marks[i + 1]?.index ?? s.length) }));
}
// A step without what follows the last one: the Files line and the line of an earlier split.
const stepText = (text) => (text.split(/\n(?=[ \t]*Files:)|\n\s*\n(?=Split from )/i)[0] ?? "").trim();

const FILES_LINE = /^[ \t]*files:[ \t]*(.*)$/im;
/** The files a description says the ticket changes; [] for `none`, undefined when it does not say. */
export function taskFiles(desc) {
  const text = FILES_LINE.exec(str(desc))?.[1]?.replaceAll("`", "").replace(/(?<=[^\s.,])\.(?:\s.*)?$/, "").trim();
  if (!text) return undefined;
  if (/^(none|no files?)\b/i.test(text)) return [];
  return text.split(",").map((s) => s.trim()).filter(Boolean);
}
const plain = (x) => str(x).replaceAll("\\", "/").trim().replace(/^(\.\/)+/, "").replace(/^\/+/, "").toLowerCase();
function pattern(g) {
  let out = "";
  for (let i = 0; i < g.length; i++) {
    if (g[i] === "*" && g[i + 1] === "*") { out += ".*"; i++; if (g[i + 1] === "/") { i++; out += "/?"; } }
    else if (g[i] === "*") out += "[^/]*";
    else if (g[i] === "?") out += "[^/]";
    else out += g[i].replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${out.replace(/\/+$/, "")}(/.*)?$`);
}
/** Whether two entries (a file, a folder or a pattern) name a file in common. */
export function sameFiles(x, y) {
  const a = plain(x), b = plain(y);
  if (!a || !b) return false;
  if (pattern(a).test(b) || pattern(b).test(a)) return true;
  if (!/[*?]/.test(a) || !/[*?]/.test(b)) return false;
  const fixed = (g) => { const i = g.search(/[*?[]/); return i < 0 ? g : g.slice(0, i); }, p = fixed(a), q = fixed(b);
  return (q !== "" && pattern(a).test(q)) || (p !== "" && pattern(b).test(p)) || p === "" || q === "" || p.startsWith(q) || q.startsWith(p);
}

/** All the dialog shows and needs of ticket `id`, from the plan's own items; null when it is not in the plan. */
export function factsOf(items, id, agent = null) {
  const item = items.find((x) => str(x.id) === id);
  if (!item) return null;
  const desc = str(item.desc), part = tryIt(desc);
  const rest = part ? `${desc.slice(0, part.at).replace(/#{1,6}[ \t]*$|\*\*$/, "")}\n${part.after}` : desc;
  const mine = items.filter((x) => x.level === "item" && x.parent === id), short = (x) => ({ id: x.id, title: x.title });
  const open = (x) => x.level === "task" && x.status !== "done";
  return {
    agent, item: { ...item, desc },
    details: rest.replace(FILES_LINE, "").replace(/\n{3,}/g, "\n\n").trim(),
    steps: judgedSteps({ ...item, desc }).map((s) => stepText(s.text)),
    files: taskFiles(desc),
    targets: mine.filter((x) => x.status !== "done").map(short), done: mine.filter((x) => x.status === "done").map(short),
    questions: items.filter((x) => x.hold && x.hold.origin === id && x.hold.state !== "answered").map(short),
    followers: items.filter((x) => open(x) && (x.after ?? []).includes(id)).map((x) => x.id),
    carried: items.filter((x) => open(x) && x.lands_with === id).map((x) => x.id),
  };
}

// ------------------------------------------------------------ the draft: what was typed and ticked
const wasOf = (item) => ({ title: str(item.title), desc: str(item.desc), status: str(item.status), ...(item.prepared ? { prepared: item.prepared.at } : {}) });
const ticket = () => ({ title: "", desc: "", steps: [], newSteps: "", files: [], more: "", targets: [], after: false });
/** Two empty tickets. `steps`: the original's as they were read, so that a later reading can be told from it. */
export const newDraft = (facts) => ({ was: wasOf(facts.item), steps: [...facts.steps], tickets: [ticket(), ticket()], none: { steps: [], targets: [] }, closeQuestions: false, stays: 0 });
export const addTicket = (d) => { d.tickets.push(ticket()); };
/** Takes ticket `k` away; its steps and Targets have no place then. Two always stay. */
export const dropTicket = (d, k) => {
  if (d.tickets.length < 3) return;
  d.tickets.splice(k, 1);
  if (staysAt(d) > k) d.stays--;
  else if (staysAt(d) === k) d.stays = 0;
};
/** The place of the ticket that stays with the agent at work; a draft from before has none marked, and it is the first. */
export const staysAt = (d) => d.stays ?? 0;
/** How many agents the save starts. */
export const agentsStarted = (d, facts) => (facts.agent ? d.tickets.length - 1 : 0);
/** Where a step or Target goes: the ticket's place in the list, "none" (not needed), or null. */
export function placeOf(d, key, x) {
  const k = d.tickets.findIndex((t) => t[key].includes(x));
  return k >= 0 ? k : d.none[key].includes(x) ? "none" : null;
}
/** A tick: `x` goes to ticket `k`, or is "none", and leaves where it was; ticked there already, it has no place again. */
export function put(d, key, x, k) {
  const had = placeOf(d, key, x);
  for (const t of [...d.tickets, d.none]) t[key] = t[key].filter((y) => y !== x);
  if (had === k) return;
  const to = k === "none" ? d.none : d.tickets[k];
  to[key] = [...to[key], x].sort((a, b) => (a < b ? -1 : 1));
}
export function tickFile(d, k, file) {
  const t = d.tickets[k];
  t.files = t.files.includes(file) ? t.files.filter((x) => x !== file) : [...t.files, file];
}
/** The files of a new ticket, ticked and typed; [] for "none", undefined when none is named. */
export function filesOf(t) {
  const typed = str(t.more).split(/[,\n]/).map((x) => x.trim().replaceAll("`", "")).filter(Boolean);
  if (!t.files.length && typed.length === 1 && /^(none|no files?)$/i.test(typed[0])) return [];
  const all = [...new Set([...t.files, ...typed])];
  return all.length ? all : undefined;
}
const newSteps = (t) => str(t.newSteps).split("\n").map((x) => x.trim()).filter(Boolean);
/** That ticket `k` shares a file with another, in words; "" when it shares none. */
export function sharedWith(d, k) {
  const mine = filesOf(d.tickets[k]) ?? [], out = [];
  d.tickets.forEach((t, i) => {
    if (i === k) return;
    const theirs = filesOf(t) ?? [], names = new Set();
    // Of a folder and a file in it the file is named, whichever ticket has it.
    for (const f of mine) for (const g of theirs) if (sameFiles(f, g)) names.add(g.length > f.length ? g : f);
    if (names.size) out.push(`Shares ${listed([...names])} with ticket ${i + 1}: the two will not run side by side.`);
  });
  return out.join(" ");
}

/** What is missing before it can be saved, one sentence each; empty when nothing is. */
export function problems(d, facts) {
  const out = [], some = (l, one, many) => (l.length === 1 ? one : many);
  const at = (f) => d.tickets.map((t, i) => (f(t) ? i + 1 : 0)).filter(Boolean);
  const bare = at((t) => !t.title.trim());
  if (bare.length) out.push(`${some(bare, "Ticket", "Tickets")} ${listed(bare)} ${some(bare, "has", "have")} no title.`);
  for (const k of at((t) => t.title.trim().length > TITLE_MAX)) out.push(`The title of ticket ${k} has ${d.tickets[k - 1].title.trim().length} characters; ${TITLE_MAX} is the most.`);
  for (const k of at((t) => taskFiles(t.desc) !== undefined)) out.push(`The details of ticket ${k} have a Files line: put the files under Files.`);
  for (const k of at((t) => judgedSteps({ desc: t.desc }).length > 0)) out.push(`The details of ticket ${k} have try-it steps: put them under Try it.`);
  const steps = facts.steps.map((_, i) => i + 1).filter((s) => placeOf(d, "steps", s) == null);
  if (steps.length) out.push(`${some(steps, "Step", "Steps")} ${listed(steps)} ${some(steps, "has", "have")} no ticket.`);
  const targets = facts.targets.map((x) => x.id).filter((x) => placeOf(d, "targets", x) == null);
  if (targets.length) out.push(`${some(targets, "Target", "Targets")} ${listed(targets)} ${some(targets, "has", "have")} no ticket.`);
  const asked = facts.questions.map((x) => x.id);
  if (asked.length && !d.closeQuestions && !facts.agent) out.push(`${listed(asked)} ${some(asked, "is an open question", "are open questions")} of this ticket: answer ${some(asked, "it, or tick that it is", "them, or tick that they are")} not needed.`);
  return out;
}
/** What becomes of the original and of what hangs on it, one sentence each. */
export function whatHappens(d, facts) {
  const { item: x, followers, carried } = facts, out = [], one = (l, a, b) => (l.length === 1 ? a : b);
  const a = facts.agent, n = agentsStarted(d, facts), k = staysAt(d) + 1;
  if (a) {
    out.push(`Its agent goes on with ticket ${k}, as ${x.id}: same branch, same isolated copy, nothing it did is lost. It is told what is not its own any more.`);
    out.push(`Its title and details become those of ticket ${k}; what it said before goes to its comments.`);
    out.push(`The save starts ${n === 1 ? "1 agent, for the other ticket" : `${n} agents, one for each other ticket`}${a.order.fresh ? "" : ", on a copy of its conversation"}${a.order.commit ? `, from commit ${a.order.commit.slice(0, 7)}` : ""}. One that has no room yet, or shares a file with a ticket at work, waits and says for what.`);
    if (facts.questions.length) out.push(`${listed(facts.questions.map((q) => q.id))} ${one(facts.questions, "stays an open question", "stay open questions")} of ${x.id}.`);
  } else {
    out.push("It keeps its id, details, comments and branch, and is closed as split.");
    if (x.started) out.push("If its branch or isolated copy holds work that is not merged, it stays open for that work alone, and its details go to its comments.");
  }
  if (x.status === "blocked") out.push(`It is blocked: ${str(x.blocked_reason) || "no reason was given"}. The new tickets are not.`);
  if (followers.length) out.push(`${listed(followers)} ${one(followers, "waits", "wait")} for ${a ? "all of them" : "the new tickets"} from then on.`);
  if (x.after?.length) out.push(`The new tickets wait for ${listed(x.after)}, as it does.`);
  if (carried.length && !a) out.push(`${listed(carried)} ${one(carried, "was", "were")} to land with it: say what carries ${one(carried, "it", "them")} then.`);
  if (x.authorized?.at && !x.authorized.off && !a) out.push("The word to start it is taken back; each new ticket is started by its own menu.");
  if (facts.done.length) out.push(`Its done ${one(facts.done, "Target stays", "Targets stay")} with it.`);
  const bare = d.tickets.map((t, i) => (filesOf(t) === undefined ? i + 1 : 0)).filter(Boolean);
  if (bare.length) out.push(`${one(bare, "Ticket", "Tickets")} ${listed(bare)} ${one(bare, "names", "name")} no files: the Director does not start a ticket without them.`);
  return out;
}
/** The file for `fleetctl task split`. What its agent's work lacks (`says`) was on the screen, so the file says it was read. */
export function fileOf(d, facts = null) {
  const agent = facts?.agent ?? null;
  return {
    was: d.was,
    tickets: d.tickets.map((t, k) => {
      const mine = Boolean(agent) && k === staysAt(d);
      const files = filesOf(t);
      return { title: t.title.trim(), desc: t.desc, steps: [...t.steps, ...newSteps(t)], ...(files === undefined ? {} : { files }), targets: t.targets, after_previous: t.after && !mine, ...(mine ? { stays: true } : {}) };
    }),
    not_needed: d.none,
    ...(d.closeQuestions && !agent ? { close_questions: true } : {}),
    ...(agent?.says?.length ? { start_as_said: true } : {}),
  };
}

/** What changed about the agent between two readings of it, in words; "" when nothing the owner has to see did. */
export function agentNews(was, now) {
  if (!was && !now) return "";
  if (!was) return "an agent is at work on it now, and goes on with one of the tickets";
  if (!now) return "no agent is at work on it any more";
  const fresh = now.says.filter((s) => !was.says.includes(s));
  return fresh.length ? "what the new agents start from is not the same" : "";
}

// ------------------------------------------------------------ the draft kept, and a ticket that changed meanwhile
/** The key it is kept under (drafts.js): the same after a restart. */
export const splitKey = (key, id) => `ticket-split|${key}|${id}`;
export const pack = (d) => JSON.stringify(d);
export function unpack(text) {
  try {
    const d = JSON.parse(text);
    return d?.was && Array.isArray(d.steps) && Array.isArray(d.tickets) && d.tickets.length > 1 && d.none ? d : null;
  } catch { return null; }
}
/** Whether nothing was typed or ticked. */
export const isEmpty = (d) => !d.closeQuestions && !d.none.steps.length && !d.none.targets.length && d.tickets.every((t) => pack(t) === pack(ticket()));
const STATUS = { backlog: "Backlog", todo: "To Do", doing: "In Progress", review: "Review", blocked: "Blocked", done: "Done" };
export const statusWord = (s) => STATUS[s] ?? str(s);
/** How the ticket differs from what it was when the draft was begun, in words. */
export function changes(d, facts) {
  const now = wasOf(facts.item), was = d.was;
  return [
    now.status === was.status ? "" : `it is ${statusWord(now.status)} now, and was ${statusWord(was.status)}`,
    now.title === was.title ? "" : "its title is another",
    now.desc === was.desc ? "" : "its details are others",
    now.prepared === was.prepared ? "" : "it was prepared anew",
  ].filter(Boolean);
}
/** The draft on the ticket as it is now: a step or Target that is still there stays where it was put. */
export function rebase(d, facts) {
  const to = new Map(), left = facts.steps.map((text, i) => ({ text, n: i + 1 }));
  d.steps.forEach((text, i) => { const j = left.findIndex((x) => x.text === text); if (j >= 0) to.set(i + 1, left.splice(j, 1)[0].n); });
  const open = new Set(facts.targets.map((x) => x.id));
  for (const t of [...d.tickets, d.none]) {
    t.steps = t.steps.map((s) => to.get(s)).filter(Boolean).sort((a, b) => a - b);
    t.targets = t.targets.filter((x) => open.has(x));
  }
  d.was = wasOf(facts.item);
  d.steps = [...facts.steps];
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./ticketsplitmodel.js";
import { registerMod } from "./modreg.js";
registerMod("ticketsplitmodel", SELF_MOD);
