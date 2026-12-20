// The ACP host (task P20.SS1.SH1.T1, ADR 0008): `fleetctl acp-host --class <name>` runs an agent
// program that speaks ACP inside a herdr terminal, so dispatch, the inbox, sleep, teleport, the
// stale check and FleetView see an ordinary terminal.
//
//   - It starts the class's `acp.launch` on stdio and calls `initialize` (protocol 1, file system
//     and terminal off). A program without `loadSession` is refused at start with a plain reason,
//     since it could never be resumed.
//   - `session/load` with `--session <id>` (a resume), else `session/new` with the Berth as `cwd`.
//     The session id goes to `<berth>/.fleet/acp-session.json`, where dispatch finds it and
//     records `ship.session` (src/native-session.ts).
//   - Each line typed or pasted into the terminal (a brief, an inbox delivery, the owner) is one
//     `session/prompt`; Esc or Ctrl+C (herdr's interrupt) sends `session/cancel`.
//   - The program's text is printed as it comes, and the host reports OSC 7501 `working` while a
//     turn runs and `idle` when it ends, so herdr-core counts turns as for any other harness.
//
// Everything outside (stdin, stdout, the program, the clock) comes in through `HostIo`, so the
// tests drive it with plain strings and the fake ACP program.

import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { AcpClient, type AcpError, TurnText } from "./acp-client.ts";
import { berthHandler, type PermissionHandler } from "./acp-permission.ts";
import {
  AcpUsageCounter,
  berthUsageSink,
  type UsageSink,
  usageReading,
} from "./acp-usage.ts";
import {
  type AcpEntry,
  acpNotInstalled,
  findShipClass,
  type ShipClass,
  unwrapNpmShim,
} from "./adapters.ts";
import { flagString, parseArgs } from "./args.ts";
import { ACP_SESSION_FILE } from "./native-session.ts";
import { createPaneReporter, type PaneReporter } from "./pane-report.ts";
import { findProgram } from "./program-path.ts";
import { readSecret } from "./secret-store.ts";
import { getVersion } from "./version.ts";

export const ACP_HOST_USAGE = `Usage: fleetctl acp-host --class <name> [--session <id>] [--model <m>] [--cwd <dir>]
Runs the class's ACP agent program in this terminal: each line typed is a prompt, Esc or Ctrl+C cancels the turn.`;

/** How long a turn that ended with no text waits for late text, by default (ms). */
export const EMPTY_TURN_WAIT_MS = 5000;

/** Late text has all come once none has come for this long (ms). */
export const LATE_TEXT_QUIET_MS = 400;

/** How long a refusal stays on screen, reported as an error, before the host ends (ms). */
export const REFUSAL_HOLD_MS = 3000;

/** A running agent program. */
export interface ProgramHandle {
  /** Writes one line (a newline is added). */
  write(line: string): void;
  /** Each line it prints on stdout. */
  onLine(cb: (line: string) => void): void;
  /** What it prints on stderr. */
  onStderr(cb: (text: string) => void): void;
  /** When it ends: its exit code (null when killed by a signal) or why it could not start. */
  onExit(cb: (code: number | null, error?: string) => void): void;
  kill(): void;
}

export interface HostIo {
  /** Writes to the terminal. */
  out(text: string): void;
  /** Calls back with each chunk typed or pasted into the terminal; returns a stop function. */
  input(cb: (chunk: string) => void): () => void;
  /** Starts the program on stdio. */
  spawn(
    argv: string[],
    o: { cwd: string; env: Record<string, string> },
  ): ProgramHandle;
  /** Runs a probe to its end; its exit code (null when it could not start). */
  probe(argv: string[], env: Record<string, string>): Promise<number | null>;
  /** Starts a program that keeps running on its own (a gateway). */
  startDetached(argv: string[], env: Record<string, string>): void;
  /** Whether the program can be found (on PATH or as a path). */
  found(program: string): boolean;
  /** A secret's value from the secret store, or null when it is not stored. */
  secret?(name: string): Promise<string | null>;
  /** Writes the session file in the Berth. */
  writeSession(cwd: string, data: Record<string, unknown>): void;
  sleep(ms: number): Promise<void>;
  now(): number;
  /** The environment the program inherits. */
  env: Record<string, string>;
}

