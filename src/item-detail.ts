// What the plans page's detail view shows for a task or work item (task P10.SS1.SH1.T84): the machine, agent,
// inference tool (harness), models, tools, worktree and branch, start and finish, test results and tokens of the
// run, kept on the plan item as `detail` with `detail_sources` saying where each value came from.
//
// Values are recorded as the work runs: dispatch writes the agent, harness, worktree, branch, machine and start;
// the agent's `done` report writes the finish, tokens, models, tools and tests from its own chat transcript; a
// landing writes when it landed. Work done before recording began is filled by mining (`fleetctl plan mine`): the
// ledger's dispatch, report and merge records, and the agents' chat transcripts (Claude Code session logs under
// `~/.claude/projects`, on every machine). Mining only fills what is missing; it never replaces a recorded value.
// Standard library only.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import type { LedgerRecord } from "./ledger.ts";
import { joinPath, type Platform } from "./paths.ts";
import {
  findItem,
  type ItemDetailValue,
  PlanError,
  type PlanItem,
  type PlanOptions,
  updatePlan,
} from "./plan-store.ts";
import { type TaskTokens, TOKENS_SOURCE, taskTokens } from "./token-views.ts";

/** The source of a value written by fleetctl as the work ran. */
export const RECORDED = "recorded";

/** Values found for an item and, by the same key, where each came from. */
export interface Found {
  values: Record<string, ItemDetailValue>;
  sources: Record<string, string>;
}
export const emptyFound = (): Found => ({ values: {}, sources: {} });

function put(
  f: Found,
  key: string,
  value: ItemDetailValue | undefined,
  source: string,
): void {
  if (
    value === undefined ||
    value === "" ||
    (Array.isArray(value) && value.length === 0)
  )
    return;
  f.values[key] = value;
  f.sources[key] = source;
}

/** `b` over `a`, key by key (b wins where both have a value). */
export function overlay(a: Found, b: Found): Found {
  return {
    values: { ...a.values, ...b.values },
    sources: { ...a.sources, ...b.sources },
  };
}

/** What a harness (ship class, or route) is called on the screen. */
const HARNESS_NAMES: Record<string, string> = {
  "claude-code": "Claude Code",
  claude: "Claude Code",
  antigravity: "Antigravity",
  agy: "Antigravity",
  codex: "Codex",
  opencode: "OpenCode",
  omniroute: "OmniRoute",
  perplexity: "Perplexity",
  gemini: "Gemini CLI",
};
/** The inference tool's name for a ship class, with the route it went through (`OpenCode via OmniRoute`). */
export function harnessName(
  shipClass: string | undefined,
  route?: string,
): string | undefined {
  if (shipClass === undefined || shipClass === "") return undefined;
  const base = HARNESS_NAMES[shipClass.toLowerCase()] ?? shipClass;
  const via = route ? (HARNESS_NAMES[route.toLowerCase()] ?? route) : undefined;
  return via && via !== base ? `${base} via ${via}` : base;
}

// ---------------------------------------------------------------- the ledger

const str = (v: unknown): string | undefined =>
  typeof v === "string" && v !== "" ? v : undefined;

/** A route's provider from a model name such as `omniroute/<model>` or `starfleet/omlx/<model>`. */
function routeOf(model: string | undefined): string | undefined {
  if (!model?.includes("/")) return undefined;
  const parts = model.split("/");
  return parts[0] === "starfleet" ? parts[1] : parts[0];
}

/** The values a `ship.dispatch` record gives: agent, harness, worktree, branch, start, model and machine. */
export function fromDispatch(
  rec: LedgerRecord,
  machine?: string,
  source = `ledger:${rec.id}`,
): Found {
  const d = rec.data ?? {};
  const f = emptyFound();
  const model = str(d.model);
  put(f, "agent", str(d.name), source);
  put(f, "agent_class", str(d.class), source);
  put(
    f,
    "harness",
    harnessName(str(d.class), str(d.route) ?? routeOf(model)),
    source,
  );
  put(f, "worktree", str(d.berth), source);
  put(f, "branch", str(d.branch), source);
  put(f, "started", rec.ts, source);
  put(f, "models", model ? [model] : undefined, source);
  put(f, "machine", str(d.machine) ?? machine, source);
  put(f, "terminal", str(d.terminal), source);
  // The agent template the Commander was built from (task P23.SS1.SH1.T5).
  put(f, "template", str(d.template), source);
  return f;
}

