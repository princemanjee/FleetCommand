// Herdr's pane report (task P20.SS3.SH1.T1, spec #25): `fleetctl report` and the ACP host also
// tell the herdr TUI pane the agent runs in what the agent last reported, so herdr's own pane
// list shows the reported state beside the program's signal. It runs only when inside Herdr
// (`HERDR_ENV=1`, `HERDR_PANE_ID` and `HERDR_BIN_PATH` set) and the installed herdr has the
// `pane report-agent` command. Every failure is ignored, the command gets at most 2 s, repeated
// state and line are sent once, and only the latest queued report is kept.
import { spawn } from "node:child_process";

/** The source and visible agent name FleetCommand reports under (never `herdr:` or a class name). */
export const PANE_SOURCE = "fleetcommand";
export const PANE_AGENT = "fleetcommand";

/** How long the herdr command may take before it is dropped (ms). */
export const PANE_TIMEOUT_MS = 2000;

/** The states herdr's pane command accepts. */
export type PaneState = "working" | "blocked" | "idle";

/**
 * Map a `fleetctl report` state to herdr's pane state: working stays working; needs-decision,
 * unknown, blocked and paused are blocked; done and failed are idle. `resolved` (and any other
 * word) has no pane state.
 */
export function paneState(state: string): PaneState | undefined {
  switch (state) {
    case "working":
      return "working";
    case "idle":
      return "idle";
    case "needs-decision":
    case "unknown":
    case "blocked":
    case "paused":
      return "blocked";
    case "done":
    case "failed":
      return "idle";
    default:
      return undefined;
  }
}

export interface PaneTarget {
  /** The herdr binary that owns the pane. */
  bin: string;
  /** The pane the agent runs in. */
  pane: string;
  env: Record<string, string | undefined>;
}

/** Where to send pane reports, or null outside Herdr or without every variable Herdr sets. */
export function paneTarget(
  env: Record<string, string | undefined>,
): PaneTarget | null {
  if (env.HERDR_ENV !== "1") return null;
  const pane = env.HERDR_PANE_ID;
  const bin = env.HERDR_BIN_PATH;
  if (pane === undefined || pane === "" || bin === undefined || bin === "")
    return null;
  return { bin, pane, env };
}

/** Run one command to its end within `timeoutMs`; true only when it exits 0 in time. */
function runCommand(
  argv: string[],
  env: Record<string, string | undefined>,
  timeoutMs: number,
): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      resolve(ok);
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(argv[0] as string, argv.slice(1), {
        env: env as NodeJS.ProcessEnv,
        stdio: "ignore",
        windowsHide: true,
      });
    } catch {
      resolve(false);
      return;
    }
    timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // already gone
      }
      finish(false);
    }, timeoutMs);
    child.on("error", () => finish(false));
    child.on("exit", (code) => finish(code === 0));
  });
}

export interface PaneReporterOptions {
  /** How long each herdr command may take (ms). Default: {@link PANE_TIMEOUT_MS}. */
  timeoutMs?: number;
  /** The clock for `--seq`; default Date.now. */
  now?: () => number;
}

/**
 * Sends reports to one herdr pane. A report is de-duplicated by mapped state and message,
 * only the latest queued state is kept while a command is in flight, and nothing ever throws
 * or writes to the terminal.
 */
export class PaneReporter {
  private readonly timeoutMs: number;
  private readonly clock: () => number;
  private readonly target: PaneTarget;
  private supported: Promise<boolean> | undefined;
  private last: string | undefined;
  private pending:
    | { state: PaneState; message: string | undefined }
    | undefined;
  private running: Promise<void> | undefined;
  private releaseWanted = false;
  private didRelease = false;
  private seq = 0;

  constructor(target: PaneTarget, o: PaneReporterOptions = {}) {
    this.target = target;
    this.timeoutMs = o.timeoutMs ?? PANE_TIMEOUT_MS;
    this.clock = o.now ?? Date.now;
  }

  /** The next strictly increasing `--seq` (epoch ms, bumped when the clock has not moved). */
  private nextSeq(): number {
    const now = Math.floor(this.clock());
    this.seq = now > this.seq ? now : this.seq + 1;
    return this.seq;
  }

  /** Whether the installed herdr has `pane report-agent`; probed once per reporter. */
  private hasCommand(): Promise<boolean> {
    this.supported ??= runCommand(
      [this.target.bin, "pane", "report-agent", "--help"],
      this.target.env,
      this.timeoutMs,
    );
    return this.supported;
  }

  private async run(argv: string[]): Promise<void> {
    try {
      if (!(await this.hasCommand())) return;
      await runCommand(argv, this.target.env, this.timeoutMs);
    } catch {
      // herdr's pane report is a second signal and never fails the caller
    }
  }

  private reportArgv(state: PaneState, message: string | undefined): string[] {
    return [
      this.target.bin,
      "pane",
      "report-agent",
      this.target.pane,
      "--source",
      PANE_SOURCE,
      "--agent",
      PANE_AGENT,
      "--state",
      state,
      "--seq",
      String(this.nextSeq()),
      ...(message === undefined ? [] : ["--message", message]),
    ];
  }

  private releaseArgv(): string[] {
    return [
      this.target.bin,
      "pane",
      "release-agent",
      this.target.pane,
      "--source",
      PANE_SOURCE,
      "--agent",
      PANE_AGENT,
      "--seq",
      String(this.nextSeq()),
    ];
  }

  private async drain(): Promise<void> {
    while (this.releaseWanted || this.pending !== undefined) {
      if (this.releaseWanted) {
        this.releaseWanted = false;
        this.didRelease = true;
        this.pending = undefined;
        await this.run(this.releaseArgv());
        continue;
      }
      const p = this.pending as {
        state: PaneState;
        message: string | undefined;
      };
      this.pending = undefined;
      const sig = `${p.state}\0${p.message ?? ""}`;
      this.last = sig;
      await this.run(this.reportArgv(p.state, p.message));
    }
  }

  private flush(): Promise<void> {
    if (this.running === undefined)
      this.running = this.drain().finally(() => {
        this.running = undefined;
      });
    return this.running;
  }

  /**
   * Report a state and its line to the pane. Returns once this report (or the latest one
   * queued after it) has been sent or skipped; never rejects.
   */
  report(state: string, message?: string): Promise<void> {
    if (this.releaseWanted || this.didRelease) return Promise.resolve();
    const mapped = paneState(state);
    if (mapped === undefined) return Promise.resolve();
    const sig = `${mapped}\0${message ?? ""}`;
    if (sig === this.last && this.pending === undefined)
      return Promise.resolve();
    if (
      this.pending !== undefined &&
      `${this.pending.state}\0${this.pending.message ?? ""}` === sig
    )
      return this.running ?? Promise.resolve();
    this.pending = { state: mapped, message };
    return this.flush();
  }

  /** Tell herdr the pane no longer runs this agent (teardown, or the program ended). */
  release(): Promise<void> {
    if (this.didRelease) return Promise.resolve();
    this.releaseWanted = true;
    return this.flush();
  }
}

/** A pane reporter for this process environment, or null when not inside Herdr. */
export function createPaneReporter(
  env: Record<string, string | undefined>,
  o: PaneReporterOptions = {},
): PaneReporter | null {
  const target = paneTarget(env);
  return target === null ? null : new PaneReporter(target, o);
}
