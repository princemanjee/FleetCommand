// Real-machine proof of `fleetctl teleport` (plan task P16.SS3.SH1.T2, ticket 14).
//
// Run on the PC or on the Mac (the host: its private core is the orchestrator). One run moves
// one Commander from one machine to another:
//   bun dev/p16-teleport-proof.ts --from mac --to pc --class codex
//   bun dev/p16-teleport-proof.ts --from pc --to rog --class claude-code
// On the Mac the same command works (task P10.SS1.SH1.T181), for example
//   bun dev/p16-teleport-proof.ts --from mac --to rog --class claude-code
//
// Nothing real is used: every machine in the run gets a private herdr-core (its own session name,
// never the default session), started with a throwaway fleet home in a temporary folder, so
// everything fleetctl reads or writes there (the registry, the ledger, the plan) is thrown away.
// The host's private core is the orchestrator: the other machines are added to it under their
// private session, so `hc exec --on <machine>` runs with that machine's throwaway fleet home.
// The source's private core has the target added the same way, so the teleport's own calls to
// the target (`fleetctl teleport check|arrive`, `fleetctl sector push`) land in the target's
// private core too. fleetctl is this checkout's build, compiled at the start (Windows x64 and,
// when the Mac takes part, macOS arm64), copied into each machine's temporary folder and put
// first on its private core's PATH; the installed fleetctl on each machine is not touched.
//
// The repository is a throwaway one with a throwaway bare origin in the target's temporary folder;
// the source reaches it over ssh (on a Windows target, through cmd: `git upload-pack <path> & rem`
// swallows the path git appends in quotes).
//
// Steps: dispatch a real Commander on the source with a code word in its task, wait for its first
// turn, run `fleetctl teleport <task> --to <target>` on the source, then ask the resumed Commander
// on the target for the code word. Only the text after the question is read; the target's terminal
// was never sent the word, so it can only come from the conversation that moved. Then a repeat
// teleport must change nothing (activated once), and the source must have no live terminal left.
// Everything it started is torn down, every private core stopped and every temporary folder
// removed, pass or fail. Prints one line per step and `RESULT PASS` or `RESULT FAIL`.
import { spawn as spawnChild, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { agentState, findShipClass } from "../src/adapters.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { SAMPLE_PLAN, SHIP, TASK } from "./dev-gate.ts";
import {
  buildsFor,
  coreStateDir,
  hostFor,
  machinesInRun,
  type Name,
  OS_OF,
  pathListSep,
  sepOf,
  terminalAddress,
} from "./teleport-hosts.ts";

interface Machine {
  os: "posix" | "win";
  /** How ssh reaches it from the PC and from the other machines. */
  reach: string;
  /** A temporary folder there. */
  tmp: string;
}
const MACHINES: Record<Name, Machine> = {
  mac: {
    os: "posix",
    reach: "macstudio@MacStudios-Mac-Studio.local",
    tmp: "/tmp",
  },
  pc: {
    os: "win",
    reach: "princ@10.0.0.12",
    // The PC's own temporary folder; when another machine hosts the run, its usual place.
    tmp:
      process.platform === "win32"
        ? tmpdir()
        : "C:\\Users\\princ\\AppData\\Local\\Temp",
  },
  rog: {
    os: "win",
    reach: "prince@100.106.214.69",
    tmp: "C:\\Users\\Prince\\AppData\\Local\\Temp",
  },
};

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? undefined : process.argv[i + 1];
};
const from = (arg("from") ?? "mac") as Name;
const to = (arg("to") ?? "pc") as Name;
if (!(from in MACHINES) || !(to in MACHINES) || from === to) {
  console.log(
    "usage: --from mac|pc|rog --to mac|pc|rog (two different machines)",
  );
  process.exit(2);
}
const host = hostFor(process.platform, arg("host"));
if (host === null) {
  console.log("run this on the Mac or the PC (or name --host mac|pc|rog)");
  process.exit(2);
}
const cls = findShipClass(arg("class") ?? "claude-code");
if (cls === undefined) {
  console.log("no such Ship Class");
  process.exit(2);
}
const model = arg("model") ?? cls.cheapModel;
const started = Date.now();
const stamp = (): string => `+${Math.round((Date.now() - started) / 1000)}s`;
const say = (line: string): void => console.log(`${stamp()} ${line}`);

