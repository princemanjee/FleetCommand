// Task P20.SS1.SH1.T1: the ACP host. The client and the input reader are tested with plain
// strings; the host runs the fake ACP program (test/fixtures/fake-acp.mjs) in every flavour
// (normal, empty turn, cumulative text, gateway); and where there is an `hc` program, a Task is
// dispatched to the `acp-fake` class in a private herdr-core, given an inbox message and
// interrupted. The same command on macOS and Windows: bun test test/acp-host.test.ts
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ACP_PROTOCOL_VERSION,
  AcpClient,
  type AcpUpdate,
  METHOD_NOT_FOUND,
  parseUpdate,
  TurnText,
} from "../src/acp-client.ts";
import {
  AcpHost,
  type HostIo,
  InputReader,
  osc7501,
  programEnv,
  realHostIo,
  runAcpHost,
} from "../src/acp-host.ts";
import {
  acpHostArgv,
  buildArgv,
  closeAgent,
  FAKE_ACP_PROGRAM,
  findShipClass,
  listAgents,
  SHIP_CLASSES,
  type ShipClass,
  TEST_SHIP_CLASSES,
} from "../src/adapters.ts";
import { commission } from "../src/commission.ts";
import { dispatchTask } from "../src/dispatch.ts";
import { createHcClient, type HcClient } from "../src/herdr/client.ts";
import { createTerminalOps } from "../src/herdr/terminal.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import {
  INBOX_COMPLETED,
  INBOX_DELIVERED,
  inboxPass,
  newInboxTracker,
  sendInbox,
} from "../src/inbox.ts";
import { readLedger } from "../src/ledger.ts";
import {
  ACP_SESSION_FILE,
  findAcpSession,
  planSession,
} from "../src/native-session.ts";
import { importPlan, type Plan } from "../src/plan-store.ts";
import { fakeHerdr } from "./fake-herdr.ts";
import { findHc, type PrivateCore, startPrivateCore } from "./private-core.ts";

setDefaultTimeout(60_000);

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-acp-")));
// The fake program's sessions go to the temp folder, never the real home.
process.env.FAKE_ACP_STORE = join(base, "fake-store");
afterAll(() => {
  try {
    rmSync(base, { recursive: true, force: true });
  } catch {
    // Windows may hold a folder a closed program used a moment ago; it is in the temp folder
  }
});
let n = 0;
const fresh = (name: string) => {
  const d = join(base, `${name}${n++}`);
  mkdirSync(d, { recursive: true });
  return d;
};

// ---------------------------------------------------------------------------
// The client, with plain strings
// ---------------------------------------------------------------------------

function wire(opts: Partial<ConstructorParameters<typeof AcpClient>[0]> = {}) {
  const sent: Record<string, unknown>[] = [];
  const client = new AcpClient({
    write: (l) => sent.push(JSON.parse(l)),
    ...opts,
  });
  const answer = (result: unknown, i = sent.length - 1) =>
    client.feed(JSON.stringify({ jsonrpc: "2.0", id: sent[i]?.id, result }));
  return { client, sent, answer };
}