/** "3427 pass, 0 fail" and the like in a line of text, as one short result; undefined when none. */
export function testResultIn(text: string): string | undefined {
  const pass = /(\d[\d,]*)\s+pass(?:ed|ing)?\b/i.exec(text);
  const fail = /(\d[\d,]*)\s+fail(?:ed|ing|ures?)?\b/i.exec(text);
  if (!pass && !fail) return undefined;
  const n = (m: RegExpExecArray | null) =>
    m ? Number((m[1] as string).replace(/,/g, "")) : 0;
  return `${n(pass)} pass, ${n(fail)} fail`;
}

const forTask = (rec: LedgerRecord, task: string): boolean => {
  const d = rec.data ?? {};
  if (d.task === task) return true;
  return (
    rec.kind === "ship.report" &&
    typeof rec.actor === "string" &&
    rec.actor.toLowerCase() === `cmd-${task}`.toLowerCase()
  );
};

/**
 * The token fields of a Task that has `usage.tokens` records, each sourced `ledger:usage.tokens` (task
 * P20.SS2.SH1.T2, ADR 0009). Empty for a Task with none: its tokens then come from the transcripts as before.
 */
export function fromTokenRecords(task: string, records: LedgerRecord[]): Found {
  return fromTaskTokens(taskTokens(records, task));
}

/** The same fields from a Task's already-summed totals. */
export function fromTaskTokens(t: TaskTokens | undefined): Found {
  const f = emptyFound();
  if (t === undefined || t.total === 0) return f;
  put(f, "tokens", t.total, TOKENS_SOURCE);
  put(f, "tokens_input", t.input, TOKENS_SOURCE);
  put(f, "tokens_output", t.output, TOKENS_SOURCE);
  put(f, "tokens_cache_read", t.cached, TOKENS_SOURCE);
  put(f, "tokens_cache_write", t.cacheWrite, TOKENS_SOURCE);
  put(f, "replies", t.turns, TOKENS_SOURCE);
  return f;
}

/**
 * What the ledger says about a task's runs: the first dispatch's start, the last dispatch's agent, harness, worktree
 * and branch, the done report's time and test result, the landing's time, the merge commit and landing checks.
 */
export function fromLedger(
  task: string,
  records: LedgerRecord[],
  machine?: string,
): Found {
  const mine = records.filter((r) => forTask(r, task));
  let f = emptyFound();
  const dispatches = mine.filter((r) => r.kind === "ship.dispatch");
  const first = dispatches[0];
  const last = dispatches[dispatches.length - 1];
  if (last) f = overlay(f, fromDispatch(last, machine));
  if (first) put(f, "started", first.ts, `ledger:${first.id}`);
  put(
    f,
    "runs",
    dispatches.length > 1 ? dispatches.length : undefined,
    `ledger:${last?.id}`,
  );
  const models = [
    ...new Set(
      dispatches
        .map((r) => str(r.data?.model))
        .filter((m): m is string => m !== undefined),
    ),
  ];
  if (models.length) put(f, "models", models, `ledger:${last?.id}`);
  const done = mine
    .filter((r) => r.kind === "ship.report" && r.data?.state === "done")
    .pop();
  if (done) {
    put(f, "finished", done.ts, `ledger:${done.id}`);
    const line = str(done.data?.line) ?? "";
    const t = testResultIn(line);
    if (t)
      put(f, "tests", [`${t} (from the done report)`], `ledger:${done.id}`);
    put(f, "outcome", line, `ledger:${done.id}`);
  }
  f = overlay(f, fromTokenRecords(task, records));
  const landed = mine
    .filter((r) => r.kind === "land.landed" || r.kind === "ship.merge")
    .pop();
  if (landed) {
    put(f, "landed", landed.ts, `ledger:${landed.id}`);
    put(f, "merge_commit", str(landed.data?.to), `ledger:${landed.id}`);
  }
  const steps = mine.filter(
    (r) =>
      r.kind === "land.step" &&
      typeof r.data?.step === "string" &&
      (r.data.step as string).startsWith("after:"),
  );
  if (steps.length) {
    const lastBy = new Map<string, LedgerRecord>();
    for (const s of steps) lastBy.set(s.data?.step as string, s);
    const lines = [...lastBy.values()].map(
      (s) =>
        `${s.data?.ok === true ? "pass" : "fail"}: ${String(s.data?.detail ?? s.data?.step).slice(0, 160)}`,
    );
    put(f, "landing_checks", lines, `ledger:${steps[steps.length - 1]?.id}`);
  }
  return f;
}