const word = `harbour${Math.floor(1000 + Math.random() * 9000)}`;
const QUESTION =
  "What was the code word in your task? Reply with only the code word, nothing else.";
const session = `p16tp${Date.now().toString(36)}`;
const machines = machinesInRun(host, from, to);
const sep = (m: Name): string => sepOf(OS_OF[m]);
const root = (m: Name): string => `${MACHINES[m].tmp}${sep(m)}${session}`;
const at = (m: Name, ...parts: string[]): string =>
  [root(m), ...parts].join(sep(m));
const fleetHome = (m: Name): string => at(m, "fleet-home");
const dock = (m: Name): string => at(m, "dock");

const hostEnv: Record<string, string | undefined> = { ...process.env };
for (const k of [
  "HC_SOCKET",
  "HC_TERMINAL_SOCKET",
  "HC_TERMINAL_ID",
  "HC_SCOPE",
])
  delete hostEnv[k];
hostEnv.HC_SESSION = session;
hostEnv.FLEET_HOME = fleetHome(host);

interface Run {
  code: number;
  out: string;
  err: string;
}
const QUIET =
  /post-quantum|store now, decrypt|server may need to be upgraded|^\*\* /;
const spawn = (
  program: string,
  args: string[],
  o: { input?: string; timeout?: number; cwd?: string } = {},
): Run => {
  const r = spawnSync(program, args, {
    env: hostEnv,
    encoding: "utf8",
    windowsHide: true,
    timeout: (o.timeout ?? 120) * 1000 + 30_000,
    ...(o.input === undefined ? {} : { input: o.input }),
    ...(o.cwd === undefined ? {} : { cwd: o.cwd }),
  });
  return {
    code: r.status ?? 1,
    out: (r.stdout ?? "").trim(),
    err: (r.stderr ?? "")
      .split(/\r?\n/)
      .filter((l) => !QUIET.test(l))
      .join("\n")
      .trim(),
  };
};
const hc = (
  args: string[],
  o: { input?: string; timeout?: number } = {},
): Run => spawn("hc", args, o);
/** Run a program on a machine: the host directly, the others through the host's private core. */
const on = (
  m: Name,
  argv: string[],
  o: { timeout?: number; cwd?: string; input?: string } = {},
): Run => {
  if (m === host)
    return spawn(argv[0] as string, argv.slice(1), {
      timeout: o.timeout,
      cwd: o.cwd,
      input: o.input,
    });
  return hc(
    [
      "exec",
      "--on",
      m,
      "--timeout",
      String(Math.min(o.timeout ?? 120, 600)),
      ...(o.cwd === undefined ? [] : ["--cwd", o.cwd]),
      ...(o.input === undefined ? [] : ["-i"]),
      "--",
      ...argv,
    ],
    { timeout: o.timeout, input: o.input },
  );
};
/** `on`, without blocking this process (so a watcher can run meanwhile). */
const onAsync = (
  m: Name,
  argv: string[],
  o: { timeout?: number; cwd?: string } = {},
): Promise<Run> => {
  const [program, args] =
    m === host
      ? [argv[0] as string, argv.slice(1)]
      : [
          "hc",
          [
            "exec",
            "--on",
            m,
            "--timeout",
            String(Math.min(o.timeout ?? 120, 600)),
            ...(o.cwd === undefined ? [] : ["--cwd", o.cwd]),
            "--",
            ...argv,
          ],
        ];
  return new Promise((resolve) => {
    const child = spawnChild(program, args, {
      env: hostEnv,
      windowsHide: true,
      ...(m === host && o.cwd !== undefined ? { cwd: o.cwd } : {}),
    });
    let out = "";
    let err = "";
    child.stdout?.on("data", (b: Buffer) => {
      out += b.toString("utf8");
    });
    child.stderr?.on("data", (b: Buffer) => {
      err += b.toString("utf8");
    });
    const timer = setTimeout(
      () => child.kill(),
      (o.timeout ?? 120) * 1000 + 30_000,
    );
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, out: out.trim(), err: err.trim() });
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ code: 1, out: "", err: String(e) });
    });
  });
};
const must = (r: Run, what: string): Run => {
  if (r.code !== 0)
    throw new Error(
      `${what} exited ${r.code}: ${(r.err || r.out).slice(0, 600)}`,
    );
  return r;
};
const writeOn = (m: Name, path: string, text: string): void => {
  must(
    hc(["file", "write", ...(m === host ? [] : ["--on", m]), path], {
      input: text,
    }),
    `write ${path} on ${m}`,
  );
};
const ssh = (m: Name, line: string): Run =>
  spawn(
    "ssh",
    ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", MACHINES[m].reach, line],
    {
      timeout: 90,
    },
  );