/** OSC 7501: tells herdr-core what the agent is doing. */
export function osc7501(state: string, msg?: string): string {
  const m =
    msg === undefined
      ? ""
      : // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters would end the OSC field
        `;msg=${msg.replace(/[;\x00-\x1f\x7f]/g, " ").slice(0, 200)}`;
  return `\x1b]7501;state=${state}${m}\x07`;
}

/** Turns bare line feeds into the terminal's line breaks. */
function crlf(text: string): string {
  return text.replace(/\r?\n/g, "\r\n");
}

// ---------------------------------------------------------------------------
// Input: keys and pastes into prompts and interrupts
// ---------------------------------------------------------------------------

export type InputEvent =
  | { kind: "submit"; text: string }
  | { kind: "interrupt" }
  | { kind: "echo"; text: string };

const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";

/**
 * Reads what the terminal sends. Enter submits the line; a bracketed paste (the host turns that
 * mode on) is taken whole, line breaks and all, so a brief of many lines is one prompt; a chunk
 * that holds several lines without brackets is a paste too. Esc alone or Ctrl+C is an interrupt.
 */
export class InputReader {
  private line = "";
  private pasting = false;
  private afterCr = false;

  feed(chunk: string): InputEvent[] {
    const events: InputEvent[] = [];
    let rest = chunk;
    // A chunk of several lines without brackets or keys is a paste: one prompt.
    const body = chunk.replace(/[\r\n]+$/, "");
    // biome-ignore lint/suspicious/noControlCharactersInRegex: Esc, Ctrl+C and backspace are keys, not paste
    const keys = /[\x1b\x03\x7f\b]/;
    if (!this.pasting && /[\r\n]/.test(body) && !keys.test(chunk)) {
      const text = body.replace(/\r\n?/g, "\n");
      this.line += text;
      events.push({ kind: "echo", text });
      if (body.length < chunk.length) events.push(...this.submit());
      return events;
    }
    while (rest.length > 0) {
      if (this.pasting) {
        const end = rest.indexOf(PASTE_END);
        const part = end === -1 ? rest : rest.slice(0, end);
        const text = part.replace(/\r\n?/g, "\n");
        this.line += text;
        if (text !== "") events.push({ kind: "echo", text });
        if (end === -1) return events;
        this.pasting = false;
        rest = rest.slice(end + PASTE_END.length);
        continue;
      }
      if (rest.startsWith(PASTE_START)) {
        this.pasting = true;
        rest = rest.slice(PASTE_START.length);
        continue;
      }
      const c = rest[0] as string;
      if (c === "\x1b") {
        // A key's escape sequence (arrows, function keys) is not an interrupt; Esc alone is.
        // biome-ignore lint/suspicious/noControlCharactersInRegex: an escape sequence starts with Esc
        const seq = /^\x1b(\[[0-9;?]*[ -/]*[@-~]|O.)/.exec(rest);
        if (seq !== null) {
          rest = rest.slice(seq[0].length);
          continue;
        }
        events.push({ kind: "interrupt" });
        this.line = "";
        rest = rest.slice(1);
        continue;
      }
      rest = rest.slice(1);
      // A line feed right after a carriage return is the same Enter.
      const sameEnter = c === "\n" && this.afterCr;
      this.afterCr = c === "\r";
      if (sameEnter) continue;
      if (c === "\x03") {
        events.push({ kind: "interrupt" });
        this.line = "";
      } else if (c === "\r" || c === "\n") {
        events.push(...this.submit());
      } else if (c === "\x7f" || c === "\b") {
        if (this.line.length > 0) {
          this.line = this.line.slice(0, -1);
          events.push({ kind: "echo", text: "\b \b" });
        }
      } else if (c >= " " || c === "\t") {
        this.line += c;
        events.push({ kind: "echo", text: c });
      }
    }
    return events;
  }

  private submit(): InputEvent[] {
    const text = this.line;
    this.line = "";
    return text.trim() === "" ? [] : [{ kind: "submit", text }];
  }
}

// ---------------------------------------------------------------------------
// The host
// ---------------------------------------------------------------------------

export class AcpHostRefusal extends Error {}

export interface HostOptions {
  cls: ShipClass;
  /** The Berth: the program's `cwd` and where the session file goes. */
  cwd: string;
  /** A recorded session to load in place of a new one. */
  session?: string;
  model?: string;
  /** Answers the program's permission requests (tests); by default the Task's Prompts tab, when in a Berth. */
  permission?: PermissionHandler;
  /** Takes each turn's token change (tests); by default the Task's ledger, when in a Berth. */
  usage?: UsageSink;
}

/** `~/` at the start of a path is the user's home. */
function expandHome(p: string, home = homedir()): string {
  return p === "~" ? home : p.startsWith("~/") ? join(home, p.slice(2)) : p;
}

/** The environment the program gets: the host's, the entry's, and its home folder. */
export function programEnv(
  entry: AcpEntry,
  base: Record<string, string>,
  home = homedir(),
): Record<string, string> {
  const env = { ...base, ...entry.env };
  if (entry.home !== undefined)
    env[entry.home.env] = expandHome(entry.home.dir, home);
  return env;
}

/**
 * One ACP program in one terminal. `start` refuses (AcpHostRefusal) with a plain reason, or
 * resolves once the session is ready and the host reports idle; `done` resolves with the
 * program's exit code when it ends.
 */
export class AcpHost {
  private client: AcpClient | undefined;
  private program: ProgramHandle | undefined;
  private sessionId = "";
  private turn: TurnText | undefined;
  private running = false;
  private loading = false;
  /** Whether `session/load` brought back any earlier message. */
  private history = false;
  /** Turns ended in this session, counting a loaded history as one. */
  private turns = 0;
  private counter: AcpUsageCounter | undefined;
  /** Whether `session/load` sent token totals (they carry the loaded history). */
  private loadedUsage = false;
  private readonly queue: string[] = [];
  private readonly reader = new InputReader();
  private readonly tools = new Set<string>();
  private stopInput: (() => void) | undefined;
  private exitResolve: ((code: number) => void) | undefined;
  readonly done: Promise<number>;
  private exited = false;
  /** Reports this host's state to herdr's pane when running inside Herdr (P20.SS3.SH1.T1). */
  private readonly pane: PaneReporter | null;
  /** Aborted when the program ends, so a prompt waiting for an answer stops waiting. */
  private readonly stopped = new AbortController();