// ---------------------------------------------------------------- chat transcripts

/** Claude Code's folder name for a working folder: every character but a letter or digit becomes `-`. */
export function transcriptDirName(folder: string): string {
  return folder.replace(/[^A-Za-z0-9]/g, "-");
}

/** Every Claude Code transcript (`*.jsonl`, sub-agents' too) under one project folder, oldest first. */
export function transcriptFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string, depth: number) => {
    let names: string[];
    try {
      names = readdirSync(d);
    } catch {
      return;
    }
    for (const n of names) {
      const p = `${d}/${n}`;
      let st: ReturnType<typeof statSync>;
      try {
        st = statSync(p);
      } catch {
        continue;
      }
      if (st.isDirectory() && depth < 3) walk(p, depth + 1);
      else if (st.isFile() && n.endsWith(".jsonl")) out.push(p);
    }
  };
  walk(dir, 0);
  return out.sort((a, b) => statSync(a).mtimeMs - statSync(b).mtimeMs);
}

/** The project folder of `folder` under a Claude Code `projects` folder; the name is compared without case. */
export function findTranscriptDir(
  projectsDir: string,
  folder: string,
): string | undefined {
  const want = transcriptDirName(folder).toLowerCase();
  let names: string[];
  try {
    names = readdirSync(projectsDir);
  } catch {
    return undefined;
  }
  const hit = names.find((n) => n.toLowerCase() === want);
  return hit === undefined ? undefined : `${projectsDir}/${hit}`;
}

const TEST_COMMAND =
  /\b(bun run (check|test|typecheck)|bun test|npm (run )?test|pnpm test|yarn test|pytest|cargo test|go test)\b/;

interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

/**
 * What a set of Claude Code transcripts says about the run: models, tokens (each reply counted once, by its message
 * id), tools by use, the first and last times, and the last test command's pass and fail counts.
 */