const git = (m: Name, cwd: string, ...args: string[]): Run =>
  must(on(m, ["git", ...args], { cwd }), `git ${args.join(" ")} on ${m}`);
const fleetctl = (
  m: Name,
  args: string[],
  o: { timeout?: number; cwd?: string } = {},
): Run =>
  on(m, ["fleetctl", ...args], { cwd: o.cwd ?? dock(m), timeout: o.timeout });
/** A terminal on a machine, as the host's core names it. */
const addr = (m: Name, t: string): string => terminalAddress(host, m, t);

interface Term {
  state?: string;
  status?: string | { state?: string };
  turn?: number;
}
const getTerm = (address: string): Term | null => {
  const r = hc(["get", address, "--json"]);
  if (r.code !== 0) return null;
  try {
    return JSON.parse(r.out) as Term;
  } catch {
    return null;
  }
};
/** fleetctl's own reading of the terminal: idle, working, blocked, exited, ... */
const statusOf = (t: Term | null): string =>
  t === null ? "gone" : agentState(t as unknown as Terminal);

/** Wait until the agent is idle with a turn past `afterTurn`; Escape any prompt. */
async function waitTurn(
  address: string,
  afterTurn: number,
  ms: number,
): Promise<number> {
  const deadline = Date.now() + ms;
  const seen: string[] = [];
  for (;;) {
    const t = getTerm(address);
    const s = statusOf(t);
    if (seen.at(-1) !== s) seen.push(s);
    if (s === "idle" && (t?.turn ?? 0) > afterTurn) return t?.turn ?? 0;
    if (s === "blocked") {
      say("  the agent is blocked (a prompt); pressing esc");
      hc(["keys", address, "esc"]);
      await new Promise((r) => setTimeout(r, 2000));
    }
    if (s === "finished" || s === "exited" || s === "gone" || s === "error")
      throw new Error(`the agent went ${seen.join(" -> ")}`);
    if (Date.now() > deadline)
      throw new Error(
        `still ${seen.join(" -> ")} after ${ms / 1000} s: ${JSON.stringify(t)}`,
      );
    await new Promise((r) => setTimeout(r, 1500));
  }
}
const screen = (address: string): string => hc(["read", address]).out;
const tail = (text: string, n: number): string =>
  text
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim() !== "")
    .slice(-n)
    .map((l) => `  | ${l}`)
    .join("\n");
