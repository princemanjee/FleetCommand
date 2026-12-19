// The client side of ACP, the Agent Client Protocol (task P20.SS1.SH1.T1, ADR 0008), as the
// ACP host (src/acp-host.ts) speaks it to an agent program on stdio: JSON-RPC 2.0, one message
// per line. The host is the client: it calls `initialize` (protocol 1, file system and terminal
// off), requires `loadSession`, then `session/new` or `session/load`, sends `session/prompt` for
// each message and `session/cancel` on an interrupt, and reads the program's `session/update`
// notifications. Nothing here touches a process or a terminal: messages go out through `write`
// and come in through `feed`, so every step is tested with plain strings. Standard library only.

/** The ACP protocol version the host speaks. */
export const ACP_PROTOCOL_VERSION = 1;

/** JSON-RPC's "method not found", for a request the host does not serve (file system, terminal). */
export const METHOD_NOT_FOUND = -32601;

/** An error answer from the program, or a broken exchange. */
export class AcpError extends Error {
  readonly code: number | undefined;
  constructor(message: string, code?: number) {
    super(message);
    this.code = code;
  }
}

/** What the program says it can do (`initialize`'s answer). */
export interface AcpInit {
  protocolVersion: number;
  loadSession: boolean;
  /** The program's own name and version, when it gives them. */
  agent?: { name?: string; version?: string };
  /** Sign-in methods it offers; the host never signs in, it only names them. */
  authMethods: { id: string; name?: string }[];
}

/** Why a turn ended, in ACP's words (`end_turn`, `cancelled`, `max_tokens`, `refusal`, ...). */
export type StopReason = string;

/** One `session/update` as the host uses it; anything else is `other` with its kind. */
export type AcpUpdate =
  | { kind: "text"; text: string; messageId?: string }
  | { kind: "thought"; text: string }
  | { kind: "tool"; title: string; status?: string; id?: string }
  | { kind: "usage"; data: Record<string, unknown> }
  | { kind: "other"; update: string };

export interface AcpClientOptions {
  /** Sends one line (no newline) to the program's stdin. */
  write: (line: string) => void;
  /** Each `session/update` for any session. */
  onUpdate?: (sessionId: string, update: AcpUpdate) => void;
  /**
   * A permission request from the program. The answer is the option id to pick, or null to
   * answer `cancelled`. Default: cancelled (nobody is asked yet; task P21.SS1 adds that).
   */
  onPermission?: (req: {
    sessionId: string;
    title: string;
    options: { optionId: string; name?: string; kind?: string }[];
  }) => Promise<string | null> | string | null;
  /** A line that is not JSON-RPC (a program printing on stdout by mistake). */
  onNoise?: (line: string) => void;
}

function rec(v: unknown): Record<string, unknown> | undefined {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;
}

