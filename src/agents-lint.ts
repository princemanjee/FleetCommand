// `fleetctl lint agents [file]` (plan task 53): checks that every `fleetctl` command a contract
// (AGENTS.md, the agent contract, or docs/supervisor-contract.md) names in code (a backtick span or a fenced block) exists, and that no firstmate script
// reference (`bin/fm-...`) is left. Standard library only; the file is found with ./paths.ts.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { joinPath, type Platform } from "./paths.ts";

const TASK_VERBS = [
  "add",
  "list",
  "show",
  "set",
  "start",
  "done",
  "block",
  "ready",
  "accept",
  "reject",
  "proof",
];

/**
 * Every command fleetctl has, by first word. A list is the subcommands that word takes; an
 * empty list means it takes arguments only. Keep in step with the usage line in `cli.ts`
 * (a test checks the first words against it).
 */
export const FLEETCTL_COMMANDS: Readonly<Record<string, readonly string[]>> = {
  commission: [],
  run: [],
  api: [],
  git: ["status", "files", "diff", "show", "log"],
  fs: ["tree", "read", "stat"],
  charter: ["check"],
  clashes: [],
  spacedock: ["ls", "list", "show", "set"],
  source: ["add", "set", "ls", "list", "show", "rm", "remove"],
  berth: ["get", "return", "ls", "diff", "merge"],
  report: [],
  plan: [
    "import",
    "init",
    "export",
    "add",
    "list",
    "show",
    "set",
    "start",
    "done",
    "block",
    "health",
    "backfill-agents",
    "needs-plan",
    "tickets",
  ],
  task: TASK_VERBS,
  mission: TASK_VERBS,
  proof: ["run", "check"],
  retro: ["run", "show", "settle", "epic", "make", "drop"],
  brief: ["render"],
  import: ["firstmate"],
  inbox: ["send", "list", "ack"],
  doctor: [],
  decommission: [],
  secret: ["set", "get", "list", "remove", "share"],
  sector: ["ls", "here", "import", "rm"],
  services: ["list", "migrate", "check", "ensure", "install"],
  signin: ["antigravity"],
  "owner-session": [],
  exec: [],
  hc: ["discover", "status"],
  agent: [
    "ls",
    "launch",
    "close",
    "join",
    "set",
    "list",
    "rm",
    "remove",
    "lead",
    "card",
    "template",
  ],
  events: [],
  dispatch: [],
  teardown: [],
  recover: [],
  resume: [],
  fork: [],
  rewind: [],
  hold: ["answer", "defer", "list", "up"],
  bearings: [],
  status: [],
  answer: [],
  watch: ["stop", "status", "supervisor", "manual-stop", "reset-restarts"],
  director: [
    "plan",
    "pass",
    "login-check",
    "memory",
    "measure",
    "questions",
    "answer",
    "set",
    "show",
    "override",
    "route",
  ],
  wake: ["ls", "hook", "deliver", "compact"],
  land: ["status", "run", "retry", "setup"],
  reposync: ["add", "ls", "rm", "run"],
  lesson: [
    "add",
    "list",
    "ls",
    "rm",
    "remove",
    "approve",
    "recall",
    "queue",
    "flush",
    "config",
  ],
  loop: ["add", "list", "rm"],
  workflow: ["run", "resume", "stop", "ls", "show"],
  wait: [],
  preview: [],
  term: ["serve", "open"],
  teleport: ["check", "arrive"],
  tests: ["queue"],
  sync: [],
  dev: ["gate"],
  limits: [],
  lint: ["agents", "skills"],
  delta: [
    "up",
    "down",
    "join",
    "grant",
    "status",
    "check",
    "get",
    "put",
    "conflicts",
  ],
  livestore: ["up", "down", "status", "join", "grant"],
  ship: ["launch", "ls", "show", "resume", "merge"],
  fighter: ["launch", "accept", "ls", "reservations"],
  fleet: ["ls", "home", "root", "move-home", "leftovers"],
  consolidate: [],
  chain: [],
  admiral: ["start", "stop", "send", "ack", "brief"],
  commodore: ["start", "stop", "send", "ack", "brief"],
  orchestrator: ["start", "stop", "status", "order", "report", "deliver"],
  topology: [],
  migrate: [],
  pr: ["create"],
  hq: [],
  icon: ["apply", "restore"],
  gate: ["status", "run"],
  captain: ["start", "stop", "send", "ack"],
  usage: [],
  stats: [],
  route: ["status", "detect", "start", "stop", "resolve", "prove"],
  memory: ["status", "designate", "adopt", "hub", "writer"],
  hp: ["install"],
  screen: ["activity", "write-tree", "sleep", "live-save", "own"],
  say: [],
  thread: [],
  mailbox: ["inbox", "ack", "view"],
  spend: [],
  waste: ["show"],
  supervisor: ["note"],
  ask: [],
  approve: [],
  reject: [],
  "wait-approval": [],
  decide: [],
  remember: [],
  recall: [],
  search: [],
  board: [],
  install: ["ui"],
  upgrade: [],
  colors: [],
  owner: ["wait", "set", "show"],
  sandbox: ["on", "off", "setup"],
  guard: ["on", "off", "check", "hook"],
  permission: ["hook"],
};