const ledgerLines = (m: Name, kind: string): string[] => {
  const ledger = at(m, "dock", ".fleet", "ledger", "events.jsonl");
  const read = hc(["file", "read", ...(m === host ? [] : ["--on", m]), ledger]);
  return read.out.split(/\r?\n/).filter((l) => l.includes(`"${kind}"`));
};
const teleportLines = (m: Name): string[] => ledgerLines(m, "ship.teleport");
/** The native session id dispatch recorded on the source. */
const sessionId = (): string | null => {
  const line = ledgerLines(from, "ship.session").at(-1);
  const id = line?.match(/"session":"([^"]+)"/)?.[1];
  return id ?? null;
};
/** Remove the native session files this run left in the real homes (copied or written). */
// Claude Code project folders are named after the folder (claudeProjectFolder), so every one
// this run made holds its unique session name. A Codex rollout records its folder, so every one
// this run made holds the session name in its text (also when dispatch never found its id).
const removeSessionFiles = (m: Name, id: string | null): string => {
  if (m === host) {
    const removed: string[] = [];
    const projects = join(homedir(), ".claude", "projects");
    if (existsSync(projects))
      for (const n of readdirSync(projects))
        if (n.includes(session)) {
          rmSync(join(projects, n), { recursive: true, force: true });
          removed.push(n);
        }
    const today = Date.now() - 2 * 86_400_000;
    const walk = (dir: string): void => {
      if (!existsSync(dir)) return;
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (
          (id !== null && e.name.includes(id)) ||
          (statSync(p).mtimeMs > today &&
            readFileSync(p, "utf8").includes(session))
        ) {
          rmSync(p, { force: true });
          removed.push(e.name);
        }
      }
    };
    walk(join(homedir(), ".codex", "sessions"));
    return `removed ${removed.length}: ${removed.join(", ")}`;
  }
  const posix = MACHINES[m].os === "posix";
  const parts = posix
    ? [
        `rm -rfv "$HOME/.claude/projects/"*${session}* 2>/dev/null`,
        `find "$HOME/.codex/sessions" -type f -mtime -2 -exec grep -l "${session}" {} + 2>/dev/null | while read -r f; do rm -f "$f" && echo "removed $f"; done`,
      ]
    : [
        `for /d %d in ("%USERPROFILE%\\.claude\\projects\\*${session}*") do @(rmdir /s /q "%d" && echo removed %d)`,
        `for /f "delims=" %f in ('findstr /s /m /c:"${session}" "%USERPROFILE%\\.codex\\sessions\\*.jsonl" 2^>nul') do @(del /q "%f" && echo removed %f)`,
      ];
  const r = ssh(m, parts.join(posix ? "; " : " & "));
  return `exit ${r.code}: ${r.out.replace(/\s+/g, " ").slice(0, 300)}`;
};

