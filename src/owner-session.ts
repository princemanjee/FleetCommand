// `fleetctl owner-session -- <program> [args...]`: run a worker's program in the owner's macOS desktop session
// (task P10.SS1.SH1.T229).
//
// agy keeps the owner's sign-in in his login Keychain. herdr-core on the Mac may run in a session that cannot use
// the Keychain (it was started from ssh: `security` answers error 36, "User interaction is not allowed"), and every
// worker it starts inherits that session, so agy there saw no sign-in and showed "Select login method". Task
// P10.SS1.SH1.T96 worked round this with a second sign-in in a file; this replaces that. Here the program is started
// as a one-off launchd job in the owner's GUI domain (`launchctl bootstrap gui/<uid>`), where the Keychain is
// readable, with the worker's own terminal as its input and output. Proven on the Mac on 21 Dec 2026: agy started
// this way logged "ChainedAuth: authenticated via keyring" as the owner, with no sign-in shown.
//
// The hop stays in the terminal until the program ends and passes back its exit code. A resize (SIGWINCH) and an
// interrupt go on to the program; a hang-up or a stop ends the job. Where this session reads the Keychain, or off
// the Mac, the program simply runs here. With nobody logged in at the Mac's desktop there is no GUI domain: the hop
// fails at once with the reason and starts nothing, so no sign-in is ever shown.
// Standard library only.
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { loginKeychain } from "./agy-store.ts";
import { findProgram } from "./program-path.ts";

/** The launchd label of every hop's job; the hop's process id follows. */
export const OWNER_SESSION_PREFIX = "local.fleetcommand.owner-session.";

export const OWNER_SESSION_USAGE =
  "Usage: fleetctl owner-session -- <program> [args...]";

export interface OwnerSessionDeps {
  platform: NodeJS.Platform;
  uid: number;
  home: string;
  pid: number;
  cwd: string;
  env: Record<string, string | undefined>;
  tempDir: string;
  /** Runs a system tool with no standard input. */
  run: (argv: string[]) => { status: number | null; out: string };
  /** The terminal device on standard input (`/dev/ttys042`), or null. */
  tty: () => string | null;
  /** The full path of a program on this PATH, or null. */
  which: (program: string) => string | null;
  alive: (pid: number) => boolean;
  writeFile: (path: string, text: string) => void;
  removeFile: (path: string) => void;
  sleep: (ms: number) => Promise<void>;
  onSignal: (signal: string, fn: () => void) => void;
  /** Runs the program here, on this terminal; resolves to its exit code. */
  spawnDirect: (argv: string[]) => Promise<number>;
  err: (line: string) => void;
}

/** Variables that describe the hop's own session; launchd gives the job its own. */
const SESSION_VARS = new Set([
  "SECURITYSESSIONID",
  "XPC_SERVICE_NAME",
  "XPC_FLAGS",
  "__CFBundleIdentifier",
  "__CF_USER_TEXT_ENCODING",
  "LaunchInstanceID",
]);

const xml = (s: string) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");

const str = (s: string) => `<string>${xml(s)}</string>`;

/** The launchd job: the program on `tty`, run once, in `cwd`, with `env`. */
export function hopPlist(o: {
  label: string;
  argv: string[];
  cwd: string;
  env: Record<string, string>;
  tty: string;
}): string {
  const env = Object.entries(o.env)
    .map(([k, v]) => `<key>${xml(k)}</key>${str(v)}`)
    .join("");
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0"><dict>',
    `<key>Label</key>${str(o.label)}`,
    `<key>ProgramArguments</key><array>${o.argv.map(str).join("")}</array>`,
    `<key>WorkingDirectory</key>${str(o.cwd)}`,
    `<key>EnvironmentVariables</key><dict>${env}</dict>`,
    `<key>StandardInPath</key>${str(o.tty)}`,
    `<key>StandardOutPath</key>${str(o.tty)}`,
    `<key>StandardErrorPath</key>${str(o.tty)}`,
    "<key>RunAtLoad</key><true/>",
    "<key>ProcessType</key><string>Interactive</string>",
    "</dict></plist>",
    "",
  ].join("\n");
}

/** What `launchctl print` says of a job, from its top-level lines (one tab in). */
export function readJob(print: string): {
  running: boolean;
  runs: number;
  exitCode?: number;
} {
  const top = (key: string) =>
    print.match(new RegExp(`^\\t${key} = (.*)$`, "m"))?.[1]?.trim();
  const runs = Number(top("runs") ?? "0");
  const code = Number(top("last exit code"));
  return {
    running: top("state") === "running",
    runs: Number.isFinite(runs) ? runs : 0,
    ...(Number.isInteger(code) ? { exitCode: code } : {}),
  };
}

/** Removes jobs left by hops that died before they could. */
function clearStale(d: OwnerSessionDeps, domain: string): void {
  const list = d.run(["launchctl", "list"]).out;
  for (const line of list.split(/\r?\n/)) {
    const label = line.trim().split(/\s+/).at(-1) ?? "";
    if (!label.startsWith(OWNER_SESSION_PREFIX)) continue;
    const pid = Number(label.slice(OWNER_SESSION_PREFIX.length));
    if (!Number.isInteger(pid) || pid === d.pid || d.alive(pid)) continue;
    d.run(["launchctl", "bootout", `${domain}/${label}`]);
  }
}

/** How long the job may take to start, ms. */
const START_MS = 15_000;
const POLL_MS = 250;