export interface LintProblem {
  line: number;
  message: string;
}

/** The text inside backtick spans and fenced blocks, with its line number. */
function codeSegments(text: string): { line: number; code: string }[] {
  const out: { line: number; code: string }[] = [];
  let fenced = false;
  text.split("\n").forEach((raw, i) => {
    if (/^\s*(```|~~~)/.test(raw)) {
      fenced = !fenced;
      return;
    }
    if (fenced) {
      out.push({ line: i + 1, code: raw });
      return;
    }
    for (const m of raw.matchAll(/`([^`]+)`/g))
      out.push({ line: i + 1, code: m[1] as string });
  });
  return out;
}

/** Words after `fleetctl` that can still be a command name: lower-case words, `|` lists. */
function commandWords(rest: string): string[] {
  const words: string[] = [];
  for (const w of rest.split(/\s+/).filter(Boolean)) {
    if (!/^[a-z][a-z-]*(\|[a-z][a-z-]*)*$/.test(w)) break;
    words.push(w);
  }
  return words;
}

/** Problems with the `fleetctl` commands named in code spans and fenced blocks of a text. */
export function lintFleetctlCommands(text: string): LintProblem[] {
  const problems: LintProblem[] = [];
  for (const { line, code } of codeSegments(text)) {
    for (const m of code.matchAll(/(?<![\w/.-])fleetctl((?:\s+[^\s`]+)*)/g)) {
      const words = commandWords(m[1] as string);
      const first = words[0];
      if (first === undefined) continue;
      const subs = FLEETCTL_COMMANDS[first];
      if (subs === undefined) {
        problems.push({
          line,
          message: `fleetctl ${first}: no such command`,
        });
        continue;
      }
      if (subs.length === 0) continue;
      const second = words[1];
      if (second === undefined) continue;
      for (const s of second.split("|")) {
        if (!subs.includes(s))
          problems.push({
            line,
            message: `fleetctl ${first} ${s}: no such command`,
          });
      }
    }
  }
  return problems;
}

/** Lint AGENTS.md text. An empty list means it passes. */
export function lintAgentsText(text: string): LintProblem[] {
  const problems: LintProblem[] = [];
  text.split("\n").forEach((raw, i) => {
    if (raw.includes("bin/fm-"))
      problems.push({
        line: i + 1,
        message: "names a firstmate script (bin/fm-)",
      });
  });
  return [...problems, ...lintFleetctlCommands(text)];
}

/** The `fleetctl lint agents [file]` command (default `AGENTS.md` in the current folder). */
export function runLintCommand(
  args: string[],
  io: { out: (line: string) => void; err: (line: string) => void },
): number {
  if (args[0] !== "agents" || args.length > 2) {
    io.err("Usage: fleetctl lint agents [file]");
    return 1;
  }
  const file =
    args[1] ??
    joinPath(
      { platform: process.platform as Platform, home: homedir() },
      process.cwd(),
      "AGENTS.md",
    );
  if (!existsSync(file)) {
    io.err(`fleetctl lint agents: no such file: ${file}`);
    return 1;
  }
  const problems = lintAgentsText(readFileSync(file, "utf8"));
  for (const p of problems)
    io.err(`fleetctl lint agents: line ${p.line}: ${p.message}`);
  if (problems.length > 0) return 1;
  io.out(`agents ok: ${file}`);
  return 0;
}