export function fromTranscripts(
  files: { path: string; text: string }[],
  machine?: string,
): Found {
  const f = emptyFound();
  const usage = new Map<string, Usage>();
  const models = new Map<string, string>();
  const tools = new Map<string, number>();
  const testCalls = new Map<string, string>();
  let firstTs: string | undefined;
  let firstSrc = "";
  let lastTs: string | undefined;
  let lastSrc = "";
  let tests: { line: string; src: string; ts: string } | undefined;
  let version: string | undefined;
  for (const { path, text } of files) {
    const lines = text.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i] as string;
      if (l === "" || l[0] !== "{") continue;
      let o: Record<string, unknown>;
      try {
        o = JSON.parse(l);
      } catch {
        continue;
      }
      const src = `transcript:${path}#${i + 1}`;
      const ts = str(o.timestamp);
      if (ts && (o.type === "user" || o.type === "assistant")) {
        if (firstTs === undefined || ts < firstTs)
          [firstTs, firstSrc] = [ts, src];
        if (lastTs === undefined || ts > lastTs) [lastTs, lastSrc] = [ts, src];
      }
      if (str(o.version)) version = o.version as string;
      const m = o.message as Record<string, unknown> | undefined;
      if (!m || typeof m !== "object") continue;
      const content = Array.isArray(m.content)
        ? (m.content as Record<string, unknown>[])
        : [];
      if (o.type === "assistant") {
        const model = str(m.model);
        if (model && model !== "<synthetic>" && !models.has(model))
          models.set(model, src);
        const u = m.usage as Record<string, unknown> | undefined;
        const id = str(m.id) ?? src;
        if (u && typeof u === "object")
          usage.set(id, {
            input: Number(u.input_tokens) || 0,
            output: Number(u.output_tokens) || 0,
            cacheRead: Number(u.cache_read_input_tokens) || 0,
            cacheWrite: Number(u.cache_creation_input_tokens) || 0,
          });
        for (const c of content) {
          if (c?.type !== "tool_use") continue;
          const name = str(c.name);
          if (name) tools.set(name, (tools.get(name) ?? 0) + 1);
          const cmd = str(
            (c.input as Record<string, unknown> | undefined)?.command,
          );
          if (cmd && TEST_COMMAND.test(cmd) && str(c.id))
            testCalls.set(
              c.id as string,
              (TEST_COMMAND.exec(cmd) as RegExpExecArray)[0],
            );
        }
      } else if (o.type === "user") {
        for (const c of content) {
          if (c?.type !== "tool_result") continue;
          const cmd = testCalls.get(String(c.tool_use_id));
          if (!cmd) continue;
          const body =
            typeof c.content === "string"
              ? c.content
              : Array.isArray(c.content)
                ? (c.content as { text?: string }[])
                    .map((x) => x?.text ?? "")
                    .join("\n")
                : "";
          const r = testResultIn(body);
          if (r) tests = { line: `${cmd}: ${r}`, src, ts: ts ?? "" };
        }
      }
    }
  }
  const any = firstTs !== undefined || usage.size > 0;
  if (!any) return f;
  const fileSrc = `transcript:${files.map((x) => x.path).join(",")}`.slice(
    0,
    900,
  );
  put(f, "harness", "Claude Code", firstSrc || fileSrc);
  if (version) put(f, "harness_version", version, firstSrc || fileSrc);
  put(f, "models", [...models.keys()], [...models.values()][0] ?? fileSrc);
  if (usage.size) {
    const t = [...usage.values()].reduce(
      (a, b) => ({
        input: a.input + b.input,
        output: a.output + b.output,
        cacheRead: a.cacheRead + b.cacheRead,
        cacheWrite: a.cacheWrite + b.cacheWrite,
      }),
      { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    );
    put(f, "tokens", t.input + t.output + t.cacheRead + t.cacheWrite, fileSrc);
    put(f, "tokens_input", t.input, fileSrc);
    put(f, "tokens_output", t.output, fileSrc);
    put(f, "tokens_cache_read", t.cacheRead, fileSrc);
    put(f, "tokens_cache_write", t.cacheWrite, fileSrc);
    put(f, "replies", usage.size, fileSrc);
  }
  const byUse = [...tools.entries()].sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
  );
  put(
    f,
    "tools",
    byUse.map(([n, c]) => `${n} (${c})`),
    fileSrc,
  );
  if (firstTs) put(f, "started", firstTs, firstSrc);
  if (lastTs) put(f, "last_activity", lastTs, lastSrc);
  if (tests) put(f, "tests", [tests.line], tests.src);
  if (machine) put(f, "machine", machine, fileSrc);
  return f;
}

// ---------------------------------------------------------------- Antigravity transcripts

/**
 * What Antigravity transcripts say about a run (`brain/<conversation>/.system_generated/logs/transcript_full.jsonl`
 * under its home, such as `~/.gemini/antigravity-cli`): one JSON line per step, a model step carrying `model`,
 * `input_tokens`, `cache_read_tokens`, `output_tokens` and `tool_calls`, every step its `created_at`.
 */
