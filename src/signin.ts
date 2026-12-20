// `fleetctl signin <class>` (task P10.SS1.SH1.T96): sign a harness in where its workers will
// read the sign-in. The sign-in runs in a herdr terminal with the same environment a worker of
// that class gets (src/adapters.ts), so it lands in the same store whatever shell the owner or
// the First Mate typed the command in (an ssh session, a tmux started from ssh, a local one).
//
// The flow, with no typing into a terminal:
//   fleetctl signin antigravity              starts agy, chooses "Continue with Google" and
//                                            prints Google's link on one line
//   (the owner opens the link in Chrome, already signed in to Google, allows, copies the code)
//   fleetctl signin antigravity --code <c>   types the code into agy and says whether it took
//   fleetctl signin antigravity --check      asks agy one question as a worker would
//
// The code is typed, not pasted: agy 1.5's code box garbles a bracketed paste (the same code
// that is accepted typed key by key is "Malformed auth code" pasted, read on the Mac 16 Dec),
// and herdr's `terminal.send` always pastes. `terminal.keys` cannot type `_` or other shifted
// symbols, which Google codes may hold, so the code goes through `hc attach` on a pseudo
// terminal, which types exactly the bytes it is given. No password passes through FleetCommand;
// the code is used once and is not stored or printed.
// Standard library only.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import {
  AGY_FILE_TOKEN_ENV,
  findShipClass,
  type ShipClass,
} from "./adapters.ts";
import { agyProbeEnv, agySignedOutHere } from "./agy-guard.ts";
import type { HcClient } from "./herdr/client.ts";
import { createTerminalOps } from "./herdr/terminal.ts";
import { type FoundProgram, findProgram } from "./program-path.ts";
import { type SectorCommandOptions, withClient } from "./sector.ts";

export const SIGNIN_USAGE =
  "Usage: fleetctl signin antigravity [--code <code>|--code -] [--check] [--json]";

/** The label on a sign-in terminal; its value is the class. */
export const SIGNIN_LABEL = "fleet.signin";

/** The terminal name of a class's sign-in. */
export const signinTerminalName = (cls: string) => `signin-${cls}`;

/** What agy's sign-in terminal shows, read from its screen. */
export type SigninScreen =
  | { kind: "menu" } // "Select login method"
  | { kind: "url"; url: string } // waiting for the code
  | { kind: "error"; message: string } // "Got an error: ..."
  | { kind: "signed-in" } // agy's own prompt: nothing about signing in is left
  | { kind: "starting" };

/**
 * Reads agy 1.5's sign-in screen. The link is printed between two rules and wrapped at the
 * terminal's width; it is joined back into one line.
 */
export function readSigninScreen(screen: string): SigninScreen {
  const lines = screen.split(/\r?\n/);
  const err = lines.find((l) => l.includes("Got an error:"));
  if (err !== undefined)
    return {
      kind: "error",
      message: err.slice(err.indexOf("Got an error:") + 13).trim(),
    };
  const at = lines.findIndex((l) => l.includes("Open the URL below"));
  if (at >= 0) {
    const rule = (l: string) => /^\s*─{5,}\s*$/.test(l);
    const start = lines.findIndex((l, i) => i > at && rule(l));
    const end = lines.findIndex((l, i) => i > start && rule(l));
    if (start >= 0 && end > start) {
      const url = lines
        .slice(start + 1, end)
        .map((l) => l.trim())
        .join("");
      if (url.startsWith("https://")) return { kind: "url", url };
    }
    return { kind: "starting" };
  }
  if (screen.includes("Select login method")) return { kind: "menu" };
  if (/not signed in|signing in/i.test(screen)) return { kind: "starting" };
  // agy's prompt after a sign-in (or when it was signed in already).
  if (/Type your message|\? for shortcuts|gemini-|ctrl\+c/i.test(screen))
    return { kind: "signed-in" };
  return { kind: "starting" };
}

