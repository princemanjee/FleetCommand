// Archiving each agent's conversation from every machine (spec part 4.7, ticket 39).
// Wired into step 5 of `fleetctl project deregister` by src/project-archive.ts.
//
// Reads the First Mate's and each Commander's and Fighter's Claude Code transcripts for the
// project on this machine and on every other reachable machine, keeps only the owner's and
// agents' words (no tool calls or tool output), replaces secrets before writing, and stores
// each conversation under `<archive>/sessions/<machine>/<mission>/<session>.jsonl`.
//
// Conversations inside `<fleetHome>` (the shared First Mate folder) cover every project on
// that machine, so only turns about this project are archived from there; words about other
// projects are left out. A machine that is off or unreachable is recorded in
// `<archive>/sessions/machines.md` as "not read: off" and the run goes on; a later `go-on`
// reads it when it is back. A failed read on this machine or a connected peer stops the step
// honestly instead of calling the machine off. Original transcripts are only read.
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { getFleetHome, type SpacedockRecord } from "./fleet-home.ts";
import { onThisMachine } from "./fleet-sync.ts";
import { fleetctlOn, remoteProgram } from "./fleets.ts";
import {
  createHcClient,
  type HcClient,
  HcError,
  HcRpcError,
  HcTimeoutError,
} from "./herdr/client.ts";
import { connectHc } from "./herdr/transport.ts";
import {
  chatLineText,
  claudeProjectsDir,
  encodeProjectPath,
  type PastChatOptions,
} from "./past-chats.ts";
import type { ProjectRun } from "./project-runs.ts";
import { redactSecrets } from "./secrets-check.ts";
import { execOnSector, hereMachine, listSectors } from "./sector.ts";
import { readWholeSectorFile } from "./sector-large-file.ts";
import { refuseRealWrite } from "./test-guard.ts";
import { windowsShellArgv } from "./windows-path.ts";

export interface ArchivedTurn {
  role: "user" | "assistant";
  ts?: string;
  text: string;
}

export interface MachineArchiveSummary {
  name: string;
  status: "read" | "off";
  count: number;
  /** Turns in the shared fleet-home First Mate folder left out because they were not about this project. */
  omitted?: number;
}

export interface ArchiveSessionsResult {
  archived: number;
  off: string[];
  machines: MachineArchiveSummary[];
  /** Set when herdr-core could not be reached, so other machines could not be asked. */
  coreError?: string;
}

export interface ArchiveSessionsOptions {
  /** Override this machine's name (default: hereMachine().name). */
  localMachine?: string;
  /** Override local Claude Code transcript lookup. */
  localChats?: PastChatOptions;
}

type TranscriptScope = "project" | "fleet-home";

interface RawSession {
  where: string;
  scope: TranscriptScope;
  sessionId: string;
  body: string;
}