export function fromAntigravity(
  files: { path: string; text: string }[],
  machine?: string,
): Found {
  const f = emptyFound();
  const models = new Map<string, string>();
  const tools = new Map<string, number>();
  const t = { input: 0, output: 0, cacheRead: 0, steps: 0 };
  let firstTs: string | undefined;
  let firstSrc = "";
  let lastTs: string | undefined;
  let lastSrc = "";
  let pendingTest: string | undefined;
  let tests: { line: string; src: string } | undefined;
  for (const { path, text } of files) {
    const lines = text.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i] as string;
      if (l === "" || l[0] !== "{") continue;
      let o: Record<string, unknown>;
      try {
        o = JSON.parse(l);
      } catch {
        continue;
      }
      const src = `transcript:${path}#${i + 1}`;
      const ts = str(o.created_at);
      if (ts) {
        if (firstTs === undefined || ts < firstTs)
          [firstTs, firstSrc] = [ts, src];
        if (lastTs === undefined || ts > lastTs) [lastTs, lastSrc] = [ts, src];
      }
      const model = str(o.model);
      if (model) {
        if (!models.has(model)) models.set(model, src);
        t.input += Number(o.input_tokens) || 0;
        t.output += Number(o.output_tokens) || 0;
        t.cacheRead += Number(o.cache_read_tokens) || 0;
        t.steps++;
      }
      for (const c of Array.isArray(o.tool_calls)
        ? (o.tool_calls as Record<string, unknown>[])
        : []) {
        const name = str(c?.name);
        if (name) tools.set(name, (tools.get(name) ?? 0) + 1);
        const args = (c?.args ?? {}) as Record<string, unknown>;
        const cmd = str(args.CommandLine) ?? str(args.command);
        const m = cmd ? TEST_COMMAND.exec(cmd) : null;
        if (m) pendingTest = m[0];
      }
      if (!model && pendingTest && typeof o.content === "string") {
        const r = testResultIn(o.content);
        if (r) {
          tests = { line: `${pendingTest}: ${r}`, src };
          pendingTest = undefined;
        }
      }
    }
  }
  if (firstTs === undefined && t.steps === 0) return f;
  const fileSrc = `transcript:${files.map((x) => x.path).join(",")}`.slice(
    0,
    900,
  );
  put(f, "harness", "Antigravity", firstSrc || fileSrc);
  put(f, "models", [...models.keys()], [...models.values()][0] ?? fileSrc);
  if (t.steps) {
    put(f, "tokens", t.input + t.output + t.cacheRead, fileSrc);
    put(f, "tokens_input", t.input, fileSrc);
    put(f, "tokens_output", t.output, fileSrc);
    put(f, "tokens_cache_read", t.cacheRead, fileSrc);
    put(f, "replies", t.steps, fileSrc);
  }
  const byUse = [...tools.entries()].sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
  );
  put(
    f,
    "tools",
    byUse.map(([n, c]) => `${n} (${c})`),
    fileSrc,
  );
  if (firstTs) put(f, "started", firstTs, firstSrc);
  if (lastTs) put(f, "last_activity", lastTs, lastSrc);
  if (tests) put(f, "tests", [tests.line], tests.src);
  if (machine) put(f, "machine", machine, fileSrc);
  return f;
}

/** Whether a folder is an Antigravity home (it holds `brain/`). */
export const isAntigravityHome = (dir: string): boolean =>
  existsSync(`${dir}/brain`);

/**
 * The Antigravity conversations under a home, by the task their first step's Commander's brief names
 * ("Commander's brief: <task> (build)"); each conversation's `transcript_full.jsonl`.
 */
export function antigravityIndex(home: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  let names: string[];
  try {
    names = readdirSync(`${home}/brain`);
  } catch {
    return out;
  }
  for (const n of names) {
    const file = `${home}/brain/${n}/.system_generated/logs/transcript_full.jsonl`;
    if (!existsSync(file)) continue;
    let head = "";
    try {
      const fd = readFileSync(file, "utf8");
      head = fd.slice(0, 4000);
    } catch {
      continue;
    }
    const m = /Commander's brief: (\S+)/.exec(head);
    if (!m) continue;
    const task = m[1] as string;
    (out.get(task) ?? (out.set(task, []).get(task) as string[])).push(file);
  }
  return out;
}

/** Read the transcripts of a working folder under one `projects` folder; empty when there are none. */
export function transcriptsOf(
  projectsDir: string,
  folder: string,
  machine?: string,
): Found {
  const dir = findTranscriptDir(projectsDir, folder);
  if (dir === undefined) return emptyFound();
  const files = transcriptFiles(dir).map((path) => {
    try {
      return { path, text: readFileSync(path, "utf8") };
    } catch {
      return { path, text: "" };
    }
  });
  return fromTranscripts(files, machine);
}

/** The Claude Code `projects` folder on this machine. */
export const defaultProjectsDir = (): string =>
  joinPath(
    { platform: process.platform as Platform },
    homedir(),
    ".claude",
    "projects",
  );

/**
 * What a `done` report records: its time and outcome, and from the agent's own transcript (when one is found) the
 * tokens, models, tools and last test result. The start stays the dispatch's.
 */