/** What the unattended check found. */
export interface SigninCheck {
  signedIn: boolean;
  /** One line: what the harness answered or why it could not. */
  detail: string;
}

export interface SigninOptions extends SectorCommandOptions {
  /** Finds a program (default findProgram). */
  findProgram?: (program: string) => FoundProgram;
  /** Runs the check: argv and environment in, exit status and output back. Default spawnSync. */
  runCheck?: (
    argv: string[],
    env: Record<string, string>,
  ) => { status: number | null; output: string };
  /** Types text into a terminal as keystrokes, not a paste. Default: `hc attach` on a pseudo terminal. */
  typeInto?: (terminal: string, text: string) => string | null;
  /** Reads `--code -` from standard input. Default: all of it. */
  readStdin?: () => string;
  /** Running agy processes that keep the sign-in in the Keychain. Default: keychainAgy(). */
  keychainAgy?: () => KeychainAgy[];
  sleep?: (ms: number) => Promise<void>;
  /** True when the worker sign-in file is missing here, so --check must not start agy. Default: looks at the file. */
  signedOutHere?: () => boolean;
  /** How long to wait for agy's screens, in ms. Default 30000. */
  waitMs?: number;
}

/** A running agy that keeps its sign-in in the Keychain, not in the file workers read. */
export interface KeychainAgy {
  pid: number;
  /** When it started, as ps prints it. */
  started: string;
}

/** The variables that put agy in its file mode: the switch, or any sign of an ssh session. */
const FILE_MODE_VARS = [
  AGY_FILE_TOKEN_ENV,
  "SSH_TTY",
  "SSH_CONNECTION",
  "SSH_CLIENT",
];

/**
 * Running agy processes (agy or agy-bin, not the shell of a wrapper) that have none of the
 * file-mode variables, read with `ps` (macOS shows a process's environment to its owner).
 * Task P10.SS1.SH1.T96: such a process, left running in a terminal, refreshes its token into the
 * Keychain about once an hour and removes the file workers read. Other systems: none.
 */
export function keychainAgy(platform = process.platform): KeychainAgy[] {
  if (platform !== "darwin") return [];
  const list = spawnSync("ps", ["-axo", "pid=,lstart=,command="], {
    encoding: "utf8",
    windowsHide: true,
  });
  const found: KeychainAgy[] = [];
  for (const line of (list.stdout ?? "").split("\n")) {
    // pid, then lstart (5 words: Wed Dec 16 16:32:26 2026), then the command.
    const m = line
      .trim()
      .match(/^(\d+)\s+(\S+\s+\S+\s+\S+\s+\S+\s+\S+)\s+(\S+)/);
    if (m === null) continue;
    const prog = (m[3] as string).split("/").at(-1);
    if (prog !== "agy" && prog !== "agy-bin") continue;
    const env =
      spawnSync("ps", ["eww", "-o", "command=", "-p", m[1] as string], {
        encoding: "utf8",
        windowsHide: true,
      }).stdout ?? "";
    const words = env.split(/\s+/);
    if (FILE_MODE_VARS.some((v) => words.some((w) => w.startsWith(`${v}=`))))
      continue;
    found.push({ pid: Number(m[1]), started: m[2] as string });
  }
  return found;
}

/** The warning lines for Keychain-mode agy processes. */
export function keychainWarning(list: KeychainAgy[]): string[] {
  return list.map(
    (p) =>
      `warning: agy process ${p.pid} (started ${p.started}) keeps its sign-in in the Keychain; while it runs it removes the file sign-in workers read at its next token refresh (about hourly). Quit it (/quit in its terminal) and sign in again with fleetctl signin antigravity.`,
  );
}

/** Words in agy's output that mean it is not signed in. */
const NOT_SIGNED_IN = [
  "not logged in",
  "not signed in",
  "authentication required",
  "please sign in",
  "please log in",
  "authentication failed",
];

