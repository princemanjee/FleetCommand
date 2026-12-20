// Task P23.SS1.SH1.T9: tokens, cost and minutes of one run, for the agent-templates savings table.
//
//   bun dev/measure-template-savings.ts ledger <repo> <task> [max-turn]
//   bun dev/measure-template-savings.ts transcript <session.jsonl>
//
// `ledger` reads the `usage.tokens` records of the Task (the numbers `fleetctl usage --task <task>
// --repo <repo>` prints; `max-turn` stops at that turn, for a Commander that went on to read its
// Fighters' reports) and the minutes from the Task's `ship.dispatch` record to its first
// `done` report. `transcript` reads a Claude Code session file (a Fighter has no `ship.session`,
// so the ledger holds no usage for it) and counts each reply once; its minutes run from the first
// to the last line of the file. Cost is `rowCost` in `src/usage.ts` (list prices, no bill).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readLedger } from "../src/ledger.ts";
import type { UsageRow } from "../src/session-logs.ts";
import { rowCost } from "../src/usage.ts";

interface Measured {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  turns: number;
  model: string;
  minutes: number;
}

const num = (v: unknown): number => (typeof v === "number" ? v : 0);

function row(m: Measured): UsageRow {
  return {
    agent: "claude",
    day: "",
    model: m.model,
    cwd: "",
    input: m.input,
    output: m.output,
    cacheRead: m.cacheRead,
    cacheWrite: m.cacheWrite,
    cacheWrite1h: 0,
    messages: m.turns,
  };
}

function fromLedger(repo: string, task: string, maxTurn: number): Measured {
  const path = join(repo, ".fleet", "ledger", "events.jsonl");
  const m: Measured = {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    turns: 0,
    model: "",
    minutes: 0,
  };
  let start = Number.NaN;
  let done = Number.NaN;
  for (const r of readLedger(path).records) {
    const d = r.data as Record<string, unknown>;
    if (d.task !== task && r.actor !== `cmd-${task}`) continue;
    if (r.kind === "ship.dispatch") start = Date.parse(r.ts);
    if (r.kind === "ship.report" && d.state === "done" && Number.isNaN(done))
      done = Date.parse(r.ts);
    if (r.kind === "usage.tokens" && num(d.turn) <= maxTurn) {
      m.input += num(d.input);
      m.output += num(d.output);
      m.cacheRead += num(d.cached);
      m.cacheWrite += num(d.cacheWrite);
      m.turns += 1;
      m.model = String(d.model ?? m.model);
    }
  }
  m.minutes = (done - start) / 60000;
  return m;
}

function fromTranscript(file: string): Measured {
  const m: Measured = {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    turns: 0,
    model: "",
    minutes: 0,
  };
  const seen = new Map<string, Record<string, unknown>>();
  let first = Number.NaN;
  let last = Number.NaN;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.trim() === "") continue;
    let rec: Record<string, unknown>;
    try {
      rec = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    const at =
      typeof rec.timestamp === "string"
        ? Date.parse(rec.timestamp)
        : Number.NaN;
    if (!Number.isNaN(at)) {
      if (Number.isNaN(first)) first = at;
      last = at;
    }
    const msg = rec.message as Record<string, unknown> | undefined;
    if (rec.type !== "assistant" || msg === undefined) continue;
    const id = String(msg.id ?? rec.uuid);
    seen.set(id, msg);
    m.model = String(msg.model ?? m.model);
  }
  for (const msg of seen.values()) {
    const u = (msg.usage ?? {}) as Record<string, unknown>;
    m.input += num(u.input_tokens);
    m.output += num(u.output_tokens);
    m.cacheRead += num(u.cache_read_input_tokens);
    m.cacheWrite += num(u.cache_creation_input_tokens);
    m.turns += 1;
  }
  m.minutes = (last - first) / 60000;
  return m;
}

const [mode, a, b, c] = process.argv.slice(2);
if (
  (mode !== "ledger" || a === undefined || b === undefined) &&
  (mode !== "transcript" || a === undefined)
) {
  console.error(
    "usage: bun dev/measure-template-savings.ts ledger <repo> <task> [max-turn] | transcript <session.jsonl>",
  );
  process.exit(2);
}
const m =
  mode === "ledger"
    ? fromLedger(
        a as string,
        b as string,
        c === undefined ? Number.POSITIVE_INFINITY : Number(c),
      )
    : fromTranscript(a as string);
const tokens = m.input + m.output + m.cacheRead + m.cacheWrite;
const cost = rowCost(row(m));
console.log(
  JSON.stringify({
    ...m,
    tokens,
    cost_usd: cost === undefined ? null : Number(cost.toFixed(4)),
    minutes: Number(m.minutes.toFixed(2)),
  }),
);