export function finishedRun(
  rec: LedgerRecord,
  transcript?: { dir: string; folder: string; machine?: string },
  /** The ledger's records: a Task with `usage.tokens` records takes its token fields from them, not the transcript. */
  records?: LedgerRecord[],
): Found {
  const f = emptyFound();
  const src = `ledger:${rec.id}`;
  put(f, "finished", rec.ts, src);
  const line = str(rec.data?.line) ?? "";
  put(f, "outcome", line, src);
  const t = testResultIn(line);
  if (t) put(f, "tests", [`${t} (from the done report)`], src);
  const task = str(rec.data?.task) ?? rec.actor?.replace(/^cmd-/i, "");
  const tokens =
    records !== undefined && task !== undefined
      ? fromTokenRecords(task, records)
      : emptyFound();
  if (transcript === undefined) return overlay(f, tokens);
  const tr = transcriptsOf(
    transcript.dir,
    transcript.folder,
    transcript.machine,
  );
  delete tr.values.started;
  delete tr.sources.started;
  if (tr.values.tests && f.values.tests)
    tr.values.tests = [
      ...(tr.values.tests as string[]),
      ...(f.values.tests as string[]),
    ];
  return overlay(overlay(f, tr), tokens);
}

// ---------------------------------------------------------------- the plan item

/** Keys a later run replaces when it is recorded (the run's own facts), as against the plan's text. */
export const RUN_KEYS = [
  "agent",
  "agent_class",
  "harness",
  "harness_version",
  "worktree",
  "branch",
  "started",
  "models",
  "machine",
  "terminal",
  "template",
  "finished",
  "last_activity",
  "tests",
  "tokens",
  "tokens_input",
  "tokens_output",
  "tokens_cache_read",
  "tokens_cache_write",
  "replies",
  "tools",
  "outcome",
  "landed",
  "merge_commit",
  "landing_checks",
  "runs",
];

/**
 * The item's detail with `found` written in. With `replace`, found values take the place of what is there (a
 * recording of the run); without it only missing keys are filled (mining), so a recorded value is never replaced.
 */
export function withDetail(
  item: PlanItem,
  found: Found,
  replace: boolean,
  clear: string[] = [],
): { item: PlanItem; filled: string[] } {
  const detail = { ...(item.detail ?? {}) };
  const sources = { ...(item.detail_sources ?? {}) };
  const filled: string[] = [];
  for (const k of clear)
    if (detail[k] !== undefined && found.values[k] === undefined) {
      delete detail[k];
      delete sources[k];
      filled.push(k);
    }
  for (const [k, v] of Object.entries(found.values)) {
    if (!replace && detail[k] !== undefined) continue;
    if (
      JSON.stringify(detail[k]) === JSON.stringify(v) &&
      sources[k] === found.sources[k]
    )
      continue;
    detail[k] = v;
    sources[k] = (found.sources[k] ?? RECORDED).slice(0, 1000);
    filled.push(k);
  }
  if (!filled.length) return { item, filled };
  return { item: { ...item, detail, detail_sources: sources }, filled };
}

/** Write `found` into one item of the plan (see {@link withDetail}); returns the keys that changed. */
export async function recordDetail(
  root: string,
  id: string,
  found: Found,
  o: PlanOptions,
  replace = true,
  clear: string[] = [],
): Promise<string[]> {
  return updatePlan(root, o, (current) => {
    if (current === undefined)
      throw new PlanError("no plan in this repository yet");
    const before = findItem(current, id);
    if (before.level !== "task" && before.level !== "item")
      throw new PlanError(`${id} is not a task or work item`);
    const { item, filled } = withDetail(before, found, replace, clear);
    if (!filled.length) return { plan: undefined, result: [] };
    return {
      plan: {
        ...current,
        items: current.items.map((i) => (i.id === id ? item : i)),
      },
      result: filled,
    };
  });
}

/** What a new dispatch clears: the end of the previous run, so the detail never mixes two runs. */
export const RUN_END_KEYS = [
  "finished",
  "last_activity",
  "tests",
  "tokens",
  "tokens_input",
  "tokens_output",
  "tokens_cache_read",
  "tokens_cache_write",
  "replies",
  "tools",
  "outcome",
  "landed",
  "merge_commit",
  "landing_checks",
];