function defaultRunCheck(
  argv: string[],
  env: Record<string, string>,
): { status: number | null; output: string } {
  const r = spawnSync(argv[0] as string, argv.slice(1), {
    encoding: "utf8",
    env: { ...agyProbeEnv(), ...env },
    // No standard input: the harness must not wait for a person to paste a code.
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 45_000,
    windowsHide: true,
  });
  return {
    status: r.status,
    output: `${r.stdout ?? ""}${r.stderr ?? ""}${r.error ? String(r.error) : ""}`,
  };
}

/**
 * Types `text` into a herdr terminal through `hc attach` on a pseudo terminal (`script`), then
 * detaches with ctrl+\. Returns null when it worked, else what went wrong.
 */
export function attachTypeInto(terminal: string, text: string): string | null {
  const hc = findProgram("hc").path;
  if (hc === null) return "the hc program was not found";
  // macOS script: script -q <file> <command...>; Linux (util-linux): script -qc "<command>" <file>.
  const argv =
    process.platform === "darwin"
      ? ["script", "-q", "/dev/null", hc, "attach", terminal]
      : ["script", "-qec", `'${hc}' attach ${terminal}`, "/dev/null"];
  const sh = `sleep 1; printf '%s' "$FC_TYPE"; sleep 1; printf '\\034'; sleep 1`;
  const r = spawnSync(
    "/bin/sh",
    [
      "-c",
      `(${sh}) | ${argv.map((a) => `'${a.replaceAll("'", "'\\''")}'`).join(" ")}`,
    ],
    {
      env: { ...process.env, FC_TYPE: text },
      stdio: ["ignore", "ignore", "pipe"],
      timeout: 20_000,
      windowsHide: true,
      encoding: "utf8",
    },
  );
  if (r.error) return String(r.error);
  return r.status === 0
    ? null
    : `hc attach ended with ${r.status}: ${(r.stderr ?? "").trim()}`;
}

/** Reads the check's result: signed in only when the harness ended well and said no sign-in words. */
export function readCheck(r: {
  status: number | null;
  output: string;
}): SigninCheck {
  const low = r.output.toLowerCase();
  const word = NOT_SIGNED_IN.find((w) => low.includes(w));
  const last =
    r.output
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l !== "")
      .at(-1) ?? "";
  if (word !== undefined)
    return { signedIn: false, detail: `not signed in (agy: "${word}")` };
  if (r.status === 0) return { signedIn: true, detail: `answered: ${last}` };
  return {
    signedIn: false,
    detail: `the check ended with ${r.status === null ? "no exit code (timed out)" : `exit code ${r.status}`}${last === "" ? "" : `: ${last}`}`,
  };
}

/** The environment a sign-in or check runs with: the class's own, as its workers get it. */
export function signinEnv(
  cls: ShipClass,
  found: FoundProgram,
): Record<string, string> {
  return { ...cls.env, PATH: found.pathEnv };
}

/** A Google authorization code: one line of URL-safe characters, as the callback page shows it. */
const CODE_SHAPE = /^[A-Za-z0-9/_\-.~]{10,512}$/;

interface Flags {
  json: boolean;
  check: boolean;
  code?: string;
  name?: string;
  error?: string;
}

function parseFlags(args: string[]): Flags {
  const f: Flags = { json: false, check: false };
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--json") f.json = true;
    else if (a === "--check") f.check = true;
    else if (a === "--code") {
      const v = args[++i];
      if (v === undefined) return { ...f, error: SIGNIN_USAGE };
      f.code = v;
    } else if (a.startsWith("--code=")) f.code = a.slice(7);
    else if (a.startsWith("-")) return { ...f, error: SIGNIN_USAGE };
    else rest.push(a);
  }
  if (rest.length !== 1) return { ...f, error: SIGNIN_USAGE };
  if (f.check && f.code !== undefined) return { ...f, error: SIGNIN_USAGE };
  return { ...f, name: rest[0] as string };
}