function str(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

/** The text of an ACP content block, or "" for one that holds none (an image, a resource). */
function contentText(c: unknown): string {
  const b = rec(c);
  if (b === undefined) return "";
  if (b.type === "text") return str(b.text) ?? "";
  return "";
}

/** One `session/update` notification's `update` as the host reads it. */
export function parseUpdate(update: unknown): AcpUpdate {
  const u = rec(update) ?? {};
  const kind = str(u.sessionUpdate) ?? "";
  switch (kind) {
    case "agent_message_chunk": {
      const id = str(u.messageId);
      return {
        kind: "text",
        text: contentText(u.content),
        ...(id === undefined ? {} : { messageId: id }),
      };
    }
    case "agent_thought_chunk":
      return { kind: "thought", text: contentText(u.content) };
    case "tool_call":
    case "tool_call_update": {
      const id = str(u.toolCallId);
      const status = str(u.status);
      return {
        kind: "tool",
        title: str(u.title) ?? "",
        ...(status === undefined ? {} : { status }),
        ...(id === undefined ? {} : { id }),
      };
    }
    case "usage_update":
      return { kind: "usage", data: u };
    default:
      return { kind: "other", update: kind };
  }
}

/**
 * One ACP connection. `feed` every line the program prints on stdout; call `close` when the
 * program ends, which fails every request still waiting.
 */
export class AcpClient {
  private next = 0;
  private readonly pending = new Map<
    number,
    {
      resolve: (v: unknown) => void;
      reject: (e: Error) => void;
      method: string;
    }
  >();
  private closed: string | null = null;

  constructor(private readonly o: AcpClientOptions) {}

  private send(msg: Record<string, unknown>): void {
    this.o.write(JSON.stringify({ jsonrpc: "2.0", ...msg }));
  }

  /** A request; resolves with its result, rejects with an AcpError. */
  request(method: string, params: Record<string, unknown>): Promise<unknown> {
    if (this.closed !== null)
      return Promise.reject(new AcpError(`${method}: ${this.closed}`));
    const id = this.next++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.send({ id, method, params });
    });
  }

  /** A notification: no answer. */
  notify(method: string, params: Record<string, unknown>): void {
    if (this.closed === null) this.send({ method, params });
  }

  /** How many requests wait for an answer. */
  get waiting(): number {
    return this.pending.size;
  }

  /** One line from the program. */
  feed(line: string): void {
    const text = line.trim();
    if (text === "") return;
    let msg: Record<string, unknown> | undefined;
    try {
      msg = rec(JSON.parse(text));
    } catch {
      msg = undefined;
    }
    if (msg === undefined || msg.jsonrpc !== "2.0") {
      this.o.onNoise?.(text);
      return;
    }
    const method = str(msg.method);
    if (method === undefined) {
      // An answer to one of ours.
      const id = typeof msg.id === "number" ? msg.id : Number.NaN;
      const p = this.pending.get(id);
      if (p === undefined) return;
      this.pending.delete(id);
      const err = rec(msg.error);
      if (err !== undefined)
        p.reject(
          new AcpError(
            `${p.method}: ${str(err.message) ?? "error"}`,
            typeof err.code === "number" ? err.code : undefined,
          ),
        );
      else p.resolve(msg.result);
      return;
    }
    const params = rec(msg.params) ?? {};
    if (msg.id === undefined || msg.id === null) {
      if (method === "session/update")
        this.o.onUpdate?.(
          str(params.sessionId) ?? "",
          parseUpdate(params.update),
        );
      return;
    }
    void this.answer(msg.id, method, params);
  }

  /** A request from the program to the host. */
  private async answer(
    id: unknown,
    method: string,
    params: Record<string, unknown>,
  ): Promise<void> {
    if (method === "session/request_permission") {
      const options = (Array.isArray(params.options) ? params.options : [])
        .map(rec)
        .filter((x): x is Record<string, unknown> => x !== undefined)
        .map((x) => ({
          optionId: str(x.optionId) ?? "",
          ...(str(x.name) === undefined ? {} : { name: str(x.name) }),
          ...(str(x.kind) === undefined ? {} : { kind: str(x.kind) }),
        }));
      let chosen: string | null = null;
      try {
        chosen =
          (await this.o.onPermission?.({
            sessionId: str(params.sessionId) ?? "",
            title: str(rec(params.toolCall)?.title) ?? "",
            options,
          })) ?? null;
      } catch {
        chosen = null;
      }
      this.send({
        id,
        result: {
          outcome:
            chosen === null
              ? { outcome: "cancelled" }
              : { outcome: "selected", optionId: chosen },
        },
      });
      return;
    }
    // File system and terminal are off in initialize: nothing else is served.
    this.send({
      id,
      error: {
        code: METHOD_NOT_FOUND,
        message: `${method} is not offered by this client`,
      },
    });
  }

  /** The program ended: every waiting request fails with `why`. */
  close(why: string): void {
    if (this.closed !== null) return;
    this.closed = why;
    for (const [, p] of this.pending)
      p.reject(new AcpError(`${p.method}: ${why}`));
    this.pending.clear();
  }

  /** `initialize` with protocol 1 and no file system or terminal. */
  async initialize(clientVersion: string): Promise<AcpInit> {
    const r =
      rec(
        await this.request("initialize", {
          protocolVersion: ACP_PROTOCOL_VERSION,
          clientCapabilities: {
            fs: { readTextFile: false, writeTextFile: false },
            terminal: false,
          },
          clientInfo: { name: "fleetctl", version: clientVersion },
        }),
      ) ?? {};
    const caps = rec(r.agentCapabilities) ?? {};
    const info = rec(r.agentInfo);
    return {
      protocolVersion:
        typeof r.protocolVersion === "number" ? r.protocolVersion : 0,
      loadSession: caps.loadSession === true,
      ...(info === undefined
        ? {}
        : {
            agent: {
              ...(str(info.name) === undefined ? {} : { name: str(info.name) }),
              ...(str(info.version) === undefined
                ? {}
                : { version: str(info.version) }),
            },
          }),
      authMethods: (Array.isArray(r.authMethods) ? r.authMethods : [])
        .map(rec)
        .filter((x): x is Record<string, unknown> => x !== undefined)
        .map((x) => ({
          id: str(x.id) ?? "",
          ...(str(x.name) === undefined ? {} : { name: str(x.name) }),
        })),
    };
  }

  /** `session/new` in `cwd`; the program's session id. */
  async newSession(cwd: string): Promise<string> {
    const r = rec(await this.request("session/new", { cwd, mcpServers: [] }));
    const id = str(r?.sessionId);
    if (id === undefined || id === "")
      throw new AcpError("session/new: the answer holds no sessionId");
    return id;
  }

  /** `session/load` of a recorded session in `cwd`. */
  async loadSession(sessionId: string, cwd: string): Promise<void> {
    await this.request("session/load", { sessionId, cwd, mcpServers: [] });
  }

  /** `session/prompt` with one text block; resolves when the turn ends. */
  async prompt(sessionId: string, text: string): Promise<StopReason> {
    const r = rec(
      await this.request("session/prompt", {
        sessionId,
        prompt: [{ type: "text", text }],
      }),
    );
    return str(r?.stopReason) ?? "end_turn";
  }

  /** `session/cancel`: the program ends the running turn with `cancelled`. */
  cancel(sessionId: string): void {
    this.notify("session/cancel", { sessionId });
  }
}

/**
 * The text of one turn as it is printed: each chunk is printed as it comes. A program whose
 * chunks carry the whole message so far (`cumulative`, Agent Zero) has only the new part printed;
 * when a chunk does not continue what was printed (a new message), it is printed whole.
 */
export class TurnText {
  private shown = "";
  private message: string | undefined;
  /** Everything printed this turn. */
  all = "";

  constructor(private readonly cumulative = false) {}

  /** The text to print for one chunk ("" when nothing is new). */
  add(text: string, messageId?: string): string {
    let out: string;
    if (!this.cumulative) out = text;
    else if (messageId !== undefined && messageId !== this.message) {
      out = this.shown === "" ? text : `\n${text}`;
      this.shown = text;
    } else if (text.startsWith(this.shown)) {
      out = text.slice(this.shown.length);
      this.shown = text;
    } else {
      out = this.shown === "" ? text : `\n${text}`;
      this.shown = text;
    }
    if (messageId !== undefined) this.message = messageId;
    this.all += out;
    return out;
  }

  /** Whether any text was printed this turn. */
  get empty(): boolean {
    return this.all.trim() === "";
  }
}