/** Mark every value of `found` as recorded by fleetctl as the work ran. */
export function asRecorded(found: Found): Found {
  return {
    values: found.values,
    // A value read from the `usage.tokens` records keeps that as its source.
    sources: Object.fromEntries(
      Object.keys(found.values).map((k) => [
        k,
        found.sources[k] === TOKENS_SOURCE ? TOKENS_SOURCE : RECORDED,
      ]),
    ),
  };
}

// ---------------------------------------------------------------- mining the history

export interface TranscriptRoot {
  /** A Claude Code `projects` folder (this machine's, or a copy of another machine's). */
  dir: string;
  /** The machine those transcripts were written on. */
  machine: string;
}

export interface MineResult {
  /** Task id to the keys filled on it. */
  filled: Record<string, string[]>;
  /** Tasks with a dispatch in the ledger and no transcript found anywhere. */
  noTranscript: string[];
}

/**
 * What mining finds for each task with a dispatch in the ledger: the ledger's values, then each transcript root's
 * (the first root holding the task's worktree folder wins). Pure but for reading the transcript folders.
 */
export function mineFindings(
  items: PlanItem[],
  records: LedgerRecord[],
  roots: TranscriptRoot[],
  only?: string,
): { found: Map<string, Found>; noTranscript: string[] } {
  const found = new Map<string, Found>();
  const noTranscript: string[] = [];
  const agy = new Map<string, Map<string, string[]>>();
  const tasks = items.filter(
    (i) => i.level === "task" && (only === undefined || i.id === only),
  );
  const dispatched = new Set(
    records
      .filter((r) => r.kind === "ship.dispatch")
      .map((r) => String(r.data?.task)),
  );
  for (const t of tasks) {
    if (!dispatched.has(t.id)) continue;
    const led = fromLedger(t.id, records);
    // Every worktree the task ran in (a task dispatched again may have used a new one).
    const folders = [
      ...new Set(
        records
          .filter((r) => r.kind === "ship.dispatch" && r.data?.task === t.id)
          .map((r) => str(r.data?.berth))
          .filter((b): b is string => b !== undefined),
      ),
    ];
    let tr = emptyFound();
    for (const root of roots) {
      if (isAntigravityHome(root.dir)) {
        if (!agy.has(root.dir)) agy.set(root.dir, antigravityIndex(root.dir));
        const files = agy.get(root.dir)?.get(t.id) ?? [];
        if (files.length) {
          const got = fromAntigravity(
            files.map((path) => ({ path, text: readFileSync(path, "utf8") })),
            root.machine,
          );
          if (Object.keys(got.values).length) {
            tr = got;
            break;
          }
        }
        continue;
      }
      for (const folder of folders) {
        const got = transcriptsOf(root.dir, folder, root.machine);
        if (Object.keys(got.values).length) {
          tr = got;
          break;
        }
      }
      if (Object.keys(tr.values).length) break;
    }
    if (!Object.keys(tr.values).length) noTranscript.push(t.id);
    // The ledger is the better witness for start, harness, machine and finish; the transcript adds the rest.
    found.set(t.id, overlay(tr, led));
  }
  return { found, noTranscript };
}

/** Fill the missing detail of every finished or running task from the ledger and the transcripts. */
export async function mineHistory(
  root: string,
  records: LedgerRecord[],
  roots: TranscriptRoot[],
  o: PlanOptions,
  opts: { only?: string; dryRun?: boolean } = {},
): Promise<MineResult> {
  return updatePlan(root, o, (current) => {
    if (current === undefined)
      throw new PlanError("no plan in this repository yet");
    const { found, noTranscript } = mineFindings(
      current.items,
      records,
      roots,
      opts.only,
    );
    const filled: Record<string, string[]> = {};
    const items = current.items.map((i) => {
      const f = found.get(i.id);
      if (!f) return i;
      const r = withDetail(i, f, false);
      if (r.filled.length) filled[i.id] = r.filled;
      return r.item;
    });
    const changed = Object.keys(filled).length > 0;
    return {
      plan: changed && !opts.dryRun ? { ...current, items } : undefined,
      result: { filled, noTranscript },
    };
  });
}

/** Whether a folder exists (a projects folder given on the command line). */
export const isFolder = (p: string): boolean =>
  existsSync(p) && statSync(p).isDirectory();
