// The Cursor driver (task P20.SS1.SH1.T3): `fleetctl cursor-driver` speaks the small part of ACP
// the ACP host needs (initialize, session/new, session/load, session/prompt, session/cancel) on
// stdio and answers each prompt by running `cursor-agent -p` once, so Cursor runs under the same
// host as the other six programs. A session is a Cursor chat: `session/new` makes one with
// `cursor-agent create-chat`, and every prompt resumes it with `--resume <chat>`, which is also
// how `session/load` works after a stop. Nothing is kept on disk here.
//
// Everything outside (stdin, stdout, the program) comes in through `DriverIo`, so a test drives
// it with plain strings and a stand-in `cursor-agent` (test/fixtures/fake-cursor-agent.mjs).

import { spawn } from "node:child_process";
import { getVersion } from "./version.ts";

/** A running `cursor-agent -p`. */
export interface PromptRun {
  /** The text it printed, as it comes. */
  onText(cb: (text: string) => void): void;
  /** Its end: exit code (null when killed) and what it printed on stderr. */
  onExit(cb: (code: number | null, stderr: string) => void): void;
  kill(): void;
}

export interface DriverIo {
  /** One JSON-RPC message to the host. */
  send(msg: Record<string, unknown>): void;
  /** `cursor-agent create-chat`: the new chat's id. Rejects with a plain reason. */
  createChat(cwd: string): Promise<string>;
  /** `cursor-agent -p --resume <chat> <prompt>`. */
  run(chat: string, cwd: string, prompt: string): PromptRun;
}

interface Rpc {
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
}

/** The driver: feed it each line the host sends. */
export class CursorDriver {
  private readonly cwds = new Map<string, string>();
  private readonly running = new Map<string, PromptRun>();
  private readonly cancelled = new Set<string>();

  constructor(private readonly io: DriverIo) {}

  async handle(line: string): Promise<void> {
    let msg: Rpc;
    try {
      msg = JSON.parse(line) as Rpc;
    } catch {
      return;
    }
    const p = msg.params ?? {};
    const reply = (result: Record<string, unknown>) =>
      this.io.send({ jsonrpc: "2.0", id: msg.id as number, result });
    const fail = (message: string, code = -32000) =>
      this.io.send({
        jsonrpc: "2.0",
        id: msg.id as number,
        error: { code, message },
      });
    switch (msg.method) {
      case "initialize":
        return reply({
          protocolVersion: 1,
          agentCapabilities: { loadSession: true },
          agentInfo: { name: "cursor-agent (driver)", version: getVersion() },
          authMethods: [],
        });
      case "session/new": {
        const cwd = String(p.cwd ?? process.cwd());
        try {
          const id = await this.io.createChat(cwd);
          this.cwds.set(id, cwd);
          return reply({ sessionId: id });
        } catch (e) {
          return fail((e as Error).message);
        }
      }
      case "session/load": {
        // The chat lives in Cursor's own store; nothing is replayed.
        this.cwds.set(String(p.sessionId), String(p.cwd ?? process.cwd()));
        return reply({});
      }
      case "session/prompt":
        return this.prompt(msg.id as number, p);
      case "session/cancel": {
        const sid = String(p.sessionId);
        this.cancelled.add(sid);
        this.running.get(sid)?.kill();
        return;
      }
      default:
        if (msg.id !== undefined) fail(`${msg.method} not offered`, -32601);
    }
  }

  private prompt(id: number, p: Record<string, unknown>): Promise<void> {
    const sid = String(p.sessionId);
    const text = ((p.prompt as { type?: string; text?: string }[]) ?? [])
      .filter((b) => b.type === "text")
      .map((b) => b.text ?? "")
      .join("\n");
    const cwd = this.cwds.get(sid) ?? process.cwd();
    return new Promise((resolve) => {
      const run = this.io.run(sid, cwd, text);
      this.running.set(sid, run);
      run.onText((t) =>
        this.io.send({
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            sessionId: sid,
            update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: t },
            },
          },
        }),
      );
      run.onExit((code, stderr) => {
        this.running.delete(sid);
        const was = this.cancelled.delete(sid);
        if (was)
          this.io.send({
            jsonrpc: "2.0",
            id,
            result: { stopReason: "cancelled" },
          });
        else if (code === 0)
          this.io.send({
            jsonrpc: "2.0",
            id,
            result: { stopReason: "end_turn" },
          });
        else
          this.io.send({
            jsonrpc: "2.0",
            id,
            error: {
              code: -32000,
              message: `cursor-agent ended with exit code ${code ?? "none"}${stderr.trim() === "" ? "" : `: ${stderr.trim().slice(0, 300)}`}; if it says you are not signed in, run \`cursor-agent login\``,
            },
          });
        resolve();
      });
    });
  }
}

/** The real thing: `cursor-agent` from PATH. */
export function realDriverIo(program = "cursor-agent"): DriverIo {
  const start = (args: string[], cwd: string) =>
    spawn(program, args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      shell: process.platform === "win32", // an npm or cmd shim
    });
  return {
    send: (m) => {
      process.stdout.write(`${JSON.stringify(m)}\n`);
    },
    createChat: (cwd) =>
      new Promise((resolve, reject) => {
        const c = start(["create-chat"], cwd);
        let out = "";
        let err = "";
        c.stdout?.on("data", (d) => {
          out += String(d);
        });
        c.stderr?.on("data", (d) => {
          err += String(d);
        });
        c.on("error", (e) => reject(new Error(e.message)));
        c.on("exit", (code) => {
          const id = out.trim().split(/\s+/).pop() ?? "";
          if (code === 0 && id !== "") resolve(id);
          else
            reject(
              new Error(
                `cursor-agent create-chat failed (exit ${code ?? "none"}): ${err.trim().slice(0, 300)}`,
              ),
            );
        });
      }),
    run: (chat, cwd, prompt) => {
      const child = start(
        ["-p", "--force", "--output-format", "text", "--resume", chat, prompt],
        cwd,
      );
      let stderr = "";
      child.stderr?.on("data", (d) => {
        stderr += String(d);
      });
      child.stdout?.setEncoding("utf8");
      return {
        onText: (cb) => {
          child.stdout?.on("data", (d: string) => cb(d));
        },
        onExit: (cb) => {
          child.on("error", (e) => cb(null, e.message));
          child.on("exit", (code) => cb(code, stderr));
        },
        kill: () => {
          child.kill();
        },
      };
    },
  };
}

/** `fleetctl cursor-driver`: ACP on stdin and stdout until the host closes stdin. */
export async function runCursorDriver(
  io: DriverIo = realDriverIo(),
  input: NodeJS.ReadableStream = process.stdin,
): Promise<number> {
  const driver = new CursorDriver(io);
  let buf = "";
  input.setEncoding("utf8");
  input.on("data", (d: string) => {
    buf += d;
    let nl = buf.indexOf("\n");
    while (nl !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      nl = buf.indexOf("\n");
      if (line !== "") void driver.handle(line);
    }
  });
  return new Promise((resolve) => input.on("end", () => resolve(0)));
}
