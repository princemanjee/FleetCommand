// What a line FleetCommand types on its own may not be typed into (task P30.SS2.SH5.T19). A typed line looks like the
// owner's own, and on 30 Dec an agent did a step the safety check had refused after one; Enter at a permission prompt
// can choose Yes. Asked by the shared send of terminal.ts. Standard library only.
import { closeSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { type HcClient, HcError } from "./client.ts";

/** Before a line to the First Mate or the Orchestrator whose last step was refused: they still get mail and wakes. */
export const AUTOMATIC_PREFIX =
  "Automatic line from FleetCommand, not from the owner; it approves nothing. ";

const LEAD_ROLES = new Set(["first-mate", "orchestrator"]);
/** Far enough up that a long answer does not push the refused step out. */
const READ_LINES = 200;
/** The end of a session file that is read. */
const SESSION_TAIL_BYTES = 512 * 1024;

export type HeldWhy = "refused" | "permission" | "unreadable";

export class HeldError extends HcError {
  readonly kind = "held_back";
  constructor(
    readonly why: HeldWhy,
    /** The words that say so: the refusal, or the prompt. */
    readonly said: string,
  ) {
    super(
      why === "refused"
        ? "not typed: the safety check refused its last step"
        : why === "permission"
          ? "not typed: it waits at a permission prompt"
          : "not typed: its screen cannot be read",
    );
  }
}

/** Claude Code's words for a refusal, at the start of a step's result: text that only quotes them is none. */
const REFUSAL =
  /^(?:error:\s*)?(?:permission for this (?:action|tool use) (?:was|has been) denied|(?:denied|blocked) by (?:the )?(?:claude code )?auto.?mode|auto mode (?:denied|blocked)|blocked by (?:fast )?classifier|the server-side auto mode classifier judged)/i;
/** The notice that stands alone, with no result line under a step. */
const NOTICE =
  /^\s*[•●⏺]\s*(?:blocked by auto mode:|denied by auto mode classifier)/i;
/** Under a step's `⎿` but not its result: a hint, or the to-do list. */
const NOT_A_RESULT = /⎿\s*(?:Tip:|[☐☒◼◻✔])/;
/** How a line FleetCommand typed itself begins: it lifts no refusal. */
const OWN_LINES =
  /^(?:Automatic line from FleetCommand|You are idle|New tasks? for you|Fleet wake|Message \d+ from|Your (?:claim|terminal)|Task \S+ \()/;

const PROMPT_ASKS =
  /\bDo you want\b|\bWould you like to\b|\bAllow [^?]{1,80}\?|\bRun anyway\?|\bApply this change\?/;
const PROMPT_ANSWER = /^[\s│]*(?:[❯›>●]\s*)?1\.\s+(?:Yes|Allow)\b/;
const EMPTY_INPUT = /^\s*[❯›>]\s*$/;

/** The permission prompt that waits on the screen, in one line. */
export function promptOn(screen: string): string | undefined {
  const lines = screen
    .split(/\r?\n/)
    .filter((l) => l.trim() !== "")
    .slice(-40);
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!PROMPT_ANSWER.test(lines[i] as string)) continue;
    // An input box below it: the question is old, or only quoted.
    if (lines.slice(i + 1).some((l) => EMPTY_INPUT.test(l))) return undefined;
    const from = Math.max(0, i - 30);
    const asks = lines.slice(from, i).findIndex((l) => PROMPT_ASKS.test(l));
    // The lines above the question name the step: without them two prompts read the same.
    return asks < 0
      ? undefined
      : lines
          .slice(Math.max(0, from + asks - 6))
          .join(" ")
          .replace(/\s+/g, " ");
  }
  return undefined;
}