/** Runs `argv` in the owner's desktop session when this one cannot read the Keychain; resolves to its exit code. */
export async function runOwnerSession(
  argv: string[],
  d: OwnerSessionDeps = defaultOwnerSessionDeps(),
): Promise<number> {
  if (argv.length === 0) {
    d.err(OWNER_SESSION_USAGE);
    return 1;
  }
  // Found as dispatch finds it (bug B21: a core started by launchd has only the system's PATH).
  const program = d.which(argv[0] as string);
  if (program === null) {
    d.err(`fleetctl owner-session: ${argv[0]} was not found`);
    return 127;
  }
  if (
    d.platform !== "darwin" ||
    d.run(["security", "show-keychain-info", loginKeychain(d.home)]).status ===
      0
  )
    return d.spawnDirect([program, ...argv.slice(1)]);
  const tty = d.tty();
  if (tty === null) {
    d.err(
      "fleetctl owner-session: standard input is not a terminal, so the program cannot be run in the owner's desktop session",
    );
    return 1;
  }
  const domain = `gui/${d.uid}`;
  clearStale(d, domain);
  const label = `${OWNER_SESSION_PREFIX}${d.pid}`;
  const target = `${domain}/${label}`;
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(d.env))
    if (v !== undefined && !SESSION_VARS.has(k)) env[k] = v;
  const plist = join(d.tempDir, `${label}.plist`);
  d.writeFile(
    plist,
    hopPlist({
      label,
      argv: [program, ...argv.slice(1)],
      cwd: d.cwd,
      env,
      tty,
    }),
  );
  const boot = d.run(["launchctl", "bootstrap", domain, plist]);
  if (boot.status !== 0) {
    d.removeFile(plist);
    d.err(
      `fleetctl owner-session: ${argv[0]} cannot reach the owner's sign-in: this session cannot read the login Keychain (error 36) and the owner's desktop session did not take the job (launchctl bootstrap ${domain} exited ${boot.status}${boot.out.trim() === "" ? "" : `: ${boot.out.trim()}`}); is anyone logged in at the Mac's desktop?`,
    );
    return 1;
  }
  let hungUp = 0;
  d.onSignal("SIGWINCH", () => {
    d.run(["launchctl", "kill", "SIGWINCH", target]);
  });
  d.onSignal("SIGINT", () => {
    d.run(["launchctl", "kill", "SIGINT", target]);
  });
  for (const [sig, code] of [
    ["SIGHUP", 129],
    ["SIGTERM", 143],
  ] as const)
    d.onSignal(sig, () => {
      hungUp = code;
    });
  let code = 1;
  let waited = 0;
  try {
    for (;;) {
      await d.sleep(POLL_MS);
      if (hungUp !== 0) {
        code = hungUp;
        break;
      }
      const p = d.run(["launchctl", "print", target]);
      if (p.status !== 0) break;
      const job = readJob(p.out);
      if (!job.running && job.runs >= 1) {
        code = job.exitCode ?? 1;
        break;
      }
      if (job.runs === 0) {
        waited += POLL_MS;
        if (waited >= START_MS) {
          d.err(
            `fleetctl owner-session: ${argv[0]} did not start in the owner's desktop session within ${START_MS / 1000} s`,
          );
          break;
        }
      }
    }
  } finally {
    d.run(["launchctl", "bootout", target]);
    d.removeFile(plist);
  }
  return code;
}

function runTool(argv: string[]): { status: number | null; out: string } {
  const r = spawnSync(argv[0] as string, argv.slice(1), {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 15_000,
    windowsHide: true,
  });
  return {
    status: r.error ? null : r.status,
    out: `${r.stdout ?? ""}${r.stderr ?? ""}`,
  };
}

/** `fleetctl owner-session -- <program> [args...]`. */
export function runOwnerSessionCommand(
  args: string[],
  err: (line: string) => void,
): Promise<number> {
  const argv = args[0] === "--" ? args.slice(1) : args;
  if (argv.length === 0 || (argv[0] as string).startsWith("-")) {
    err(OWNER_SESSION_USAGE);
    return Promise.resolve(1);
  }
  return runOwnerSession(argv, { ...defaultOwnerSessionDeps(), err });
}

export function defaultOwnerSessionDeps(): OwnerSessionDeps {
  const dir = join(tmpdir(), "fleet-owner-session");
  return {
    platform: process.platform,
    uid: process.getuid?.() ?? -1,
    home: process.env.HOME ?? homedir(),
    pid: process.pid,
    cwd: process.cwd(),
    env: process.env,
    tempDir: dir,
    run: runTool,
    tty: () => {
      // `tty` reads its standard input: this process's terminal.
      const r = spawnSync("tty", [], {
        encoding: "utf8",
        stdio: ["inherit", "pipe", "ignore"],
        windowsHide: true,
      });
      const t = (r.stdout ?? "").trim();
      return r.status === 0 && t.startsWith("/dev/") ? t : null;
    },
    which: (p) => (/[\\/]/.test(p) ? p : (Bun.which(p) ?? findProgram(p).path)),
    alive: (pid) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    },
    writeFile: (path, text) => {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(path, text, { mode: 0o600 });
    },
    removeFile: (path) => rmSync(path, { force: true }),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    onSignal: (sig, fn) => {
      process.on(sig as NodeJS.Signals, fn);
    },
    spawnDirect: async (argv) => {
      const child = Bun.spawn(argv, {
        stdio: ["inherit", "inherit", "inherit"],
        windowsHide: true,
      });
      return await child.exited;
    },
    err: (l) => console.error(l),
  };
}