  constructor(
    private readonly o: HostOptions,
    private readonly io: HostIo,
  ) {
    this.pane = createPaneReporter(io.env);
    this.done = new Promise((r) => {
      this.exitResolve = r;
    });
  }

  get session(): string {
    return this.sessionId;
  }

  private say(text: string): void {
    this.io.out(crlf(text));
  }

  private report(state: string, msg?: string): void {
    this.io.out(osc7501(state, msg));
    void this.pane?.report(state, msg);
  }

  private entry(): AcpEntry {
    const e = this.o.cls.acp;
    if (e === undefined)
      throw new AcpHostRefusal(
        `${this.o.cls.name} is not an ACP class (it has no acp entry), so the ACP host cannot run it`,
      );
    return e;
  }

  /** Starts the gateway when the flavour needs one and it does not answer. */
  private async gateway(env: Record<string, string>): Promise<void> {
    const g = this.entry().flavour?.needsGateway;
    if (g === undefined) return;
    if ((await this.io.probe(g.probe, env)) === 0) return;
    if (g.start === undefined)
      throw new AcpHostRefusal(
        `${this.o.cls.name} needs ${g.name} running and it does not answer; start it and dispatch again`,
      );
    this.say(`starting ${g.name}\n`);
    this.io.startDetached(g.start, env);
    const until = this.io.now() + (g.waitMs ?? 20_000);
    for (;;) {
      if ((await this.io.probe(g.probe, env)) === 0) return;
      if (this.io.now() >= until)
        throw new AcpHostRefusal(
          `${this.o.cls.name} needs ${g.name} running; it was started but did not answer within ${Math.round((g.waitMs ?? 20_000) / 1000)} s`,
        );
      await this.io.sleep(500);
    }
  }