/** `fleetctl signin <class> [--code <code>|--code -] [--check] [--json]`. */
export async function runSigninCommand(
  args: string[],
  o: SigninOptions,
): Promise<number> {
  const f = parseFlags(args);
  if (f.error !== undefined || f.name === undefined) {
    o.err(f.error ?? SIGNIN_USAGE);
    return 1;
  }
  const name = f.name;
  if (name !== "antigravity") {
    o.err(`fleetctl signin: no sign-in for "${name}"; known: antigravity`);
    return 1;
  }
  const cls = findShipClass(name);
  const found = (o.findProgram ?? ((p) => findProgram(p)))(cls.program);
  if (found.path === null) {
    o.err(
      `fleetctl signin: the ${cls.program} program was not found (looked in ${found.searched.join(", ")}); install it first`,
    );
    return 1;
  }
  const env = signinEnv(cls, found);
  const json = f.json;
  const emit = (obj: Record<string, unknown>, text: string[]) => {
    if (json) o.out(JSON.stringify({ class: name, ...obj }));
    else for (const l of text) o.out(l);
  };
  if (f.check) {
    // No --model: agy's own default, so a renamed model (agy 1.5.32 dropped the class's
    // cheap model) is not read as a failed sign-in.
    // Print mode with stdin closed: signed in, it answers and ends; not signed in, it prints
    // "Authentication required" and gives up after its own 60 s wait for a pasted code.
    // No worker sign-in file: agy would open a browser page and wait for a code nobody sees
    // (task P10.SS1.SH1.T185), so it is not started at all.
    const r: SigninCheck = (o.signedOutHere ?? (() => agySignedOutHere()))()
      ? {
          signedIn: false,
          detail: "not signed in (no worker sign-in file; agy was not started)",
        }
      : readCheck(
          (o.runCheck ?? defaultRunCheck)(
            [
              found.path,
              "-p",
              "Reply with the single word OK.",
              "--print-timeout",
              "30s",
            ],
            env,
          ),
        );
    const stray = (o.keychainAgy ?? keychainAgy)();
    emit(
      {
        signedIn: r.signedIn,
        detail: r.detail,
        store: storeOf(cls),
        keychainAgy: stray,
      },
      [
        r.signedIn
          ? `${name}: signed in where workers read it (${storeOf(cls)}); ${r.detail}`
          : `${name}: ${r.detail}; run: fleetctl signin ${name}`,
        ...keychainWarning(stray),
      ],
    );
    // A Keychain-mode agy will sign the workers out within the hour: not a pass.
    return r.signedIn && stray.length === 0 ? 0 : 1;
  }
  let code: string | undefined;
  if (f.code !== undefined) {
    code = (
      f.code === "-"
        ? (o.readStdin ?? (() => readFileSync(0, "utf8")))()
        : f.code
    ).trim();
    if (!CODE_SHAPE.test(code)) {
      o.err(
        "fleetctl signin: that is not an authorization code (one line of letters, digits and / _ - .); copy the whole code the page shows",
      );
      return 1;
    }
  }
  const sleep =
    o.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const waitMs = o.waitMs ?? 30_000;
  return withClient(
    o,
    json,
    async (client) => {
      const ops = createTerminalOps(client);
      const screenOf = async (t: string) =>
        readSigninScreen((await ops.read(t)).text);
      /** Waits until the screen is one of `kinds`, pressing enter on the menu and on an error. */
      const settle = async (
        t: string,
        kinds: SigninScreen["kind"][],
      ): Promise<SigninScreen> => {
        const until = Date.now() + waitMs;
        let s = await screenOf(t);
        while (!kinds.includes(s.kind) && Date.now() < until) {
          // The menu starts on "1. Continue with Google"; an error goes back to the menu on a key.
          if (s.kind === "menu" || s.kind === "error")
            await ops.keys(t, ["enter"]);
          await sleep(1000);
          s = await screenOf(t);
        }
        return s;
      };
      const live = await findLive(client, name);
      if (code !== undefined) {
        if (live === undefined) {
          o.err(
            `fleetctl signin: no ${name} sign-in is open; run: fleetctl signin ${name}`,
          );
          return 1;
        }
        const before = await screenOf(live);
        if (before.kind !== "url") {
          o.err(
            `fleetctl signin: the sign-in in ${live} is not waiting for a code (${before.kind}); run: fleetctl signin ${name}`,
          );
          return 1;
        }
        // Empty the code box first (ctrl+u), so nothing typed there before spoils the code.
        await ops.keys(live, ["ctrl+u"]);
        const typed = (o.typeInto ?? attachTypeInto)(live, code);
        if (typed !== null) {
          o.err(`fleetctl signin: could not type the code: ${typed}`);
          return 1;
        }
        await ops.keys(live, ["enter"]);
        await sleep(2000);
        const after = await settle(live, ["error", "signed-in"]);
        if (after.kind === "signed-in") {
          // Leave agy: the terminal finishes and the next sign-in starts fresh.
          await ops.send(live, "/quit", { force: true }).catch(() => undefined);
          emit({ signedIn: true, address: live, store: storeOf(cls) }, [
            `${name}: signed in (${storeOf(cls)}); check it: fleetctl signin ${name} --check`,
          ]);
          return 0;
        }
        // A wrong or used code: show a fresh link for the next try.
        const again =
          after.kind === "error" ? await settle(live, ["url"]) : after;
        const message =
          after.kind === "error" ? after.message : `agy shows ${after.kind}`;
        emit(
          {
            signedIn: false,
            address: live,
            error: message,
            url: again.kind === "url" ? again.url : null,
          },
          [
            `${name}: the code was not accepted: ${message}`,
            ...(again.kind === "url"
              ? ["Open this new link, allow, and send the new code:", again.url]
              : []),
          ],
        );
        return 1;
      }
      let address = live;
      let started = false;
      if (address === undefined) {
        const r = await ops.run([found.path as string, ...cls.args], {
          name: signinTerminalName(name),
          // Not kept: once agy ends the terminal finishes and a new sign-in can start.
          outlive_parent: true,
          no_notify: true,
          labels: { [SIGNIN_LABEL]: name },
          env,
        });
        address = r.address;
        started = true;
      }
      const s = await settle(address, ["url", "signed-in"]);
      if (s.kind === "signed-in") {
        await ops
          .send(address, "/quit", { force: true })
          .catch(() => undefined);
        emit({ address, started, signedIn: true, url: null }, [
          `${name}: agy is signed in already in its worker store; check it: fleetctl signin ${name} --check`,
        ]);
        return 0;
      }
      if (s.kind !== "url") {
        emit({ address, started, signedIn: false, url: null }, [
          `${name}: the sign-in in terminal ${address} did not show Google's link yet (${s.kind}); look at it with: hc read ${address}`,
        ]);
        return 1;
      }
      emit({ address, started, signedIn: false, url: s.url }, [
        `${started ? "started" : "reopened"} the ${name} sign-in in terminal ${address}. Open this link in Chrome signed in as the owner and allow:`,
        s.url,
        `Then send the code the page shows: fleetctl signin ${name} --code <code>`,
        ...keychainWarning((o.keychainAgy ?? keychainAgy)()),
      ]);
      return 0;
    },
    "signin",
  );
}

/** The live sign-in terminal of a class, if one is open. */
async function findLive(
  client: HcClient,
  name: string,
): Promise<string | undefined> {
  const { terminals } = await client.call("terminal.list", {});
  return terminals.find(
    (t) => t.labels?.[SIGNIN_LABEL] === name && t.state !== "finished",
  )?.address;
}

/** Where the class keeps the sign-in, in words. */
function storeOf(cls: ShipClass): string {
  return cls.env?.[AGY_FILE_TOKEN_ENV] === "1"
    ? "agy's file store, not the Keychain"
    : "the program's own store";
}