interface MachineSessions {
  name: string;
  status: "read" | "off";
  sessions: RawSession[];
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

const why = (e: unknown): string =>
  (e instanceof Error ? e.message : String(e)).split(/\r?\n/)[0] ?? "";

/** Path-safe single folder or file segment (never empty, never escapes its parent). */
function safeSegment(raw: string, fallback = "unknown"): string {
  const cleaned = raw
    .trim()
    .replace(/[\\/:*?"<>|\0]+/g, "-")
    .replace(/^\.+/, "");
  return cleaned === "" || cleaned === "." || cleaned === ".."
    ? fallback
    : cleaned;
}

function write(file: string, body: string): void {
  refuseRealWrite(file, "a real project's chat archive");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, body);
}

/**
 * Matches a Claude Code project directory name against this project's repository root and
 * fleet home using the same rules as `transcriptDirs` in `src/past-chats.ts`, and records
 * whether the folder belongs solely to this project or to the shared fleet home.
 */
function matchTranscriptDir(
  dirName: string,
  o: { root?: string; fleetHome?: string },
): { where: string; scope: TranscriptScope } | undefined {
  const rules: {
    prefix: string;
    child: string;
    label: string;
    scope: TranscriptScope;
  }[] = [];
  if (o.root !== undefined)
    rules.push({
      prefix: encodeProjectPath(o.root).toLowerCase(),
      child: "--fleet-",
      label: "repo",
      scope: "project",
    });
  if (o.fleetHome !== undefined)
    rules.push({
      prefix: encodeProjectPath(o.fleetHome).toLowerCase(),
      child: "-",
      label: "fleet-home",
      scope: "fleet-home",
    });
  const low = dirName.toLowerCase();
  for (const r of rules) {
    if (low === r.prefix) return { where: r.label, scope: r.scope };
    if (low.startsWith(r.prefix + r.child)) {
      const where = dirName
        .slice(r.prefix.length)
        .replace(/^-+/, "")
        .replace(/^fleet-(home-|spacedock-)?/, "");
      return { where: where || r.label, scope: r.scope };
    }
  }
  return undefined;
}

/**
 * Maps a transcript's `where` label (and optional `cwd` from its records) to the Mission,
 * Target or agent role folder name (e.g. `P1.SS1.SH1.T1`, `P1.SS1.SH1.T1.TG1`, `first-mate`).
 */
function missionFolder(where: string, cwd?: string): string {
  if (cwd !== undefined && cwd.trim() !== "") {
    const base =
      cwd
        .replace(/[\\/]+$/, "")
        .split(/[\\/]/)
        .pop() ?? "";
    const berth = /^(?:cmd|ftr)-(.+)$/i.exec(base);
    if (berth?.[1]) return safeSegment(berth[1], "unknown");
    if (base.toLowerCase() === "first-mate") return "first-mate";
  }
  const rest = where.replace(/^(?:cmd|ftr)-/i, "");
  const restored = rest.replace(/-(?=(?:SS|SH|T|TG)\d+(?:-|$))/g, ".");
  return safeSegment(restored, "unknown");
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Builds a predicate for whether a turn in the shared fleet-home First Mate conversation
 * is about this project (naming the project, its folder, or its path — never plan ids,
 * which are shared across every project).
 */
function projectMatcher(
  project: string,
  root: string,
): (text: string) => boolean {
  const needles = new Set<string>();
  const add = (v: string | undefined) => {
    const trimmed = v?.trim();
    if (trimmed) needles.add(trimmed);
  };
  add(project);
  add(basename(root));
  const patterns = [...needles].map(
    (n) =>
      new RegExp(`(?<![A-Za-z0-9_-])${escapeRegExp(n)}(?![A-Za-z0-9_-])`, "i"),
  );
  const normRoot = root.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
  return (text: string) => {
    if (patterns.some((p) => p.test(text))) return true;
    return (
      normRoot !== "" &&
      text.replaceAll("\\", "/").toLowerCase().includes(normRoot)
    );
  };
}

/**
 * Filters turns from the shared fleet-home First Mate transcript so only words shown to be
 * about this project are archived, and counts how many turns were left out.
 */
function filterProjectTurns(
  turns: ArchivedTurn[],
  mentionsProject: (text: string) => boolean,
): { kept: ArchivedTurn[]; omitted: number } {
  const kept: ArchivedTurn[] = [];
  let omitted = 0;
  for (const turn of turns) {
    if (mentionsProject(turn.text)) kept.push(turn);
    else omitted++;
  }
  return { kept, omitted };
}

/** Extracts user and assistant text turns from a Claude Code JSONL transcript, secrets replaced. */
function extractTurns(raw: string): { turns: ArchivedTurn[]; cwd?: string } {
  const turns: ArchivedTurn[] = [];
  let cwd: string | undefined;
  for (const line of raw.split(/\r?\n/)) {
    if (line.trim() === "") continue;
    let rec: unknown;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (
      cwd === undefined &&
      rec !== null &&
      typeof rec === "object" &&
      typeof (rec as { cwd?: unknown }).cwd === "string"
    ) {
      cwd = (rec as { cwd: string }).cwd;
    }
    const got = chatLineText(rec);
    if (got === undefined) continue;
    turns.push({
      role: got.role,
      ...(got.ts === undefined ? {} : { ts: got.ts }),
      text: redactSecrets(got.text),
    });
  }
  return { turns, ...(cwd === undefined ? {} : { cwd }) };
}

/** Reads this machine's Claude Code transcripts for the project. */
function readLocalSessions(
  root: string,
  fleetHome: string,
  o?: PastChatOptions,
): RawSession[] {
  const env = o?.env ?? process.env;
  // Respect test preload's guard so tests without a throwaway CLAUDE_CONFIG_DIR never read real chats.
  if (
    o?.projectsDir === undefined &&
    o?.home === undefined &&
    !env.CLAUDE_CONFIG_DIR?.trim() &&
    env.FLEETCTL_NO_PAST_CHATS === "1"
  ) {
    return [];
  }
  const base = claudeProjectsDir({ ...o, root, fleetHome, env });
  if (!existsSync(base)) return [];
  const dirNames = readdirSync(base).sort();
  const sessions: RawSession[] = [];
  for (const dirName of dirNames) {
    const matched = matchTranscriptDir(dirName, { root, fleetHome });
    if (matched === undefined) continue;
    const dir = join(base, dirName);
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw e;
    }
    for (const name of names.sort()) {
      if (!name.endsWith(".jsonl")) continue;
      const file = join(dir, name);
      try {
        if (!statSync(file).isFile()) continue;
        sessions.push({
          where: matched.where,
          scope: matched.scope,
          sessionId: name.slice(0, -".jsonl".length),
          body: readFileSync(file, "utf8"),
        });
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw e;
      }
    }
  }
  return sessions;
}

/** Runs a command on a remote Sector and returns decoded stdout/stderr. */
async function execThere(
  client: HcClient,
  machine: string,
  argv: string[],
  timeout = 60,
): Promise<{ ok: boolean; out: string; err: string }> {
  const r = await execOnSector(client, argv, {
    on: machine,
    timeout,
    idempotent: timeout <= 20,
  });
  const text = (b: Uint8Array) => Buffer.from(b).toString("utf8").trim();
  return {
    ok: !r.timedOut && r.code === 0,
    out: text(r.stdout),
    err: text(r.stderr),
  };
}

/** Whether an error means the peer machine itself is off or unreachable (not a failed read). */
function isMachineOffError(e: unknown): boolean {
  if (e instanceof HcTimeoutError) return true;
  if (e instanceof HcRpcError) {
    return e.kind === "unavailable" || e.kind === "machine_unknown";
  }
  return e instanceof HcError;
}

/** Lists all `.jsonl` files under the remote machine's Claude Code `projects` folder. */
async function listRemoteTranscriptFiles(
  client: HcClient,
  machine: string,
  isWindows: boolean,
): Promise<string[]> {
  const argv = isWindows
    ? windowsShellArgv(
        "$d = if ($env:CLAUDE_CONFIG_DIR) { Join-Path $env:CLAUDE_CONFIG_DIR 'projects' } else { Join-Path $HOME '.claude\\projects' }; if (Test-Path -LiteralPath $d) { Get-ChildItem -LiteralPath $d -Directory -ErrorAction SilentlyContinue | ForEach-Object { Get-ChildItem -LiteralPath $_.FullName -Filter '*.jsonl' -File -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName } } }",
      )
    : [
        "/bin/sh",
        "-c",
        'if [ -n "$CLAUDE_CONFIG_DIR" ]; then d="$CLAUDE_CONFIG_DIR/projects"; else d="$HOME/.claude/projects"; fi; [ -d "$d" ] && find "$d" -maxdepth 2 -name "*.jsonl" -type f 2>/dev/null || true',
      ];
  const r = await execThere(client, machine, argv, 60);
  if (!r.ok) throw new Error(r.err || "could not list transcripts");
  return r.out
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.endsWith(".jsonl"));
}

/** Reads one connected peer machine's transcripts for this project. */
async function readPeerSessions(
  client: HcClient,
  machine: string,
  project: string,
  localRoot: string,
): Promise<RawSession[]> {
  const program = await fleetctlOn(client, machine, remoteProgram(process.env));
  const homeRes = await execThere(
    client,
    machine,
    [program, "fleet", "home", "--json"],
    20,
  );
  if (!homeRes.ok) throw new Error(homeRes.err || "fleet home failed");
  const remoteFleetHome = (JSON.parse(homeRes.out) as { home?: string }).home;
  if (!remoteFleetHome) throw new Error("missing fleet home");

  const docksRes = await execThere(
    client,
    machine,
    [program, "spacedock", "ls", "--json"],
    20,
  );
  if (!docksRes.ok) throw new Error(docksRes.err || "spacedock ls failed");
  const docks = JSON.parse(docksRes.out) as SpacedockRecord[];
  const folder = (p: string) => p.split(/[\\/]/).filter(Boolean).pop();
  const match = docks.find(
    (s) => s.name === project || folder(s.path) === basename(localRoot),
  );
  const remoteRoot = match?.path;

  const isWindows =
    /^[A-Za-z]:\\/.test(remoteFleetHome) || remoteFleetHome.includes("\\");
  const allFiles = await listRemoteTranscriptFiles(client, machine, isWindows);
  const sessions: RawSession[] = [];
  for (const filePath of allFiles.sort()) {
    const parts = filePath.split(/[\\/]/);
    const fileName = parts.pop() ?? "";
    const parentDir = parts.pop() ?? "";
    const matched = matchTranscriptDir(parentDir, {
      ...(remoteRoot === undefined ? {} : { root: remoteRoot }),
      fleetHome: remoteFleetHome,
    });
    if (matched === undefined) continue;
    const body = await readWholeSectorFile(client, filePath, { on: machine });
    sessions.push({
      where: matched.where,
      scope: matched.scope,
      sessionId: fileName.slice(0, -".jsonl".length),
      body,
    });
  }
  return sessions;
}

/** Discovers peer machines via herdr-core and reads each reachable peer's transcripts. */
async function readAllPeers(
  project: string,
  localRoot: string,
): Promise<{ peers: MachineSessions[]; coreError?: string }> {
  let session: Awaited<ReturnType<typeof connectHc>> | undefined;
  let client: HcClient;
  try {
    session = await connectHc({ timeoutMs: 5000 });
    client = createHcClient(session);
    await client.hello();
  } catch (e) {
    session?.close();
    return { peers: [], coreError: why(e) || "herdr-core is not running" };
  }
  try {
    const { machines } = await listSectors(client);
    const results: MachineSessions[] = [];
    for (const m of machines) {
      if (m.temporary === true || onThisMachine(m.target)) continue;
      if (m.state !== "connected") {
        results.push({ name: m.name, status: "off", sessions: [] });
        continue;
      }
      try {
        const sessions = await readPeerSessions(
          client,
          m.name,
          project,
          localRoot,
        );
        results.push({ name: m.name, status: "read", sessions });
      } catch (e) {
        if (isMachineOffError(e)) {
          results.push({ name: m.name, status: "off", sessions: [] });
          continue;
        }
        throw new Error(`${m.name}: could not read conversations (${why(e)})`);
      }
    }
    return { peers: results };
  } finally {
    session.close();
  }
}

/** Parses an existing `sessions/machines.md` so already-read machines stay recorded across retries. */
function readExistingMachines(
  file: string,
): Map<string, MachineArchiveSummary> {
  const map = new Map<string, MachineArchiveSummary>();
  if (!existsSync(file)) return map;
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return map;
  }
  for (const line of text.split(/\r?\n/)) {
    const m = /^- ([^:]+): (.+)$/.exec(line.trim());
    if (!m) continue;
    const name = m[1]?.trim() ?? "";
    const rest = m[2]?.trim() ?? "";
    if (!name || name === "other machines") continue;
    if (rest.startsWith("not read: off")) {
      map.set(name, { name, status: "off", count: 0 });
    } else {
      const n = Number(/^(\d+)\s+conversation/.exec(rest)?.[1] ?? 0);
      const omitted = Number(/\((\d+)\s+fleet-home turn/.exec(rest)?.[1] ?? 0);
      map.set(name, {
        name,
        status: "read",
        count: n,
        ...(omitted > 0 ? { omitted } : {}),
      });
    }
  }
  return map;
}

/**
 * Archives every agent's conversation for this project from this machine and every reachable
 * peer machine into `<archiveDir>/sessions/`. Safe to run again (e.g. via `go-on` when an
 * offline machine comes back).
 */
export async function archiveSessions(
  run: Pick<ProjectRun, "project" | "projectPath" | "createdAt">,
  archiveDir: string,
  options: ArchiveSessionsOptions = {},
): Promise<ArchiveSessionsResult> {
  const root = run.projectPath;
  if (root === null) throw new Error(`${run.project} has no folder`);
  const fleetHome = options.localChats?.fleetHome ?? getFleetHome();
  const localName = options.localMachine ?? hereMachine({ fleetHome }).name;
  const mentionsProject = projectMatcher(run.project, root);

  const local: MachineSessions = {
    name: localName,
    status: "read",
    sessions: readLocalSessions(root, fleetHome, options.localChats),
  };
  const { peers, coreError } = await readAllPeers(run.project, root);
  const all: MachineSessions[] = [local, ...peers];

  const sessionsRoot = join(archiveDir, "sessions");
  const machinesFile = join(sessionsRoot, "machines.md");
  const merged = readExistingMachines(machinesFile);

  let newlyArchived = 0;
  for (const machine of all) {
    if (machine.status === "off") {
      // Keep a prior successful read if this machine was already archived in an earlier pass.
      if (merged.get(machine.name)?.status !== "read") {
        merged.set(machine.name, {
          name: machine.name,
          status: "off",
          count: 0,
        });
      }
      continue;
    }
    let written = 0;
    let omitted = 0;
    const machineDir = safeSegment(machine.name, "machine");
    for (const sess of machine.sessions) {
      const extracted = extractTurns(sess.body);
      let turns = extracted.turns;
      if (sess.scope === "fleet-home") {
        const filtered = filterProjectTurns(extracted.turns, mentionsProject);
        turns = filtered.kept;
        omitted += filtered.omitted;
      }
      if (turns.length === 0) continue;
      const mission = missionFolder(sess.where, extracted.cwd);
      const file = join(
        sessionsRoot,
        machineDir,
        mission,
        `${safeSegment(sess.sessionId, "session")}.jsonl`,
      );
      write(file, turns.map((t) => `${JSON.stringify(t)}\n`).join(""));
      written++;
    }
    newlyArchived += written;
    merged.set(machine.name, {
      name: machine.name,
      status: "read",
      count: written,
      ...(omitted > 0 ? { omitted } : {}),
    });
  }

  const summaries = [...merged.values()];
  const totalArchived = summaries.reduce((s, m) => s + m.count, 0);
  const totalOmitted = summaries.reduce((s, m) => s + (m.omitted ?? 0), 0);
  const off = summaries.filter((m) => m.status === "off").map((m) => m.name);

  if (
    totalArchived > 0 ||
    totalOmitted > 0 ||
    off.length > 0 ||
    coreError !== undefined ||
    existsSync(machinesFile)
  ) {
    const lines = summaries.map((m) => {
      if (m.status === "off") return `- ${m.name}: not read: off`;
      const note =
        m.omitted && m.omitted > 0
          ? ` (${count(m.omitted, "fleet-home turn")} left out: not about this project)`
          : "";
      return `- ${m.name}: ${count(m.count, "conversation")} archived${note}`;
    });
    if (coreError !== undefined) {
      lines.push(
        `- other machines: not read (core could not be reached: ${coreError})`,
      );
    }
    write(machinesFile, `${lines.join("\n")}\n`);
  }

  return {
    archived: Math.max(totalArchived, newlyArchived),
    off,
    machines: summaries,
    ...(coreError === undefined ? {} : { coreError }),
  };
}