  async start(): Promise<void> {
    const entry = this.entry();
    const [program, ...rest] = entry.launch;
    if (program === undefined)
      throw new AcpHostRefusal(
        `${this.o.cls.name}'s acp entry names no program`,
      );
    const needed = entry.requires ?? program;
    if (!this.io.found(needed))
      throw new AcpHostRefusal(acpNotInstalled(this.o.cls, needed));
    const env = programEnv(entry, this.io.env);
    if (entry.secretEnv !== undefined) {
      // The key comes from the secret store, never from a brief or a file.
      const key = await this.io.secret?.(entry.secretEnv.secret);
      if (key === undefined || key === null || key === "")
        throw new AcpHostRefusal(
          `${this.o.cls.name} is not signed in: no secret "${entry.secretEnv.secret}" is stored on this machine; ${this.o.cls.signinHint ?? "store it with fleetctl secret set"}`,
        );
      env[entry.secretEnv.env] = key;
    }
    await this.gateway(env);
    if (entry.home !== undefined) {
      try {
        mkdirSync(env[entry.home.env] as string, { recursive: true });
      } catch {
        // the program reports a folder it cannot use itself
      }
    }
    const cumulative = entry.flavour?.cumulativeText === true;
    this.program = this.io.spawn([program, ...rest], { cwd: this.o.cwd, env });
    const client = new AcpClient({
      write: (line) => this.program?.write(line),
      onUpdate: (_s, u) => {
        if (this.loading) {
          // A loaded session's history is not printed again; that it came is kept.
          // Token totals sent while loading carry that history: they only set the counter's base.
          if (u.kind === "usage" && usageReading(u.data) !== null)
            this.loadedUsage = true;
          if (
            u.kind === "text" ||
            (u.kind === "other" && u.update === "user_message_chunk")
          )
            this.history = true;
          return;
        }
        if (u.kind === "usage") {
          this.counter?.usage(u.data);
        } else if (u.kind === "text") {
          if (this.turn === undefined) this.turn = new TurnText(cumulative);
          const t = this.turn;
          const show = t.add(u.text, u.messageId);
          if (show !== "") this.say(show);
        } else if (
          u.kind === "tool" &&
          u.id !== undefined &&
          !this.tools.has(u.id) &&
          u.title !== ""
        ) {
          this.tools.add(u.id);
          this.say(`\n[${u.title}]\n`);
        }
      },
      onPermission: async (req) => {
        // A program in a Task's Berth has its prompt held on the Decisions page's Prompts tab (task
        // P21.SS1.SH1.T2); one run anywhere else has nobody to ask and is refused as before.
        const ask =
          this.o.permission ?? berthHandler(this.o.cwd, this.o.cls.name);
        if (ask === undefined) {
          this.say(
            `\n(${this.o.cls.name} asked permission for "${req.title}"; refused: permission prompts are not answered here yet)\n`,
          );
          return null;
        }
        this.say(
          `\n(${this.o.cls.name} asked permission for "${req.title}"; waiting for an answer on the Decisions page)\n`,
        );
        const r = await ask(req, this.stopped.signal);
        this.say(`\n(permission for "${req.title}": ${r.note})\n`);
        return r.optionId;
      },
      onNoise: (line) => this.say(`${line}\n`),
    });
    this.client = client;
    this.program.onLine((l) => client.feed(l));
    this.program.onStderr((t) => this.say(t));
    let startError: string | undefined;
    this.program.onExit((code, error) => {
      startError = error;
      this.stopped.abort();
      client.close(
        error === undefined
          ? `the program ended (exit code ${code ?? "none"})`
          : `the program could not start: ${error}`,
      );
      this.ended(code, error);
    });

    let init: Awaited<ReturnType<AcpClient["initialize"]>>;
    try {
      init = await client.initialize(getVersion());
    } catch (e) {
      throw new AcpHostRefusal(
        `${this.o.cls.name} did not answer initialize: ${startError ?? (e as Error).message}`,
      );
    }
    if (init.protocolVersion !== 1)
      throw new AcpHostRefusal(
        `${this.o.cls.name} speaks ACP protocol ${init.protocolVersion}, and the ACP host speaks protocol 1`,
      );
    if (!init.loadSession)
      throw new AcpHostRefusal(
        `${this.o.cls.name}'s program does not offer session/load (loadSession), which the ACP host needs to resume it after a stop; not started`,
      );
    try {
      if (this.o.session !== undefined) {
        this.loading = true;
        await client.loadSession(this.o.session, this.o.cwd);
        this.sessionId = this.o.session;
      } else this.sessionId = await client.newSession(this.o.cwd);
    } catch (e) {
      const what =
        this.o.session === undefined
          ? "a new session"
          : `session ${this.o.session}`;
      const signin =
        init.authMethods.length > 0
          ? ` (it offers sign-in: ${init.authMethods.map((a) => a.name ?? a.id).join(", ")}; sign in to it on this machine)`
          : "";
      throw new AcpHostRefusal(
        `${this.o.cls.name} could not open ${what}: ${(e as AcpError).message}${signin}`,
      );
    } finally {
      this.loading = false;
    }
    if (this.history) this.turns = 1;
    this.counter = new AcpUsageCounter(this.loadedUsage);
    this.writeRecord();
    const name = init.agent?.name ?? this.o.cls.description;
    this.say(
      `${name}${init.agent?.version ? ` ${init.agent.version}` : ""} over ACP, ${this.o.session === undefined ? "new" : "resumed"} session ${this.sessionId}${this.o.model === undefined ? "" : `; model ${this.o.model} asked for, the program picks its own`}\n`,
    );
    if (this.o.session !== undefined)
      this.say(
        this.history
          ? "(its earlier conversation was loaded with session/load; it is not printed again)\n"
          : "(session/load brought back no earlier messages)\n",
      );
    this.say("\n");
    // Bracketed paste: a pasted brief of many lines arrives as one prompt.
    this.io.out("\x1b[?2004h");
    this.stopInput = this.io.input((chunk) => this.onInput(chunk));
    this.report("idle");
  }

