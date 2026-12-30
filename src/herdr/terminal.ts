// Terminal operations on the typed herdr-core client (plan task 30): run, send,
// read, wait, keys, kill, remove and label, one function each over the generated
// `terminal.*` methods in types.ts. A program is always started from an argument
// list (`argv`), never a shell line: the core's `line` parameter runs text
// through that machine's shell, so this module never sets it and refuses a
// caller that tries. It adds no transport and no second client: it takes any
// object with the client's `call`, so tests run it against a fake. Standard
// library only.
import { type HcClient, HcError } from "./client.ts";
import { textToType } from "./held.ts";
import type {
  InterruptResult,
  KeysResult,
  ReadResult,
  RemoveResult,
  RunResult,
  SendResult,
  Terminal,
  TerminalRunRequest,
  TerminalSendRequest,
  WaitResult,
} from "./types.ts";

/** A program was given as a shell line or as a malformed argument list. */
export class HcArgvError extends HcError {
  readonly kind = "invalid_argv";
}

/** How long `wait` checks in for when no timeout is given, in seconds. */
export const DEFAULT_WAIT_SECONDS = 5;

/** What `run` accepts besides the program: everything but a shell line. */
export type RunOptions = Omit<TerminalRunRequest, "argv" | "line">;

/** What `send` accepts besides the terminal and the text. */
export type SendOptions = Omit<TerminalSendRequest, "terminal" | "text"> & {
  /**
   * Whose line this is, for every line FleetCommand types itself (src/herdr/held.ts): `program` for its own words,
   * `person` for words a person wrote and it passes on. Absent: a person types it now.
   */
  guard?: "program" | "person";
  /** The line that wakes an agent after its usage limit's reset: it may be typed at the limit menu (src/herdr/held.ts). */
  usageLimitOver?: boolean;
};

export interface WaitOptions {
  /**
   * Seconds before the wait checks in with `ended: false`, leaving the terminal
   * running. Default DEFAULT_WAIT_SECONDS. The session's own request timeout
   * must be longer than this, or the request fails before the check-in comes.
   */
  timeout?: number;
  /** End when output printed after the wait started contains this text. */
  output?: string;
}

/** The terminal operations, over any object with the client's `call`. */
export interface TerminalOps {
  /** Start `argv[0]` with `argv.slice(1)` in a new terminal; no shell is involved. */
  run(argv: readonly string[], options?: RunOptions): Promise<RunResult>;
  /** Paste `text` into the terminal and press Enter. */
  send(
    terminal: string,
    text: string,
    options?: SendOptions,
  ): Promise<SendResult>;
  /** The screen, plus `lines` lines of history above it. */
  read(terminal: string, lines?: number): Promise<ReadResult>;
  /** Wait until the program is not working (or ends), or until the check-in. */
  wait(terminal: string, options?: WaitOptions): Promise<WaitResult>;
  /** Press named keys (`enter`, `esc`, `ctrl+c`, ...). */
  keys(terminal: string, keys: readonly string[]): Promise<KeysResult>;
  /** Press the stop key (`esc` if the program reports status, else `ctrl+c`). Never escalates. */
  interrupt(terminal: string, timeout?: number): Promise<InterruptResult>;
  /** End the program: hangup, then terminate, then kill. */
  kill(terminal: string): Promise<Terminal>;
  /** Remove a finished terminal. A live one is refused with kind `live`. */
  remove(terminal: string): Promise<RemoveResult>;
  /** Set labels; a value of "" removes that label. */
  label(terminal: string, labels: Record<string, string>): Promise<Terminal>;
}

function checkTerminal(terminal: unknown): string {
  if (typeof terminal !== "string" || terminal.trim() === "")
    throw new HcError(
      `a terminal address or name is required, got ${JSON.stringify(terminal)}`,
    );
  return terminal;
}

/**
 * Check that a program is an argument list: a non-empty array of strings whose
 * first item is the program. A single string is refused, so a shell line can
 * never be passed by accident.
 */
export function checkArgv(argv: unknown): string[] {
  if (typeof argv === "string")
    throw new HcArgvError(
      "the program must be an argument list (an array of strings), not a shell line; " +
        `got the string ${JSON.stringify(argv)}`,
    );
  if (!Array.isArray(argv) || argv.length === 0)
    throw new HcArgvError(
      "the program must be a non-empty argument list (an array of strings)",
    );
  for (const [i, arg] of argv.entries())
    if (typeof arg !== "string")
      throw new HcArgvError(
        `argument ${i} of the program is not a string: ${JSON.stringify(arg)}`,
      );
  if ((argv[0] as string).trim() === "")
    throw new HcArgvError("the program (argument 0) must not be empty");
  return [...(argv as string[])];
}

/** The terminal operations over a client (only its `call` is used). */
export function createTerminalOps(client: Pick<HcClient, "call">): TerminalOps {
  return {
    run: (argv, options = {}) => {
      // The core would run a `line` through that machine's shell; refuse it
      // here, whatever the caller's types said.
      if ("line" in options && (options as { line?: unknown }).line != null)
        throw new HcArgvError(
          "run takes an argument list, not a shell line: remove `line` and pass argv",
        );
      const { line: _line, ...rest } = options as RunOptions & {
        line?: unknown;
      };
      return client.call("terminal.run", { ...rest, argv: checkArgv(argv) });
    },
    send: (terminal, text, options = {}) => {
      if (typeof text !== "string")
        throw new HcError(
          `send needs the text as a string, got ${typeof text}`,
        );
      const { guard, usageLimitOver, ...rest } = options;
      const address = checkTerminal(terminal);
      const type = (line: string) =>
        client.call("terminal.send", {
          ...rest,
          terminal: address,
          text: line,
        });
      return guard === undefined
        ? type(text)
        : textToType(client, address, text, guard, usageLimitOver).then(type);
    },
    read: (terminal, lines) =>
      client.call("terminal.read", {
        terminal: checkTerminal(terminal),
        ...(lines === undefined ? {} : { lines }),
      }),
    wait: (terminal, options = {}) =>
      client.call("terminal.wait", {
        terminal: checkTerminal(terminal),
        timeout: options.timeout ?? DEFAULT_WAIT_SECONDS,
        ...(options.output === undefined ? {} : { output: options.output }),
      }),
    keys: (terminal, keys) => {
      if (
        !Array.isArray(keys) ||
        keys.length === 0 ||
        keys.some((k) => typeof k !== "string" || k === "")
      )
        throw new HcError(
          "keys needs a non-empty array of key names (enter, esc, ctrl+c, ...)",
        );
      return client.call("terminal.keys", {
        terminal: checkTerminal(terminal),
        keys: [...keys],
      });
    },
    interrupt: (terminal, timeout) =>
      client.call("terminal.interrupt", {
        terminal: checkTerminal(terminal),
        ...(timeout === undefined ? {} : { timeout }),
      }),
    kill: (terminal) =>
      client.call("terminal.kill", { terminal: checkTerminal(terminal) }),
    remove: (terminal) =>
      client.call("terminal.rm", { terminal: checkTerminal(terminal) }),
    label: (terminal, labels) => {
      const keys = Object.keys(labels ?? {});
      if (keys.length === 0 || keys.some((k) => k === "" || k.includes("=")))
        throw new HcError(
          "label needs at least one key=value pair, and a key must be non-empty and hold no `=`",
        );
      return client.call("terminal.label", {
        terminal: checkTerminal(terminal),
        labels: { ...labels },
      });
    },
  };
}