/** The refusal of the last step the screen shows, unless a person typed after it and was answered. */
export function refusalOn(screen: string): string | undefined {
  const lines = screen.split(/\r?\n/);
  let at = lines.length - 1;
  let said: string | undefined;
  for (; at >= 0; at--) {
    const line = lines[at] as string;
    if (NOTICE.test(line)) {
      said = line.trim();
      break;
    }
    if (!line.includes("⎿") || NOT_A_RESULT.test(line)) continue;
    const rest = lines.slice(at + 1);
    const end = rest.findIndex((l) => l.trim() === "" || /^\s*[●⏺❯─]/.test(l));
    const result = [line, ...rest.slice(0, end < 0 ? 0 : end)]
      .join(" ")
      .replace(/^.*?⎿/, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!REFUSAL.test(result)) return undefined;
    said = result;
    break;
  }
  if (said === undefined) return undefined;
  const after = lines.slice(at + 1);
  const typed = after.findIndex((l) => {
    const words = /^\s*[❯>]\s+(\S.*)$/.exec(l)?.[1];
    return words !== undefined && !OWN_LINES.test(words);
  });
  return typed >= 0 && after.slice(typed + 1).some((l) => /^\s*[●⏺]/.test(l))
    ? undefined
    : said;
}

/** A step as Claude Code draws it: a dot, the tool, its arguments. */
const STEP_LINE = /^\s*[●⏺]\s*([A-Za-z_][\w:.-]*\(.*)$/;

/**
 * The step the screen's last refusal belongs to, as the tool and the first line of what it was given (clipped), or
 * undefined when the screen does not show it. The caller removes secrets.
 */
export function refusedStepOn(screen: string): string | undefined {
  const lines = screen.split(/\r?\n/);
  let at = -1;
  for (let i = lines.length - 1; i >= 0 && at < 0; i--) {
    const line = lines[i] as string;
    if (NOTICE.test(line)) at = i;
    else if (line.includes("⎿") && !NOT_A_RESULT.test(line)) {
      const result = line.replace(/^.*?⎿/, "").trim();
      if (REFUSAL.test(result)) at = i;
    }
  }
  for (let i = at - 1; i >= 0; i--) {
    const step = STEP_LINE.exec(lines[i] as string)?.[1];
    if (step === undefined) continue;
    const one = step.replace(/\s+/g, " ").trim();
    return one.length > 160 ? `${one.slice(0, 157)}...` : one;
  }
  return undefined;
}

type Part = {
  type?: string;
  text?: string;
  is_error?: boolean;
  content?: string | Part[];
  id?: string;
  tool_use_id?: string;
  name?: string;
  input?: Record<string, unknown>;
};
interface Entry {
  type?: string;
  isMeta?: boolean;
  isSidechain?: boolean;
  message?: { id?: string; content?: string | Part[] };
}

const partsOf = (content: string | Part[] | undefined): Part[] =>
  typeof content === "string"
    ? [{ type: "text", text: content }]
    : Array.isArray(content)
      ? content
      : [];

const textOf = (content: string | Part[] | undefined): string =>
  partsOf(content)
    .map((p) => p.text ?? "")
    .join(" ")
    .trim();

/** A tool call as the screen draws it: the tool and the first line of its command, path, pattern or description. */
function toolCall(p: Part): string {
  const input = p.input ?? {};
  const key = [
    "command",
    "file_path",
    "path",
    "pattern",
    "url",
    "description",
  ].find((k) => typeof input[k] === "string" && input[k] !== "");
  const first = key === undefined ? "" : String(input[key]).split(/\r?\n/)[0];
  const one = (first ?? "").trim();
  return `${p.name ?? "tool"}(${one.length > 160 ? `${one.slice(0, 157)}...` : one})`;
}

/** The end of the newest session file Claude Code keeps for work in `cwd`. */
function sessionTail(cwd: string, home?: string): string | undefined {
  try {
    const dir = join(
      home ?? process.env.HOME ?? homedir(),
      ".claude",
      "projects",
      cwd.replace(/[^A-Za-z0-9]/g, "-"),
    );
    const newest = readdirSync(dir)
      .filter((f) => f.endsWith(".jsonl"))
      .map((f) => ({ file: join(dir, f), at: statSync(join(dir, f)).mtimeMs }))
      .sort((a, b) => b.at - a.at)[0];
    if (newest === undefined) return undefined;
    const size = statSync(newest.file).size;
    const length = Math.min(size, SESSION_TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    const fd = openSync(newest.file, "r");
    try {
      readSync(fd, buffer, 0, length, size - length);
    } finally {
      closeSync(fd);
    }
    return buffer.toString("utf8");
  } catch {
    return undefined;
  }
}

/**
 * What the session file says of the last step run in `cwd`: `refused` holds its words until a later step, or until a
 * person typed and was answered. Undefined when there is no file to say.
 */
export function sessionRefusal(
  cwd: string,
  home?: string,
): { refused: string | undefined; step?: string } | undefined {
  const tail = sessionTail(cwd, home);
  if (tail === undefined) return undefined;
  let refused: string | undefined;
  /** The step the refused result answers: the tool_use with the id the result names. */
  let refusedStep: string | undefined;
  const calls = new Map<string, string>();
  let step: string | undefined;
  let typed = false;
  let seen = false;
  for (const line of tail.split("\n")) {
    let entry: Entry;
    try {
      entry = JSON.parse(line) as Entry;
    } catch {
      continue; // the cut first line, or one being written
    }
    if (entry.isSidechain === true || entry.isMeta === true) continue;
    const parts = partsOf(entry.message?.content);
    if (entry.type === "assistant") {
      seen = true;
      for (const p of parts)
        if (p.type === "tool_use" && p.id !== undefined)
          calls.set(p.id, toolCall(p));
      const id = entry.message?.id;
      // Steps run side by side share a message: their results do not overtake one another.
      if (parts.some((p) => p.type === "tool_use") && id !== step) {
        step = id;
        refused = undefined;
      }
      if (typed) refused = undefined;
    } else if (entry.type === "user") {
      seen = true;
      for (const p of parts)
        if (p.type === "tool_result") {
          const result = textOf(p.content);
          if (p.is_error === true && REFUSAL.test(result)) {
            refused = result;
            refusedStep =
              p.tool_use_id === undefined
                ? undefined
                : calls.get(p.tool_use_id);
            typed = false;
          }
        }
      if (parts.some((p) => p.type === "tool_result")) continue;
      const words = textOf(entry.message?.content);
      // A notice of the program's own starts with a tag or a bracket.
      if (words !== "" && !/^[<[]/.test(words) && !OWN_LINES.test(words))
        typed = true;
    }
  }
  if (!seen) return undefined;
  return refused !== undefined && refusedStep !== undefined
    ? { refused, step: refusedStep }
    : { refused };
}

export interface HeldTerminal {
  address: string;
  cwd?: string;
  labels?: Record<string, string>;
  status?: { state?: string; kind?: string | null; msg?: string } | null;
  /** The line to type wakes it after its usage limit's reset. */
  usageLimitOver?: boolean;
}

/** How far up the limit's menu is looked for, in filled lines. */
const MENU_LINES = 20;
const NUMBERED = /^[\s│]*([❯›>●]\s*)?(\d+)\.\s+\S/;
const MARKED = /^[\s│]*[❯›>●]\s*[^\s│]/;
/** A choice that can change a plan or cost money, or agrees to something. */
const SPENDS =
  /\b(?:upgrade|buy|purchase|pay|credit|extra|plan|switch|yes|allow)/i;
/** The same as a bare choice, of a menu that shows its selection by colour alone. */
const BARE_SPEND = /^[\s│]*(?:upgrade|buy|purchase|switch|add)\b/i;
/** The harness's own input line, which is no menu: the one between rules, or Codex's composer. */
const isInput = (above: string, line: string): boolean =>
  /─{10,}/.test(above) || /Ask Codex to do anything/.test(line);

type Detect = (line: string) => unknown;

/**
 * Whether Enter on this screen could do anything but wait. With a menu, the choice it would take (the marked one, else
 * choice 1 of the last menu) has to say wait or stop and nothing of `SPENDS`; with none, there is nothing to take.
 */
function enterMaySpend(screen: string, isNotice: Detect): boolean {
  const lines = screen
    .split(/\r?\n/)
    .filter((l) => l.trim() !== "")
    .slice(-MENU_LINES);
  const notice = lines.findIndex((l) => isNotice(l) !== null);
  const first = lines.reduce(
    (at, l, i) => (NUMBERED.exec(l)?.[2] === "1" ? i : at),
    -1,
  );
  const menu =
    first < 0 ? [] : lines.slice(first).filter((l) => NUMBERED.test(l));
  // Marks above the notice with no number are what was typed earlier, unless they name a spending choice.
  const marked = lines.filter(
    (l, i) =>
      MARKED.test(l) &&
      (NUMBERED.test(l) ||
        SPENDS.test(l) ||
        (notice >= 0 && i > notice && !isInput(lines[i - 1] ?? "", l))),
  );
  const taken =
    marked.length > 0 ? marked : menu.length > 0 ? [menu[0] as string] : [];
  if (taken.length === 0) return lines.some((l) => BARE_SPEND.test(l));
  return taken.some((l) => !/\b(?:wait|stop)\b/i.test(l) || SPENDS.test(l));
}

/** What the reset's line meets: the limit's text with nothing Enter could spend on, or a doubt. */
async function atLimit(
  screen: string,
  t: HeldTerminal,
): Promise<"clear" | "doubt" | "no limit"> {
  // Imported here: that module types through the send that asks this one.
  const { detectUsageLimit } = await import("../quota-continue.ts");
  const shipClass = t.labels?.["fleet.class"];
  const detect = (text: string) => detectUsageLimit(text, { shipClass });
  if (enterMaySpend(screen, detect)) return "doubt";
  return detect(screen) === null ? "no limit" : "clear";
}

/** Why nothing of FleetCommand's own may be typed into this terminal now; undefined when it may. */
export async function heldAt(
  client: Pick<HcClient, "call">,
  t: HeldTerminal,
): Promise<{ why: HeldWhy; said: string; step?: string } | undefined> {
  let screen: string;
  try {
    const read = await client.call("terminal.read", {
      terminal: t.address,
      lines: READ_LINES,
    });
    screen = read.text ?? "";
  } catch {
    screen = "";
  }
  const prompt = promptOn(screen);
  if (prompt !== undefined) return { why: "permission", said: prompt };
  // The core's word that it waits for a person holds whatever the screen says: a menu of its own reads like none.
  // Blocked or not: Enter at a menu that could upgrade or pay is never pressed.
  const limit =
    t.usageLimitOver === true ? await atLimit(screen, t) : undefined;
  if (
    limit === "doubt" ||
    (t.status?.state === "blocked" && limit !== "clear")
  ) {
    const tail = screen
      .split(/\r?\n/)
      .filter((l) => l.trim() !== "")
      .slice(-12);
    return {
      why: "permission",
      said: tail.join(" ").replace(/\s+/g, " ") || (t.status?.msg ?? "blocked"),
    };
  }
  if (screen.trim() === "") return { why: "unreadable", said: "" };
  // Only a Task's Commander works in a folder of its own, so only its newest session file is surely its own.
  const session =
    t.cwd !== undefined &&
    t.labels?.["fleet.task"] !== undefined &&
    (t.labels["fleet.class"] ?? "claude-code") === "claude-code"
      ? sessionRefusal(t.cwd)
      : undefined;
  const said = session === undefined ? refusalOn(screen) : session.refused;
  if (said === undefined) return undefined;
  // The step comes from where the refusal came from: the session file's own tool call, never the screen's other one.
  const step = session === undefined ? refusedStepOn(screen) : session.step;
  return step === undefined
    ? { why: "refused", said }
    : { why: "refused", said, step };
}

/**
 * The text to type for a line of `guard`'s; throws `HeldError` when none may be. A person's words still go after a
 * refusal, being the person's word on it, but never into a prompt.
 */
export async function textToType(
  client: Pick<HcClient, "call">,
  address: string,
  text: string,
  guard: "program" | "person",
  usageLimitOver?: boolean,
): Promise<string> {
  const info = await client
    .call("terminal.get", { terminal: address })
    .catch(() => undefined);
  const held = await heldAt(client, {
    address,
    cwd: info?.cwd,
    labels: info?.labels,
    status: info?.status,
    usageLimitOver,
  });
  if (held === undefined) return text;
  if (held.why === "refused") {
    if (guard === "person") return text;
    if (LEAD_ROLES.has(info?.labels?.["fleet.role"] ?? ""))
      return `${AUTOMATIC_PREFIX}${text}`;
  }
  throw new HeldError(held.why, held.said);
}