  /**
   * The session file in the Berth: `{ class, session, at, turns }`. `turns` (a loaded history
   * counts as one) lets the recovery preflight tell ready from empty for a program whose own
   * store fleetctl cannot read (src/session-preflight.ts).
   */
  private writeRecord(): void {
    this.io.writeSession(this.o.cwd, {
      class: this.o.cls.name,
      session: this.sessionId,
      at: this.io.now(),
      turns: this.turns,
    });
  }

  private ended(code: number | null, error?: string): void {
    if (this.exited) return;
    this.exited = true;
    this.stopInput?.();
    void this.pane?.release();
    this.io.out("\x1b[?2004l");
    this.say(
      `\n${this.o.cls.name} ${error === undefined ? `ended (exit code ${code ?? "none"})` : `could not start: ${error}`}\n`,
    );
    this.exitResolve?.(code ?? 1);
  }

  /** What the terminal sent. */
  onInput(chunk: string): void {
    for (const ev of this.reader.feed(chunk)) {
      if (ev.kind === "echo") this.say(ev.text);
      else if (ev.kind === "interrupt") this.interrupt();
      else {
        this.say("\n");
        this.queue.push(ev.text);
        void this.pump();
      }
    }
  }

  /** Esc or Ctrl+C: cancel the running turn, drop what was waiting. */
  interrupt(): void {
    this.queue.length = 0;
    if (!this.running || this.client === undefined) return;
    this.say("\n(interrupted: session/cancel sent)\n");
    this.client.cancel(this.sessionId);
  }

