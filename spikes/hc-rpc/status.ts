// Spike: call herdr-core's read-only `server.status` JSON-RPC method two
// ways — through the `hc connect` child process and through a direct socket —
// and print the core version from each. Plan task 23; the Windows run of this
// same script is documented in docs/spikes/hc-rpc.md.
//
// Run: bun spikes/hc-rpc/status.ts
// Prints one line per route; exits non-zero if a route that was attempted
// failed. Every call made to herdr-core is the read-only server.status method.

import { Buffer } from "node:buffer";
import { existsSync, readdirSync } from "node:fs";
import net from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";

const isWindows = process.platform === "win32";
const REQUEST = '{"jsonrpc":"2.0","id":1,"method":"server.status"}\n';

type Status = { version: string; live: number };

type RpcMessage = {
  id?: number;
  result?: { version?: unknown; live?: unknown };
  error?: unknown;
};

/** The `hc` program: found through PATH, standard install location as fallback. */
function hcProgram(): string {
  const name = isWindows ? "hc.exe" : "hc";
  for (const dir of (process.env.PATH ?? "").split(isWindows ? ";" : ":")) {
    if (dir === "") continue;
    const candidate = join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  return join(homedir(), ".local", "bin", name);
}

/**
 * Where herdr-core listens, per operating system.
 *
 * Windows: the named pipe path from FLEET_HC_SOCKET, or null when unset
 * (the direct route is then skipped). macOS: the <core>.sock file in the
 * per-core state directory under ~/.local/state/herdr-core; the per-holder
 * sockets (named *.holder.*.sock) are internal and are skipped.
 */
function socketPath(): string | null {
  if (isWindows) return process.env.FLEET_HC_SOCKET ?? null;
  const base = join(homedir(), ".local", "state", "herdr-core");
  try {
    for (const core of readdirSync(base)) {
      const dir = join(base, core);
      try {
        for (const file of readdirSync(dir)) {
          if (file.endsWith(".sock") && !file.includes(".holder.")) {
            return join(dir, file);
          }
        }
      } catch {
        // Not a readable core directory; keep looking.
      }
    }
  } catch {
    // No state directory at all.
  }
  return null;
}

/** Pull the version out of a server.status reply, throwing on an error reply. */
function statusFrom(message: RpcMessage): Status {
  if (message.error !== undefined) {
    throw new Error(`JSON-RPC error: ${JSON.stringify(message.error)}`);
  }
  const result = message.result;
  if (
    !result ||
    typeof result.version !== "string" ||
    typeof result.live !== "number"
  ) {
    throw new Error(
      `unexpected server.status result: ${JSON.stringify(message)}`,
    );
  }
  return { version: result.version, live: result.live };
}

/** Route 1: `hc connect` as a child process; one JSON-RPC line on its stdin. */
async function viaHcConnect(): Promise<Status> {
  const child = Bun.spawn([hcProgram(), "connect"], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  const stderrPromise = child.stderr
    ? child.stderr.text()
    : Promise.resolve("");
  try {
    if (!child.stdin || !child.stdout)
      throw new Error("stdin or stdout pipe missing");
    child.stdin.write(REQUEST);
    const reader = child.stdout.getReader();
    let buffer = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += Buffer.from(value).toString("utf8");
      for (;;) {
        const newline = buffer.indexOf("\n");
        if (newline < 0) break;
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (line.trim() === "") continue;
        let message: RpcMessage;
        try {
          message = JSON.parse(line) as RpcMessage;
        } catch {
          continue; // A non-JSON line (a banner, a note); keep reading.
        }
        if (message.id !== 1) continue;
        return statusFrom(message);
      }
    }
    const stderr = (await stderrPromise).trim();
    throw new Error(
      stderr === ""
        ? "closed without a response"
        : `closed without a response: ${stderr}`,
    );
  } finally {
    child.kill();
  }
}

/** Route 2: connect to the socket directly; no `hc` in between. */
function viaSocket(path: string): Promise<Status> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ path });
    const timer = setTimeout(
      () => reject(new Error("timed out after 5000 ms waiting for a response")),
      5000,
    );
    let buffer = "";
    const fail = (error: Error): void => {
      clearTimeout(timer);
      socket.destroy();
      reject(error);
    };
    socket.on("error", (error: Error) => fail(error));
    socket.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      const newline = buffer.indexOf("\n");
      if (newline < 0) return;
      const line = buffer.slice(0, newline);
      try {
        const message = JSON.parse(line) as RpcMessage;
        if (message.id !== 1) {
          fail(new Error(`unexpected response: ${line}`));
          return;
        }
        clearTimeout(timer);
        socket.end();
        resolve(statusFrom(message));
      } catch (error) {
        fail(error instanceof Error ? error : new Error(String(error)));
      }
    });
    socket.write(REQUEST);
  });
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function line(label: string, body: string): void {
  console.log(`${label.padEnd(23)}: ${body}`);
}

async function main(): Promise<void> {
  console.log(`runtime: bun ${Bun.version} ${process.platform}`);

  let failures = 0;

  const childStart = Date.now();
  try {
    const status = await viaHcConnect();
    line(
      "via `hc connect` child",
      `ok version=${status.version} live=${status.live} (${Date.now() - childStart} ms)`,
    );
  } catch (error) {
    failures += 1;
    line("via `hc connect` child", `failed: ${messageOf(error)}`);
  }

  const socket = socketPath();
  if (socket === null) {
    if (isWindows) {
      line("via direct socket", "skipped: no socket path known on this system");
    } else {
      failures += 1;
      line(
        "via direct socket",
        "failed: no socket found under ~/.local/state/herdr-core",
      );
    }
  } else {
    const socketStart = Date.now();
    try {
      const status = await viaSocket(socket);
      line(
        "via direct socket",
        `ok version=${status.version} live=${status.live} (${Date.now() - socketStart} ms)`,
      );
    } catch (error) {
      failures += 1;
      line("via direct socket", `failed: ${messageOf(error)}`);
    }
  }

  if (failures > 0) process.exit(1);
}

void main();