let ok = false;
const coresUp: Name[] = [];
let sourceTerm = "";
let targetTerm = "";
let nativeId: string | null = null;
say(
  `p16 teleport proof: ${from} -> ${to}, class ${cls.name}, model ${model}, private session ${session}`,
);
say(`code word ${word}`);
try {
  // 1. This branch's fleetctl, compiled into the run's folder and put first on each private
  //    core's PATH (so the teleport's own calls on the target run it too); then the private
  //    cores, each with a throwaway fleet home.
  mkdirSync(fleetHome(host), { recursive: true });
  coresUp.push(host);
  const bin = at(host, "bin");
  const label = `${spawn("git", ["rev-parse", "--short", "HEAD"]).out} proof`;
  const BUILD_TARGET = {
    win: ["bun-windows-x64", join(bin, "fleetctl.exe")],
    mac: ["bun-darwin-arm64", join(bin, "mac", "fleetctl")],
  } as const;
  const builds = buildsFor(machines).map((b) => BUILD_TARGET[b]);
  // The folder the host's own core finds fleetctl in: the Windows build, or the Mac's.
  const hostBin = OS_OF[host] === "win" ? bin : join(bin, "mac");
  for (const [target, file] of builds) {
    mkdirSync(dirname(file), { recursive: true });
    must(
      spawn(
        process.execPath,
        [
          "build",
          "--compile",
          `--target=${target}`,
          "--define",
          `FLEET_BUILD=${JSON.stringify(label)}`,
          "src/cli.ts",
          "--outfile",
          file,
        ],
        { cwd: join(import.meta.dir, ".."), timeout: 300 },
      ),
      `compile fleetctl for ${target}`,
    );
  }
  if (host === "mac")
    spawn("codesign", ["--force", "-s", "-", join(bin, "mac", "fleetctl")]);
  hostEnv.PATH = `${hostBin}${pathListSep(host)}${hostEnv.PATH ?? ""}`;
  say(
    `compiled this branch's fleetctl (${label}) for ${builds.map((b) => b[0]).join(", ")}`,
  );
  for (const m of machines) {
    if (m === host) {
      must(hc(["server", "start"]), `hc server start on ${host}`);
    } else if (MACHINES[m].os === "posix") {
      coresUp.push(m);
      const rbin = at(m, "bin");
      must(ssh(m, `mkdir -p ${fleetHome(m)} ${rbin}`), `mkdir on ${m}`);
      must(
        spawn(
          "scp",
          [
            "-q",
            "-o",
            "BatchMode=yes",
            join(bin, "mac", "fleetctl"),
            `${MACHINES[m].reach}:${rbin}/fleetctl`,
          ],
          { timeout: 180 },
        ),
        `copy fleetctl to ${m}`,
      );
      must(
        ssh(
          m,
          `chmod +x ${rbin}/fleetctl && codesign --force -s - ${rbin}/fleetctl 2>/dev/null; export PATH="${rbin}:$HOME/.local/bin:$HOME/.bun/bin:/usr/local/bin:/opt/homebrew/bin:$PATH" HC_SESSION=${session} FLEET_HOME=${fleetHome(m)}; unset HC_SOCKET HC_TERMINAL_SOCKET HC_TERMINAL_ID HC_SCOPE; hc server start`,
        ),
        `start the private core on ${m}`,
      );
    } else {
      coresUp.push(m);
      const rbin = at(m, "bin");
      must(ssh(m, `mkdir "${fleetHome(m)}" "${rbin}"`), `mkdir on ${m}`);
      must(
        spawn(
          "scp",
          [
            "-q",
            "-o",
            "BatchMode=yes",
            join(bin, "fleetctl.exe"),
            `${MACHINES[m].reach}:/${rbin.replaceAll("\\", "/")}/fleetctl.exe`,
          ],
          { timeout: 180 },
        ),
        `copy fleetctl to ${m}`,
      );
      must(
        ssh(
          m,
          `set "PATH=${rbin};%PATH%" && set "HC_SESSION=${session}" && set "FLEET_HOME=${fleetHome(m)}" && hc server start`,
        ),
        `start the private core on ${m}`,
      );
    }
    say(`private core ${session} up on ${m}; fleet home ${fleetHome(m)}`);
  }
  for (const m of machines)
    if (m !== host)
      must(
        hc([
          "machine",
          "add",
          MACHINES[m].reach,
          "--name",
          m,
          "--session",
          session,
          "--json",
        ]),
        `add ${m} to the ${host}'s private core`,
      );
  if (from !== host)
    must(
      on(from, [
        "hc",
        "machine",
        "add",
        MACHINES[to].reach,
        "--name",
        to,
        "--session",
        session,
        "--json",
      ]),
      `add ${to} to ${from}'s private core`,
    );
  const seen = on(to, ["fleetctl", "--version"]);
  say(
    `${to}'s fleetctl ${seen.out}; ${from}'s fleetctl ${on(from, ["fleetctl", "--version"]).out}`,
  );
  const probe = must(
    on(from, [
      "hc",
      "exec",
      "--on",
      to,
      "--",
      "fleetctl",
      "sector",
      "here",
      "--json",
    ]),
    `${from} reaches ${to}`,
  );
  if (!probe.out.includes("fleet") && probe.out === "")
    throw new Error(`${from} could not read ${to}'s fleetctl`);
  say(`${from}'s private core reaches ${to}'s private core`);

  // 2. A throwaway repository: a bare origin on the target, the source's copy pushing to it over ssh.
  const origin = at(to, "origin.git");
  git(to, root(to), "init", "-q", "--bare", origin);
  git(from, root(from), "init", "-q", "-b", "main", dock(from));
  const setUser = (m: Name): void => {
    git(m, dock(m), "config", "user.email", "proof@example.invalid");
    git(m, dock(m), "config", "user.name", "proof");
    git(m, dock(m), "config", "core.autocrlf", "false");
  };
  setUser(from);
  writeOn(from, at(from, "dock", "a.txt"), "a\n");
  writeOn(from, at(from, "dock", ".gitignore"), "node_modules/\n.remember/\n");
  git(from, dock(from), "add", "a.txt", ".gitignore");
  git(from, dock(from), "commit", "-q", "-m", "init");
  if (MACHINES[to].os === "win") {
    const p = origin.replaceAll("\\", "/");
    git(
      from,
      dock(from),
      "remote",
      "add",
      "origin",
      `${MACHINES[to].reach}:origin.git`,
    );
    git(
      from,
      dock(from),
      "config",
      "remote.origin.uploadpack",
      `git upload-pack ${p} & rem`,
    );
    git(
      from,
      dock(from),
      "config",
      "remote.origin.receivepack",
      `git receive-pack ${p} & rem`,
    );
  } else
    git(
      from,
      dock(from),
      "remote",
      "add",
      "origin",
      `${MACHINES[to].reach}:${origin}`,
    );
  git(from, dock(from), "push", "-q", "-u", "origin", "main");
  git(to, root(to), "clone", "-q", origin, dock(to));
  setUser(to);
  say(
    `throwaway repository on ${from}, pushed to its origin on ${to} and cloned there`,
  );

  for (const m of [from, to]) {
    must(fleetctl(m, ["commission", dock(m)]), `fleetctl commission on ${m}`);
    const plan = at(m, "plan.json");
    writeOn(m, plan, JSON.stringify(SAMPLE_PLAN));
    must(fleetctl(m, ["plan", "import", plan]), `fleetctl plan import on ${m}`);
    must(
      fleetctl(m, [
        "task",
        "add",
        "--parent",
        SHIP,
        "--id",
        TASK,
        "--title",
        "Remember a code word",
        "--desc",
        m === from
          ? `This is a teleport proof. The code word is ${word}. Remember it: you will be asked for it later, possibly on another machine. Reply with the single word noted. Do not run any command, read any file or change anything, now or later. Try it: 1. Reply with the single word noted. 2. When asked for the code word, reply with only the code word.`
          : "This is a teleport proof. The Commander arrives here from another machine. Try it: 1. Answer the one question you are asked.",
      ]),
      `fleetctl task add on ${m}`,
    );
  }
  say(
    `commissioned on ${from} and ${to}; task ${TASK} in both plans (the code word only on ${from})`,
  );

  // 3. A real Commander on the source, first turn done.
  const dispatched = await onAsync(
    from,
    [
      "fleetctl",
      "dispatch",
      TASK,
      "--class",
      cls.name,
      "--model",
      model,
      "--no-window",
      "--ready-timeout",
      "180",
      "--json",
    ],
    { cwd: dock(from), timeout: 300 },
  );
  const d = JSON.parse(
    must(dispatched, `fleetctl dispatch on ${from}`)
      .out.split(/\r?\n/)
      .filter((l) => l.trim() !== "")
      .join("\n"),
  ) as { address: string; berth?: { path?: string }; warnings?: string[] };
  sourceTerm = addr(from, d.address);
  nativeId = sessionId();
  say(
    `${from} ledger: ${ledgerLines(from, "ship.session").at(-1) ?? "no ship.session"}`,
  );
  say(
    `dispatched ${cls.name} on ${from} as ${sourceTerm} in ${d.berth?.path ?? "?"}`,
  );
  for (const w of d.warnings ?? []) say(`  dispatch warned: ${w}`);
  const turn1 = await waitTurn(sourceTerm, 0, 300_000);
  say(
    `first turn done on ${from} (turn ${turn1}); its screen ends:\n${tail(screen(sourceTerm), 8)}`,
  );

  // 4. Teleport.
  const t = await onAsync(
    from,
    ["fleetctl", "teleport", TASK, "--to", to, "--repo", dock(from), "--json"],
    { cwd: dock(from), timeout: 600 },
  );
  if (t.err !== "") say(`teleport said on stderr:\n${tail(t.err, 12)}`);
  must(t, `fleetctl teleport on ${from}`);
  const r = JSON.parse(t.out) as {
    outcome?: string;
    how?: string;
    terminal?: string;
    berth?: string;
    from?: string;
    to?: string;
    id?: string;
    warnings?: string[];
  };
  say(`fleetctl teleport: ${JSON.stringify(r)}`);
  if (r.how !== "resume")
    throw new Error(
      `the target did not resume the conversation (how ${r.how})`,
    );
  targetTerm = addr(to, String(r.terminal).replace(/^.*\//, ""));
  for (const l of teleportLines(from)) say(`${from} ledger: ${l}`);
  for (const l of teleportLines(to)) say(`${to} ledger: ${l}`);

  // 5. The source has no live Commander left; the target's answers from the moved conversation.
  const left = getTerm(sourceTerm);
  say(`${from}'s old terminal ${sourceTerm}: ${statusOf(left)}`);
  if (left !== null && left.state === "live")
    throw new Error(`the old terminal on ${from} is still live`);
  const turn2 = await waitTurn(targetTerm, 0, 240_000);
  say(
    `the Commander on ${to} (${targetTerm}) finished the resume message (turn ${turn2})`,
  );
  must(hc(["send", targetTerm, QUESTION]), "send the question");
  await waitTurn(targetTerm, turn2, 300_000);
  const s2 = screen(targetTerm);
  say(`after the question, ${to}'s screen ends:\n${tail(s2, 12)}`);
  const q = s2.lastIndexOf(QUESTION.slice(0, 40));
  if (q < 0) throw new Error("the question is not on the screen");
  if (
    !s2
      .slice(q + QUESTION.length)
      .toLowerCase()
      .includes(word)
  )
    throw new Error(`the answer after the question does not hold ${word}`);
  say(
    `the Commander on ${to} answered ${word}, which ${to} was never sent: it kept its conversation`,
  );

  // 6. Activated once: a repeat changes nothing.
  const again = on(
    from,
    ["fleetctl", "teleport", TASK, "--to", to, "--repo", dock(from), "--json"],
    { cwd: dock(from), timeout: 300 },
  );
  const a = JSON.parse(again.out || "{}") as {
    outcome?: string;
    warnings?: string[];
  };
  say(
    `repeat teleport exited ${again.code}: outcome ${a.outcome}; ${a.warnings?.[0] ?? again.err}`,
  );
  if (again.code !== 0 || a.outcome !== "already")
    throw new Error("a repeat teleport was not refused as already done");
  ok = true;
} catch (e) {
  say(`FAIL: ${e instanceof Error ? e.message : String(e)}`);
  for (const term of [sourceTerm, targetTerm])
    if (term !== "") say(`${term}'s screen ends:\n${tail(screen(term), 20)}`);
} finally {
  // Tear down on both machines, stop every private core, remove every temporary folder.
  for (const m of [to, from])
    if (coresUp.includes(m)) {
      const td = fleetctl(m, ["teardown", TASK, "--force"], { timeout: 180 });
      say(
        `teardown on ${m} exited ${td.code}: ${(td.out || td.err).split("\n").at(-1) ?? ""}`,
      );
    }
  for (const m of [from, to])
    if (coresUp.includes(m))
      say(
        `this run's native session files on ${m}: ${removeSessionFiles(m, nativeId)}`,
      );
  for (const m of coresUp.filter((x) => x !== host)) {
    hc(["machine", "rm", m]);
    const stop =
      MACHINES[m].os === "posix"
        ? ssh(
            m,
            `export PATH="$HOME/.local/bin:$PATH" HC_SESSION=${session}; hc server stop; sleep 1; rm -rf ${root(m)} "$HOME/.local/state/herdr-core/${session}"`,
          )
        : ssh(
            m,
            `set "HC_SESSION=${session}" && hc server stop & timeout /t 2 >nul & rmdir /s /q "${root(m)}" & rmdir /s /q "%LOCALAPPDATA%\\herdr-core\\${session}"`,
          );
    say(
      `private core on ${m} stopped, its folders removed (exit ${stop.code})`,
    );
  }
  if (coresUp.includes(host)) {
    hc(["server", "stop"]);
    await new Promise((r) => setTimeout(r, 2000));
    const left: string[] = [];
    for (const dir of [
      root(host),
      coreStateDir(
        OS_OF[host],
        {
          LOCALAPPDATA: process.env.LOCALAPPDATA,
          XDG_STATE_HOME: process.env.XDG_STATE_HOME,
        },
        homedir(),
        session,
      ),
    ]) {
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
      } catch {
        left.push(dir);
      }
    }
    say(
      `private core on ${host} stopped, its folders removed${left.length > 0 ? `, except ${left.join(", ")}` : ""}`,
    );
  }
  say(`RESULT ${ok ? "PASS" : "FAIL"}`);
}
process.exit(ok ? 0 : 1);