  /** Runs waiting prompts one at a time. */
  private async pump(): Promise<void> {
    if (this.running || this.client === undefined) return;
    const text = this.queue.shift();
    if (text === undefined) return;
    this.running = true;
    this.report("working");
    const turn = new TurnText(this.entry().flavour?.cumulativeText === true);
    this.turn = turn;
    this.tools.clear();
    let stop = "end_turn";
    try {
      stop = await this.client.prompt(this.sessionId, text);
    } catch (e) {
      stop = "error";
      this.say(`\n(the turn failed: ${(e as Error).message})\n`);
    }
    const empty = this.entry().flavour?.emptyTurn;
    if (
      stop === "end_turn" &&
      turn.empty &&
      empty !== undefined &&
      empty !== false
    ) {
      // Text that comes after the answer (Kimi, OpenClaw) is still this turn's.
      // It comes in parts: wait for the first, then until none has come for LATE_TEXT_QUIET_MS.
      const wait =
        typeof empty === "object" ? empty.waitMs : EMPTY_TURN_WAIT_MS;
      const until = this.io.now() + wait;
      let seen = turn.all.length;
      let quietSince = this.io.now();
      while (this.io.now() < until && !this.exited) {
        if (turn.all.length !== seen) {
          seen = turn.all.length;
          quietSince = this.io.now();
        }
        if (!turn.empty && this.io.now() - quietSince >= LATE_TEXT_QUIET_MS)
          break;
        await this.io.sleep(50);
      }
    }
    // Tokens a turn used count even when it was cancelled or failed.
    const delta = this.counter?.endTurn() ?? null;
    if (delta !== null) {
      const sink = this.o.usage ?? berthUsageSink(this.o.cwd, this.o.cls.name);
      try {
        await sink?.({
          session: this.sessionId,
          turn: this.turns + 1,
          model: this.o.model ?? "",
          delta,
        });
      } catch (e) {
        this.say(
          `\n(the token count was not recorded: ${(e as Error).message})\n`,
        );
      }
    }
    if (stop === "end_turn") {
      this.turns++;
      try {
        this.writeRecord();
      } catch (e) {
        this.say(
          `\n(the session file was not updated: ${(e as Error).message})\n`,
        );
      }
    }
    if (stop === "end_turn" && turn.empty) this.say("(no text in this turn)");
    else if (stop !== "end_turn" && stop !== "error")
      this.say(`\n(turn ended: ${stop})`);
    this.say("\n\n");
    this.running = false;
    if (this.exited) return;
    if (this.queue.length > 0) void this.pump();
    else this.report("idle");
  }

  /** Ends the program (the terminal is being closed); herdr's pane is released. */
  stop(): void {
    void this.pane?.release();
    this.program?.kill();
  }
}

// ---------------------------------------------------------------------------
// The real world
// ---------------------------------------------------------------------------

function stringEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env))
    if (typeof v === "string") env[k] = v;
  return env;
}

/** A program as spawn takes it: a Windows npm shim runs through the program it starts. */
function realArgv(argv: string[]): string[] {
  if (process.platform !== "win32") return argv;
  const found = Bun.which(argv[0] as string);
  const real = found === null ? null : unwrapNpmShim(found);
  return real === null ? argv : [...real, ...argv.slice(1)];
}

