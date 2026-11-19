// The real herdr-core transport (plan task 28): one `hc connect` child process
// speaking JSON-RPC 2.0, one message per line, on its standard streams
// (docs/spikes/hc-rpc.md: the `hc connect` route works on every system; the
// socket route needs a per-system discovery this task does not need yet).
// The `hc` program is resolved through PATH, the standard install location as
// fallback. Tests point the session at a fake `hc`, so they need no running
// core. Standard library only.
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  fsIsFile,
  needsShell,
  resolveProgram,
  type Platform,
} from "../paths.ts";
import { HcError, HcRpcError, type HcTransport } from "./client.ts";

export interface HcSessionOptions {
  /** The hc program; resolved through PATH with the standard fallback when omitted. */
  program?: string;
  /** Args for the program (default: ["connect"]). */
  args?: string[];
  /** Give up on a request after this long. Default 10000 ms. */
  timeoutMs?: number;
  /** Extra environment for the child, merged over the process environment. */
  env?: Record<string, string | undefined>;
}

/** A live JSON-RPC 2.0 connection to one herdr-core. */
export interface HcSession extends HcTransport {
  request(method: string, params?: object): Promise<unknown>;
  /** End the connection: rejects the open requests, closes the pipes, kills the process. */
  close(): void;
}

/** The `hc` program: through PATH first, `~/.local/bin/hc` as fallback. */
export function hcProgram(
  opts: { platform?: Platform; home?: string } = {},
): string {
  const platform = opts.platform ?? (process.platform as Platform);
  const home = opts.home ?? homedir();
  return (
    resolveProgram("hc", {
      platform,
      pathEnv: process.env.PATH ?? "",
      isFile: fsIsFile(platform),
    }) ?? join(home, ".local", "bin", platform === "win32" ? "hc.exe" : "hc")
  );
}

interface Pending {
  resolve(v: unknown): void;
  reject(e: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

interface RpcMessage {
  id?: number;
  result?: unknown;
  error?: { code: number; message?: string; data?: unknown };
}

/** One `hc connect` child process behind a JSON-RPC session. */
export function openHcSession(opts: HcSessionOptions = {}): HcSession {
  const platform = process.platform as Platform;
  const program = opts.program ?? hcProgram({ platform });
  const args = opts.args ?? ["connect"];
  const timeoutMs = opts.timeoutMs ?? 10_000;

  // A Windows shim (.cmd/.bat) must run through cmd.exe; a bare program does not.
  const throughShell =
    opts.program === undefined && needsShell(program, platform);
  const command = throughShell ? "cmd.exe" : program;
  const commandArgs = throughShell
    ? ["/d", "/s", "/c", `"${program}"`, ...args]
    : args;

  const child = spawn(command, commandArgs, {
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
    env: { ...process.env, ...opts.env },
  });

  let closed = false;
  let nextId = 0;
  let buffer = "";
  let stderr = "";
  const pending = new Map<number, Pending>();

  const failAll = (e: Error): void => {
    for (const [, entry] of pending) {
      clearTimeout(entry.timer);
      entry.reject(e);
    }
    pending.clear();
  };

  child.stdout?.on("data", (chunk: Buffer) => {
    buffer += chunk.toString("utf8");
    let at = buffer.indexOf("\n");
    while (at >= 0) {
      const line = buffer.slice(0, at).trim();
      buffer = buffer.slice(at + 1);
      at = buffer.indexOf("\n");
      if (line === "") continue;
      let message: RpcMessage;
      try {
        message = JSON.parse(line) as RpcMessage;
      } catch {
        continue; // a banner or note line, not a reply
      }
      if (
        typeof message !== "object" ||
        message === null ||
        typeof message.id !== "number"
      )
        continue;
      const entry = pending.get(message.id);
      if (entry === undefined) continue;
      pending.delete(message.id);
      clearTimeout(entry.timer);
      if (message.error !== undefined)
        entry.reject(new HcRpcError(message.error));
      else entry.resolve(message.result);
    }
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
  });
  // A pipe dying is reported through the exit handler; do not let it crash.
  child.stdin?.on("error", () => {});
  child.on("error", (e) => {
    failAll(new HcError(`cannot run ${program}: ${e.message}`));
  });
  child.on("exit", (code, signal) => {
    const how =
      code !== null
        ? ` with code ${code}`
        : signal
          ? ` (signal ${signal})`
          : "";
    const tail = stderr.trim() === "" ? "" : `: ${stderr.trim()}`;
    failAll(
      new HcError(
        `the hc process exited${how} without answering${
          closed ? " (the session is closed)" : ""
        }${tail}`,
      ),
    );
  });

  const request = (method: string, params: object = {}): Promise<unknown> =>
    new Promise((resolve, reject) => {
      if (closed) {
        reject(new HcError("the session is closed"));
        return;
      }
      const id = ++nextId;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(
          new HcError(
            `timed out after ${timeoutMs} ms waiting for a reply to ${method}`,
          ),
        );
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      const line = `${JSON.stringify({
        jsonrpc: "2.0",
        id,
        method,
        params,
      })}\n`;
      try {
        if (child.stdin === null) throw new Error("no stdin pipe");
        child.stdin.write(line);
      } catch (e) {
        pending.delete(id);
        clearTimeout(timer);
        reject(
          new HcError(
            `cannot send ${method}: ${e instanceof Error ? e.message : String(e)}`,
          ),
        );
      }
    });

  const close = (): void => {
    if (closed) return;
    closed = true;
    failAll(new HcError("the session was closed"));
    try {
      child.stdin?.end();
    } catch {
      // the pipe may already be gone
    }
    child.kill();
  };

  return { request, close };
}