describe("the ACP client", () => {
  test("initialize asks for protocol 1 with file system and terminal off, and reads loadSession", async () => {
    const w = wire();
    const p = w.client.initialize("9.9.9");
    expect(w.sent[0]).toMatchObject({
      jsonrpc: "2.0",
      method: "initialize",
      params: {
        protocolVersion: ACP_PROTOCOL_VERSION,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
        },
        clientInfo: { name: "fleetctl", version: "9.9.9" },
      },
    });
    w.answer({
      protocolVersion: 1,
      agentCapabilities: { loadSession: true },
      agentInfo: { name: "x", version: "2" },
      authMethods: [{ id: "oauth", name: "Sign in" }],
    });
    expect(await p).toEqual({
      protocolVersion: 1,
      loadSession: true,
      agent: { name: "x", version: "2" },
      authMethods: [{ id: "oauth", name: "Sign in" }],
    });
  });

  test("session/new, session/load, session/prompt and session/cancel carry the session", async () => {
    const w = wire();
    const s = w.client.newSession("/berth");
    expect(w.sent[0]).toMatchObject({
      method: "session/new",
      params: { cwd: "/berth", mcpServers: [] },
    });
    w.answer({ sessionId: "s1" });
    expect(await s).toBe("s1");
    const l = w.client.loadSession("s1", "/berth");
    expect(w.sent[1]).toMatchObject({
      method: "session/load",
      params: { sessionId: "s1", cwd: "/berth", mcpServers: [] },
    });
    w.answer({});
    await l;
    const pr = w.client.prompt("s1", "hi\nthere");
    expect(w.sent[2]).toMatchObject({
      method: "session/prompt",
      params: {
        sessionId: "s1",
        prompt: [{ type: "text", text: "hi\nthere" }],
      },
    });
    w.client.cancel("s1");
    expect(w.sent[3]).toEqual({
      jsonrpc: "2.0",
      method: "session/cancel",
      params: { sessionId: "s1" },
    });
    expect(w.sent[3]?.id).toBeUndefined();
    w.answer({ stopReason: "cancelled" }, 2);
    expect(await pr).toBe("cancelled");
  });

  test("an error answer rejects with its message and code; the end of the program fails what waits", async () => {
    const w = wire();
    const p = w.client.newSession("/b");
    w.client.feed(
      JSON.stringify({
        jsonrpc: "2.0",
        id: w.sent[0]?.id,
        error: { code: -32000, message: "auth required" },
      }),
    );
    await expect(p).rejects.toMatchObject({
      message: "session/new: auth required",
      code: -32000,
    });
    const q = w.client.prompt("s", "x");
    w.client.close("the program ended");
    await expect(q).rejects.toThrow("the program ended");
    await expect(w.client.prompt("s", "y")).rejects.toThrow(
      "the program ended",
    );
  });

  test("updates, noise, a permission request and requests the host does not serve", async () => {
    const updates: AcpUpdate[] = [];
    const noise: string[] = [];
    const w = wire({
      onUpdate: (_s, u) => updates.push(u),
      onNoise: (l) => noise.push(l),
      onPermission: (r) => (r.title === "ok" ? "allow" : null),
    });
    w.client.feed(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: "s",
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "hi" },
          },
        },
      }),
    );
    w.client.feed("not json");
    expect(updates).toEqual([{ kind: "text", text: "hi" }]);
    expect(noise).toEqual(["not json"]);
    for (const title of ["ok", "no"])
      w.client.feed(
        JSON.stringify({
          jsonrpc: "2.0",
          id: title,
          method: "session/request_permission",
          params: { sessionId: "s", toolCall: { title }, options: [] },
        }),
      );
    w.client.feed(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 7,
        method: "fs/read_text_file",
        params: { path: "/x" },
      }),
    );
    await new Promise((r) => setTimeout(r, 10));
    expect(w.sent).toContainEqual({
      jsonrpc: "2.0",
      id: "ok",
      result: { outcome: { outcome: "selected", optionId: "allow" } },
    });
    expect(w.sent).toContainEqual({
      jsonrpc: "2.0",
      id: "no",
      result: { outcome: { outcome: "cancelled" } },
    });
    expect(w.sent.find((m) => m.id === 7)).toMatchObject({
      error: { code: METHOD_NOT_FOUND },
    });
  });

  test("parseUpdate names the updates the host uses", () => {
    expect(
      parseUpdate({
        sessionUpdate: "tool_call",
        toolCallId: "t",
        title: "Run",
        status: "pending",
      }),
    ).toEqual({ kind: "tool", title: "Run", status: "pending", id: "t" });
    expect(parseUpdate({ sessionUpdate: "plan" })).toEqual({
      kind: "other",
      update: "plan",
    });
    expect(
      parseUpdate({
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text: "hm" },
      }),
    ).toEqual({ kind: "thought", text: "hm" });
  });
});

describe("the text of a turn", () => {
  test("new parts are printed as they come", () => {
    const t = new TurnText();
    expect([t.add("he"), t.add("llo")]).toEqual(["he", "llo"]);
    expect(t.all).toBe("hello");
    expect(t.empty).toBe(false);
  });

  test("cumulative text prints only what is new, and a new message whole", () => {
    const t = new TurnText(true);
    expect([
      t.add("he", "m1"),
      t.add("hell", "m1"),
      t.add("hello", "m1"),
    ]).toEqual(["he", "ll", "o"]);
    expect(t.add("second", "m2")).toBe("\nsecond");
    expect(t.add("other")).toBe("\nother");
    expect(new TurnText(true).empty).toBe(true);
  });
});