export function realHostIo(): HostIo {
  return {
    out: (t) => {
      process.stdout.write(t);
    },
    input: (cb) => {
      if (process.stdin.isTTY) process.stdin.setRawMode(true);
      process.stdin.setEncoding("utf8");
      const on = (c: string) => cb(c);
      process.stdin.on("data", on);
      process.stdin.resume();
      return () => {
        process.stdin.off("data", on);
        process.stdin.pause();
      };
    },
    spawn: (argv, o) => {
      const [cmd, ...args] = realArgv(argv);
      const child = spawn(cmd as string, args, {
        cwd: o.cwd,
        env: o.env,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
      let buf = "";
      const lines: ((l: string) => void)[] = [];
      child.stdout?.setEncoding("utf8");
      child.stdout?.on("data", (d: string) => {
        buf += d;
        let nl = buf.indexOf("\n");
        while (nl !== -1) {
          const line = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          for (const cb of lines) cb(line);
          nl = buf.indexOf("\n");
        }
      });
      child.stderr?.setEncoding("utf8");
      return {
        write: (line) => {
          child.stdin?.write(`${line}\n`);
        },
        onLine: (cb) => {
          lines.push(cb);
        },
        onStderr: (cb) => {
          child.stderr?.on("data", (d: string) => cb(d));
        },
        onExit: (cb) => {
          child.on("error", (e) => cb(null, e.message));
          child.on("exit", (code) => cb(code));
        },
        kill: () => {
          child.kill();
        },
      };
    },
    secret: async (name) => {
      try {
        return await readSecret(name);
      } catch {
        return null;
      }
    },
    probe: (argv, env) =>
      new Promise((resolve) => {
        const [cmd, ...args] = realArgv(argv);
        const child = spawn(cmd as string, args, {
          env,
          stdio: "ignore",
          windowsHide: true,
        });
        child.on("error", () => resolve(null));
        child.on("exit", (code) => resolve(code));
      }),
    startDetached: (argv, env) => {
      const [cmd, ...args] = realArgv(argv);
      const child = spawn(cmd as string, args, {
        env,
        stdio: "ignore",
        detached: true,
        windowsHide: true,
      });
      child.on("error", () => undefined);
      child.unref();
    },
    found: (program) =>
      /[\\/]/.test(program)
        ? Bun.file(program).size > 0
        : Bun.which(program) !== null || findProgram(program).path !== null,
    writeSession: (cwd, data) => {
      const file = join(cwd, ...ACP_SESSION_FILE);
      mkdirSync(join(file, ".."), { recursive: true });
      writeFileSync(file, `${JSON.stringify(data)}\n`);
    },
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    now: () => Date.now(),
    env: stringEnv(),
  };
}

/** `fleetctl acp-host ...`: runs until the program ends; its exit code. */
export async function runAcpHost(
  args: string[],
  io: HostIo = realHostIo(),
  err: (line: string) => void = (l) => console.error(l),
): Promise<number> {
  const p = parseArgs(args, ["class", "session", "model", "cwd"], ["help"]);
  if (p.flags.has("help")) {
    io.out(`${ACP_HOST_USAGE}\n`);
    return 0;
  }
  const className = flagString(p.flags, "class");
  if (
    p.error !== undefined ||
    className === undefined ||
    p.positional.length > 0
  ) {
    err(
      p.error ??
        (className === undefined
          ? "--class is required"
          : `unexpected ${p.positional[0]}`),
    );
    err(ACP_HOST_USAGE);
    return 2;
  }
  let host: AcpHost | undefined;
  try {
    const cls = findShipClass(className);
    const session = flagString(p.flags, "session");
    const model = flagString(p.flags, "model");
    host = new AcpHost(
      {
        cls,
        cwd: flagString(p.flags, "cwd") ?? process.cwd(),
        ...(session === undefined ? {} : { session }),
        ...(model === undefined ? {} : { model }),
      },
      io,
    );
    await host.start();
  } catch (e) {
    const why = (e as Error).message;
    // Said on screen and as the terminal's status, so a launch waiting on it names the reason.
    io.out(crlf(`acp-host: refused: ${why}\n`));
    io.out(osc7501("error", why));
    host?.stop();
    await io.sleep(REFUSAL_HOLD_MS);
    return 2;
  }
  return host.done;
}