describe("what the terminal sends", () => {
  test("a typed line is one prompt; backspace edits it", () => {
    const r = new InputReader();
    const ev = [..."helo", "\x7f", "lo", "\r"].flatMap((c) => r.feed(c));
    expect(ev.filter((e) => e.kind === "submit")).toEqual([
      { kind: "submit", text: "hello" },
    ]);
    // CR LF is one Enter, an empty line is nothing.
    expect(r.feed("a\r")).toContainEqual({ kind: "submit", text: "a" });
    expect(r.feed("\n")).toEqual([]);
    expect(r.feed("\r")).toEqual([]);
  });

  test("a bracketed paste of many lines, in pieces, is one prompt", () => {
    const r = new InputReader();
    const ev = [
      "\x1b[200~line one\r",
      "line two\nline",
      " three\x1b[201~",
      "\r",
    ].flatMap((c) => r.feed(c));
    expect(ev.filter((e) => e.kind === "submit")).toEqual([
      { kind: "submit", text: "line one\nline two\nline three" },
    ]);
  });

  test("an unbracketed chunk of several lines is one prompt", () => {
    const r = new InputReader();
    expect(r.feed("one\rtwo\r").filter((e) => e.kind === "submit")).toEqual([
      { kind: "submit", text: "one\ntwo" },
    ]);
  });

  test("Esc alone and Ctrl+C interrupt; an arrow key does not", () => {
    const r = new InputReader();
    expect(r.feed("\x1b")).toEqual([{ kind: "interrupt" }]);
    expect(r.feed("\x03")).toEqual([{ kind: "interrupt" }]);
    expect(r.feed("\x1b[A\x1bOB")).toEqual([]);
    // An interrupt drops what was typed.
    r.feed("half");
    r.feed("\x1b");
    expect(r.feed("\r")).toEqual([]);
  });

  test("OSC 7501 words, a message kept to one field", () => {
    expect(osc7501("idle")).toBe("\x1b]7501;state=idle\x07");
    expect(osc7501("error", "a;b\nc")).toBe(
      "\x1b]7501;state=error;msg=a b c\x07",
    );
  });
});

// ---------------------------------------------------------------------------
// The host, with the fake ACP program in every flavour
// ---------------------------------------------------------------------------

/** The real program and clock, a captured screen and keys typed by the test. */
function testIo(env: Record<string, string> = {}) {
  const real = realHostIo();
  let screen = "";
  let typed: ((c: string) => void) | undefined;
  const io: HostIo = {
    ...real,
    env: { ...real.env, ...env },
    out: (t) => {
      screen += t;
    },
    input: (cb) => {
      typed = cb;
      return () => {
        typed = undefined;
      };
    },
  };
  return {
    io,
    screen: () => screen,
    type: (c: string) => typed?.(c),
    states: () =>
      // biome-ignore lint/suspicious/noControlCharactersInRegex: OSC 7501 starts with Esc
      [...screen.matchAll(/\x1b\]7501;state=(\w+)/g)].map((m) => m[1]),
  };
}

async function until(cond: () => boolean, what: string, ms = 15_000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

const sentLines = (log: string) =>
  existsSync(log)
    ? readFileSync(log, "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as { method?: string; params?: unknown })
    : [];

async function hostWith(
  cls: ShipClass,
  o: { session?: string; env?: Record<string, string> } = {},
) {
  const cwd = fresh("berth");
  const log = join(cwd, "sent.jsonl");
  const t = testIo({ FAKE_ACP_LOG: log, ...o.env });
  const host = new AcpHost(
    { cls, cwd, ...(o.session === undefined ? {} : { session: o.session }) },
    t.io,
  );
  return { host, cwd, log, ...t };
}

/** Types a prompt and waits for the turn to end (idle reported once more). */
async function turn(h: Awaited<ReturnType<typeof hostWith>>, text: string) {
  const idles = h.states().filter((s) => s === "idle").length;
  h.type(`${text}\r`);
  await until(
    () => h.states().filter((s) => s === "idle").length > idles,
    `the turn on "${text}" to end`,
  );
}

describe("the ACP host and the fake ACP program", () => {
  test("normal: a new session in the Berth, the answer as text, idle after the turn", async () => {
    const h = await hostWith(findShipClass("acp-fake"));
    await h.host.start();
    expect(h.states()).toEqual(["idle"]);
    expect(h.host.session).toMatch(/^fake-session-/);
    // The session id is in the Berth, where dispatch finds it.
    const file = JSON.parse(
      readFileSync(join(h.cwd, ...ACP_SESSION_FILE), "utf8"),
    );
    expect(file).toMatchObject({ class: "acp-fake", session: h.host.session });
    expect(findAcpSession({ cwd: h.cwd, since: 0 })).toBe(h.host.session);
    expect(findAcpSession({ cwd: h.cwd, since: Date.now() + 60_000 })).toBe(
      null,
    );
    await turn(h, "What is the brief?");
    expect(h.screen()).toContain("fake answer: What is the brief?");
    expect(h.states()).toEqual(["idle", "working", "idle"]);
    const sent = sentLines(h.log);
    expect(sent.map((m) => m.method)).toEqual([
      "initialize",
      "session/new",
      "session/prompt",
    ]);
    expect(sent[1]?.params).toEqual({ cwd: h.cwd, mcpServers: [] });
    h.host.stop();
    expect(await h.host.done).toBeDefined();
  });

  test.skipIf(process.platform === "win32")(
    "inside herdr, reports idle, working and idle to the pane and releases it on stop",
    async () => {
      const hd = fakeHerdr(join(base, `herdr-acp-${n++}`));
      const h = await hostWith(findShipClass("acp-fake"), { env: hd.env });
      await h.host.start();
      await until(() => hd.reports().length >= 1, "the idle pane report");
      await turn(h, "brief");
      await until(
        () => hd.reports().length >= 3,
        "working and idle pane reports",
      );
      expect(hd.reports().map((c) => c[c.indexOf("--state") + 1])).toEqual([
        "idle",
        "working",
        "idle",
      ]);
      // The pane id comes first; the source and agent name are ours.
      const first = hd.reports()[0] as string[];
      expect(first.slice(0, 3)).toEqual(["pane", "report-agent", "w1:p2"]);
      expect(first.slice(3, 7)).toEqual([
        "--source",
        "fleetcommand",
        "--agent",
        "fleetcommand",
      ]);
      h.host.stop();
      await until(() => hd.releases().length === 1, "the release-agent call");
      expect(hd.releases()[0]?.slice(0, 3)).toEqual([
        "pane",
        "release-agent",
        "w1:p2",
      ]);
      await h.host.done;
    },
  );

  test("a message of many lines (an inbox delivery) is one session/prompt", async () => {
    const h = await hostWith(findShipClass("acp-fake"));
    await h.host.start();
    const idles = h.states().length;
    h.type("\x1b[200~Message 0001 from the supervisor:\rsay hello\x1b[201~\r");
    await until(() => h.states().length >= idles + 2, "the turn to end");
    expect(h.screen()).toContain("hello from the fake ACP program");
    const prompts = sentLines(h.log).filter(
      (m) => m.method === "session/prompt",
    );
    expect(prompts).toHaveLength(1);
    expect(JSON.stringify(prompts[0]?.params)).toContain(
      "Message 0001 from the supervisor:\\nsay hello",
    );
    h.host.stop();
  });

  test("an interrupt sends session/cancel and the terminal goes idle", async () => {
    const h = await hostWith(findShipClass("acp-fake"));
    await h.host.start();
    h.type("work slowly please\r");
    await until(() => h.screen().includes("working slowly"), "the first part");
    expect(h.states().at(-1)).toBe("working");
    h.type("\x1b");
    await until(() => h.states().at(-1) === "idle", "idle after the cancel");
    expect(sentLines(h.log).map((m) => m.method)).toContain("session/cancel");
    expect(h.screen()).toContain("(turn ended: cancelled)");
    // An interrupt while idle sends nothing.
    h.type("\x03");
    expect(
      sentLines(h.log).filter((m) => m.method === "session/cancel"),
    ).toHaveLength(1);
    h.host.stop();
  });

  test("empty turn: text that comes after the answer is still printed before idle", async () => {
    const h = await hostWith(findShipClass("acp-fake-empty"));
    await h.host.start();
    await turn(h, "brief");
    const screen = h.screen();
    expect(screen).toContain("fake answer: brief");
    expect(screen.indexOf("fake answer: brief")).toBeLessThan(
      screen.lastIndexOf("state=idle"),
    );
    expect(screen).not.toContain("(no text in this turn)");
    h.host.stop();
  });

  test("empty turn without the flavour: the turn ends at the answer, saying it had no text", async () => {
    const plain: ShipClass = {
      ...findShipClass("acp-fake-empty"),
      acp: {
        ...(findShipClass("acp-fake-empty").acp as NonNullable<
          ShipClass["acp"]
        >),
        flavour: {},
      },
    };
    const h = await hostWith(plain);
    await h.host.start();
    await turn(h, "brief");
    expect(h.screen()).toContain("(no text in this turn)");
    h.host.stop();
  });

  test("cumulative text: each part is printed once", async () => {
    const h = await hostWith(findShipClass("acp-fake-cumulative"));
    await h.host.start();
    await turn(h, "count");
    const screen = h.screen();
    expect(screen.split("fake answer: count").length - 1).toBe(1);
    expect(screen).not.toContain("fake afake");
    h.host.stop();
  });

  test("gateway: started when it does not answer, then the program starts", async () => {
    const gw = join(fresh("gw"), "gateway");
    const h = await hostWith(findShipClass("acp-fake-gateway"), {
      env: { FAKE_ACP_GATEWAY: gw },
    });
    await h.host.start();
    expect(existsSync(gw)).toBe(true);
    expect(h.screen()).toContain("starting the fake gateway");
    await turn(h, "brief");
    expect(h.screen()).toContain("fake answer: brief");
    h.host.stop();
  });

  test("gateway: one that cannot be started is a plain refusal", async () => {
    const cls = findShipClass("acp-fake-gateway");
    const acp = cls.acp as NonNullable<ShipClass["acp"]>;
    const noStart: ShipClass = {
      ...cls,
      acp: {
        ...acp,
        flavour: {
          needsGateway: {
            ...(acp.flavour?.needsGateway as NonNullable<
              NonNullable<typeof acp.flavour>["needsGateway"]
            >),
            start: undefined,
          },
        },
      },
    };
    const h = await hostWith(noStart, {
      env: { FAKE_ACP_GATEWAY: join(fresh("gw"), "none") },
    });
    await expect(h.host.start()).rejects.toThrow(
      "needs the fake gateway running and it does not answer",
    );
  });

  test("session/load with a recorded id: its history is not printed again, the conversation goes on", async () => {
    const first = await hostWith(findShipClass("acp-fake"));
    await first.host.start();
    await turn(first, "remember the blue door");
    const id = first.host.session;
    first.host.stop();
    await first.host.done;

    const h = await hostWith(findShipClass("acp-fake"), { session: id });
    await h.host.start();
    expect(h.host.session).toBe(id);
    expect(h.screen()).toContain(`resumed session ${id}`);
    expect(h.screen()).toContain("its earlier conversation was loaded");
    expect(h.screen()).not.toContain("fake answer: remember the blue door");
    const sent = sentLines(h.log);
    expect(sent.map((m) => m.method)).toEqual(["initialize", "session/load"]);
    expect(sent[1]?.params).toEqual({
      sessionId: id,
      cwd: h.cwd,
      mcpServers: [],
    });
    // The loaded history counts as a turn in the Berth's record, before any new turn.
    const rec = () =>
      JSON.parse(readFileSync(join(h.cwd, ...ACP_SESSION_FILE), "utf8"));
    expect(rec()).toMatchObject({ session: id, turns: 1 });
    await turn(h, "what came before?");
    expect(h.screen()).toContain(
      "earlier in this session you said: remember the blue door",
    );
    expect(rec()).toMatchObject({ session: id, turns: 2 });
    h.host.stop();
  });

  test("session/load of a session the program does not have is refused with its reason", async () => {
    const h = await hostWith(findShipClass("acp-fake"), {
      session: "fake-session-gone",
    });
    await expect(h.host.start()).rejects.toThrow(
      "acp-fake could not open session fake-session-gone: session/load: session fake-session-gone not found",
    );
    h.host.stop();
  });

  test("a permission request is refused and said on screen", async () => {
    const h = await hostWith(findShipClass("acp-fake"));
    await h.host.start();
    await turn(h, "ask permission");
    expect(h.screen()).toContain('asked permission for "Run the tests"');
    expect(h.screen()).toContain("permission outcome: cancelled");
    h.host.stop();
  });

  test("a program without loadSession is refused at start with a plain reason", async () => {
    const cls = findShipClass("acp-fake");
    const acp = cls.acp as NonNullable<ShipClass["acp"]>;
    const h = await hostWith({
      ...cls,
      acp: { ...acp, launch: [...acp.launch, "--no-load"] },
    });
    await expect(h.host.start()).rejects.toThrow(
      "does not offer session/load (loadSession)",
    );
    h.host.stop();
  });

  test("runAcpHost: a refusal is on screen and the terminal's status, exit code 2", async () => {
    const t = testIo();
    const errs: string[] = [];
    const code = await runAcpHost(
      ["--class", "claude-code", "--cwd", fresh("b")],
      { ...t.io, sleep: async () => {} },
      (l) => errs.push(l),
    );
    expect(code).toBe(2);
    expect(t.screen()).toContain(
      "acp-host: refused: claude-code is not an ACP class",
    );
    expect(t.states()).toEqual(["error"]);
    expect(await runAcpHost([], t.io, (l) => errs.push(l))).toBe(2);
    expect(errs[0]).toBe("--class is required");
  });

  test("a program that is not installed is refused before anything starts", async () => {
    const h = await hostWith({
      ...findShipClass("acp-fake"),
      acp: { launch: ["no-such-acp-program-xyz"] },
    });
    await expect(h.host.start()).rejects.toThrow(
      "no-such-acp-program-xyz is not installed",
    );
  });
});

describe("the acp entry on a Ship Class", () => {
  test("test classes are found by name and never listed with the real ones", () => {
    expect(findShipClass("acp-fake").acp?.launch).toContain(FAKE_ACP_PROGRAM);
    // Only the seven real programs (task P20.SS1.SH1.T3) run over ACP; no test class is listed.
    expect(
      SHIP_CLASSES.filter((c) => c.acp !== undefined).map((c) => c.name),
    ).toEqual([
      "hermes",
      "droid",
      "kimi",
      "devin",
      "openclaw",
      "agent-zero",
      "cursor",
    ]);
    expect(TEST_SHIP_CLASSES.map((c) => c.name)).toEqual([
      "acp-fake",
      "acp-fake-empty",
      "acp-fake-cumulative",
      "acp-fake-gateway",
    ]);
  });

  test("an ACP class starts as fleetctl acp-host, a resume adds --session", () => {
    const cls = findShipClass("acp-fake");
    const host = { ...cls, ...acpHostArgv(cls, ["/bin/fleetctl"]) };
    expect(
      buildArgv(host, { model: "m", extraArgs: ["--session", "s1"] }),
    ).toEqual([
      "/bin/fleetctl",
      "acp-host",
      "--class",
      "acp-fake",
      "--model",
      "m",
      "--session",
      "s1",
    ]);
    expect(planSession(cls)).toEqual({ kind: "find", find: "acp-host" });
  });

  test("the program's own folder and environment", () => {
    expect(
      programEnv(
        {
          launch: ["x"],
          env: { A: "1" },
          home: { env: "X_HOME", dir: "~/.x" },
        },
        { PATH: "p" },
        "/stand-in/home",
      ),
    ).toEqual({ PATH: "p", A: "1", X_HOME: join("/stand-in/home", ".x") });
  });
});

// ---------------------------------------------------------------------------
// Dispatch, the inbox and an interrupt in a private herdr-core
// ---------------------------------------------------------------------------

const hc = findHc();
const PLAN = JSON.parse(
  readFileSync(join(import.meta.dir, "fixtures", "plan-sample.json"), "utf8"),
) as Plan;
const TASK = "P1.SS1.SH2.T1";

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

describe.skipIf(hc === undefined)(
  "a Task dispatched to the acp-fake class in a private core (skipped without hc)",
  () => {
    let core: PrivateCore;
    let session: HcSession | undefined;
    const log = join(base, "core-sent.jsonl");
    beforeAll(() => {
      core = startPrivateCore(hc as string, {
        FAKE_ACP_LOG: log,
        FAKE_ACP_STORE: join(base, "fake-store"),
      });
    });
    afterAll(() => {
      session?.close();
      core?.stop();
    });

    test("the brief's answer as text, idle after, ship.session, an inbox message, an interrupt", async () => {
      const repo = fresh("repo");
      git(repo, "init", "-q");
      git(repo, "config", "user.email", "t@example.invalid");
      git(repo, "config", "user.name", "t");
      writeFileSync(join(repo, "a.txt"), "a\n");
      writeFileSync(join(repo, ".gitignore"), ".fleet/\n");
      git(repo, "add", "a.txt", ".gitignore");
      git(repo, "commit", "-q", "-m", "init");
      commission(repo);
      await importPlan(repo, JSON.stringify(PLAN), { home: base });

      session = await core.connect(60_000);
      const client = createHcClient(session);
      await client.hello();
      const ops = createTerminalOps(client as HcClient);
      const r = await dispatchTask(
        client,
        {
          task: TASK,
          repo,
          kind: "build",
          shipClass: findShipClass("acp-fake"),
          readyTimeoutMs: 40_000,
        },
        { home: base, ledger: { home: base, mirrorDir: null }, machine: "mac" },
      );
      const address = r.address;
      const stateOf = async () =>
        (await listAgents(client)).find((a) => a.address === address);
      // The first turn (the brief) ends idle with the answer on screen.
      const end = Date.now() + 40_000;
      for (;;) {
        const row = await stateOf();
        if (row?.state === "idle" && row.turn >= 1) break;
        if (Date.now() > end) throw new Error(`still ${row?.state}`);
        await new Promise((res) => setTimeout(res, 250));
      }
      const screen = async () => (await ops.read(address)).text;
      expect(await screen()).toContain("fake answer:");
      // ship.session holds the ACP session id.
      const records = readLedger(
        join(repo, ".fleet", "ledger", "events.jsonl"),
      ).records;
      const sess = records.filter((x) => x.kind === "ship.session");
      expect(sess).toHaveLength(1);
      expect(sess[0]?.data).toMatchObject({
        task: TASK,
        class: "acp-fake",
        berth: r.berth.path,
        sector: "mac",
      });
      const id = (sess[0]?.data as { session: string }).session;
      expect(id).toMatch(/^fake-session-/);
      expect(
        JSON.parse(
          readFileSync(join(r.berth.path, ...ACP_SESSION_FILE), "utf8"),
        ).session,
      ).toBe(id);

      // An inbox message: delivered as one session/prompt, then completed.
      const before = sentLines(log).filter(
        (m) => m.method === "session/prompt",
      ).length;
      const msg = await sendInbox(repo, TASK, "say hello");
      const tracker = newInboxTracker();
      const pass = async () => {
        const t = await client.call("terminal.get", { terminal: address });
        return inboxPass(
          repo,
          TASK,
          t,
          async (a, text, guard) => {
            await ops.send(a, text, guard ? { if: "idle" } : {});
          },
          tracker,
          // The fake's turn is over before a pass can see it working: it completes the way a
          // quick turn does for the watcher, idle for the settle time after the delivery.
          { settleMs: 2000 },
        );
      };
      expect((await pass()).delivered).toEqual([msg.num]);
      const done = Date.now() + 30_000;
      let completed: number[] = [];
      while (completed.length === 0) {
        if (Date.now() > done) throw new Error("the message never completed");
        await new Promise((res) => setTimeout(res, 250));
        completed = (await pass()).completed;
      }
      expect(completed).toEqual([msg.num]);
      expect(await screen()).toContain("hello from the fake ACP program");
      const prompts = sentLines(log).filter(
        (m) => m.method === "session/prompt",
      );
      expect(prompts.length - before).toBe(1);
      expect(JSON.stringify(prompts.at(-1)?.params)).toContain("say hello");
      const kinds = readLedger(
        join(repo, ".fleet", "ledger", "events.jsonl"),
      ).records.map((x) => x.kind);
      expect(kinds).toContain(INBOX_DELIVERED);
      expect(kinds).toContain(INBOX_COMPLETED);

      // An interrupt sends session/cancel and the terminal goes idle.
      await ops.send(address, "work slowly please");
      const w = Date.now() + 20_000;
      while ((await stateOf())?.state !== "working") {
        if (Date.now() > w) throw new Error("never working");
        await new Promise((res) => setTimeout(res, 100));
      }
      await ops.interrupt(address, 10);
      const i = Date.now() + 20_000;
      while ((await stateOf())?.state !== "idle") {
        if (Date.now() > i) throw new Error("not idle after the interrupt");
        await new Promise((res) => setTimeout(res, 100));
      }
      expect(sentLines(log).map((m) => m.method)).toContain("session/cancel");
      await closeAgent(client, address);
    }, 120_000);
  },
);
