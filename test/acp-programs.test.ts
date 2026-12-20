// Task P20.SS1.SH1.T3: the seven ACP agent programs as Ship Class entries. Each entry starts
// under the ACP host against the fake ACP program set to its flavour; a program that is not
// installed is refused at dispatch with how to install it; doctor's version table lists each
// program, a missing one as "not installed". Same command on macOS and Windows:
// bun test test/acp-programs.test.ts
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { AcpHost, type HostIo, osc7501, realHostIo } from "../src/acp-host.ts";
import {
  ACP_SHIP_CLASSES,
  AdapterError,
  FAKE_ACP_PROGRAM,
  findShipClass,
  launchAgent,
  SHIP_CLASSES,
  type ShipClass,
} from "../src/adapters.ts";
import { CursorDriver, runCursorDriver } from "../src/cursor-driver.ts";
import { reportLines, shipPrograms } from "../src/fleet-versions.ts";

setDefaultTimeout(30_000);

// The fake program's sessions go to the temp folder, never the real home.
process.env.FAKE_ACP_STORE = mkdtempSync(join(tmpdir(), "fleet-acp-store-"));

const NAMES = [
  "hermes",
  "droid",
  "kimi",
  "devin",
  "openclaw",
  "agent-zero",
  "cursor",
];
const PROGRAMS: Record<string, string> = {
  hermes: "hermes",
  droid: "droid",
  kimi: "kimi",
  devin: "devin",
  openclaw: "openclaw",
  "agent-zero": "a0",
  cursor: "cursor-agent",
};
const bun = process.versions.bun === undefined ? "bun" : process.execPath;

const entry = (name: string) => findShipClass(name);

describe("the seven entries", () => {
  test("each is a Ship Class with an acp entry, versionFlags and both hints", () => {
    expect(ACP_SHIP_CLASSES.map((c) => c.name)).toEqual(NAMES);
    for (const n of NAMES) {
      const c = entry(n);
      expect(SHIP_CLASSES).toContain(c);
      expect(c.program).toBe(PROGRAMS[n] as string);
      expect(c.acp?.launch.length).toBeGreaterThan(0);
      expect(c.versionFlags?.flags.length).toBeGreaterThan(0);
      expect(c.installHint).toBeTruthy();
      expect(c.signinHint).toBeTruthy();
      expect(c.requireProgram).toBe(true);
      expect(c.resume?.find).toBe("acp-host");
    }
  });

  test("the commands as each program's own docs give them", () => {
    expect(entry("hermes").acp?.launch).toEqual(["hermes", "acp"]);
    expect(entry("droid").acp?.launch).toEqual([
      "droid",
      "exec",
      "--output-format",
      "acp",
    ]);
    expect(entry("kimi").acp?.launch).toEqual(["kimi", "acp"]);
    expect(entry("devin").acp?.launch).toEqual(["devin", "acp"]);
    expect(entry("openclaw").acp?.launch).toEqual(["openclaw", "acp"]);
    expect(entry("agent-zero").acp?.launch).toEqual(["a0", "acp"]);
    expect(entry("cursor").acp?.launch.at(-1)).toBe("cursor-driver");
    expect(entry("cursor").acp?.requires).toBe("cursor-agent");
  });

  test("the quirks: Kimi and OpenClaw empty turn, Agent Zero cumulative text, OpenClaw gateway", () => {
    expect(entry("kimi").acp?.flavour?.emptyTurn).toBeTruthy();
    expect(entry("openclaw").acp?.flavour?.emptyTurn).toBeTruthy();
    expect(entry("openclaw").acp?.flavour?.needsGateway?.probe).toBeTruthy();
    expect(entry("agent-zero").acp?.flavour?.cumulativeText).toBe(true);
    for (const n of ["hermes", "droid", "devin", "cursor"])
      expect(entry(n).acp?.flavour).toBeUndefined();
  });

  test("Droid's key comes from the secret store, never from the entry", () => {
    const droid = entry("droid");
    expect(droid.acp?.secretEnv).toEqual({
      env: "FACTORY_API_KEY",
      secret: "factory-api-key",
    });
    expect(JSON.stringify(droid)).not.toMatch(/fk-|sk-/);
    expect(droid.acp?.env?.FACTORY_API_KEY).toBeUndefined();
  });

  test("the names Cloudroom and room-cli appear nowhere in the entries", () => {
    const text = JSON.stringify(ACP_SHIP_CLASSES).toLowerCase();
    expect(text).not.toContain("cloudroom");
    expect(text).not.toContain("room-cli");
  });
});

// ---------------------------------------------------------------------------
// Each entry started against the fake ACP program in its flavour
// ---------------------------------------------------------------------------

function fakeLaunchOf(real: ShipClass): ShipClass {
  const flavour = real.acp?.flavour?.cumulativeText
    ? "cumulative"
    : real.acp?.flavour?.emptyTurn
      ? "empty"
      : "normal";
  const gateway = real.acp?.flavour?.needsGateway;
  const gw = join(mkdtempSync(join(tmpdir(), "fleet-acp-prog-")), "gateway");
  const fake = (...a: string[]) => [bun, FAKE_ACP_PROGRAM, ...a];
  return {
    ...real,
    acp: {
      launch: fake("--flavour", gateway === undefined ? flavour : "gateway"),
      requires: bun,
      env: { FAKE_ACP_GATEWAY: gw },
      flavour: {
        ...real.acp?.flavour,
        ...(gateway === undefined
          ? {}
          : {
              needsGateway: {
                name: gateway.name,
                probe: fake("gateway", "status"),
                start: fake("gateway", "start"),
                waitMs: 10_000,
              },
            }),
        ...(real.acp?.flavour?.emptyTurn
          ? { emptyTurn: { waitMs: 3000 } }
          : {}),
      },
    },
  };
}

async function until(cond: () => boolean, what: string, ms = 15_000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe("each entry runs under the ACP host against the fake program", () => {
  for (const n of NAMES.filter((x) => x !== "cursor")) {
    test(`${n}: a session, one turn, its text on the screen, idle after`, async () => {
      const real = realHostIo();
      let screen = "";
      let typed: ((c: string) => void) | undefined;
      const io: HostIo = {
        ...real,
        out: (t) => {
          screen += t;
        },
        input: (cb) => {
          typed = cb;
          return () => {};
        },
        secret: async () => "test-key-not-real",
      };
      const cwd = mkdtempSync(join(tmpdir(), "fleet-acp-berth-"));
      const cls = fakeLaunchOf(entry(n));
      const host = new AcpHost({ cls: { ...cls, name: n }, cwd }, io);
      await host.start();
      const idles = () => (screen.match(/state=idle/g) ?? []).length;
      const before = idles();
      typed?.("brief\r");
      await until(() => idles() > before, "the turn to end");
      expect(screen).toContain("fake answer: brief");
      if (n === "agent-zero") expect(screen).not.toContain("fake afake");
      expect(host.session).toMatch(/^fake-session-/);
      host.stop();
    });
  }
});

describe("a program that is not installed is refused at dispatch", () => {
  for (const n of NAMES) {
    test(`${n}: 'not installed', how to install it, nothing started`, async () => {
      const calls: string[] = [];
      const client = {
        call: async (m: string) => {
          calls.push(m);
          return {};
        },
      };
      const cls = entry(n);
      const err = await launchAgent(
        client as never,
        cls,
        {},
        {
          which: () => null,
          findProgram: () => ({ path: null }) as never,
          self: ["fleetctl"],
        },
      ).then(
        () => undefined,
        (e) => e as AdapterError,
      );
      expect(err).toBeInstanceOf(AdapterError);
      expect(err?.message).toContain(
        `${cls.acp?.requires ?? cls.program} is not installed`,
      );
      expect(err?.message).toContain("to install it");
      expect(err?.message).toContain(cls.installHint as string);
      expect(err?.message).toContain("nothing was bought");
      expect(calls.filter((c) => c === "terminal.run")).toEqual([]);
    });
  }

  test("a version whose help lacks the ACP subcommand is refused, naming it", async () => {
    const err = await launchAgent(
      { call: async () => ({}) } as never,
      entry("kimi"),
      {},
      {
        which: () => "/x/kimi",
        findProgram: () => ({ path: "/x/kimi" }) as never,
        probe: () => "usage: kimi [options] chat",
        self: ["fleetctl"],
      },
    ).then(
      () => undefined,
      (e) => e as AdapterError,
    );
    expect(err?.message).toContain("does not list acp");
    expect(err?.message).toContain("update kimi");
  });
});

describe("doctor's version table", () => {
  test("lists the seven programs; one that is missing reads 'not installed', not drift", () => {
    const programs = shipPrograms().map((p) => p.program);
    for (const p of Object.values(PROGRAMS)) expect(programs).toContain(p);
    const lines = reportLines({
      mac: "mac",
      sectors: [
        {
          name: "local",
          local: true,
          os: "Windows",
          mac: false,
          programs: shipPrograms().map((p) => ({
            ...p,
            ...(p.program === "hermes"
              ? { path: "/x/hermes", raw: "hermes 0.9.1", version: "0.9.1" }
              : {}),
          })),
          drift: [],
        },
      ],
    } as never);
    const row = (p: string) => lines.find((l) => l.includes(` ${p} `)) ?? "";
    expect(row("hermes")).toContain("0.9.1");
    for (const p of [
      "droid",
      "kimi",
      "devin",
      "openclaw",
      "a0",
      "cursor-agent",
    ]) {
      expect(row(p)).toContain("not installed");
      expect(row(p)).not.toContain("DRIFT");
    }
  });
});

// ---------------------------------------------------------------------------
// Cursor: the driver
// ---------------------------------------------------------------------------

describe("the Cursor driver", () => {
  function driver() {
    const sent: Record<string, unknown>[] = [];
    const runs: string[][] = [];
    const d = new CursorDriver({
      send: (m) => sent.push(m),
      createChat: async () => "chat-1",
      run: (chat, cwd, prompt) => {
        runs.push([chat, cwd, prompt]);
        let exit: (c: number | null, e: string) => void = () => {};
        return {
          onText: (cb) => cb(`answer to ${prompt}`),
          onExit: (cb) => {
            exit = cb;
            setTimeout(
              () => exit(prompt.includes("fail") ? 3 : 0, "Not signed in"),
              5,
            );
          },
          kill: () => exit(null, ""),
        };
      },
    });
    return { d, sent, runs };
  }
  const req = (id: number, method: string, params: object) =>
    JSON.stringify({ jsonrpc: "2.0", id, method, params });

  test("initialize offers loadSession; a prompt runs cursor-agent once and ends the turn", async () => {
    const { d, sent, runs } = driver();
    await d.handle(req(1, "initialize", { protocolVersion: 1 }));
    expect(sent[0]).toMatchObject({
      id: 1,
      result: { protocolVersion: 1, agentCapabilities: { loadSession: true } },
    });
    await d.handle(req(2, "session/new", { cwd: "/berth" }));
    expect(sent[1]).toMatchObject({ id: 2, result: { sessionId: "chat-1" } });
    await d.handle(
      req(3, "session/prompt", {
        sessionId: "chat-1",
        prompt: [{ type: "text", text: "hello" }],
      }),
    );
    expect(runs).toEqual([["chat-1", "/berth", "hello"]]);
    expect(sent[2]).toMatchObject({
      method: "session/update",
      params: { update: { content: { text: "answer to hello" } } },
    });
    expect(sent[3]).toMatchObject({
      id: 3,
      result: { stopReason: "end_turn" },
    });
  });

  test("session/load takes a recorded chat; a failing run is an error naming the sign-in", async () => {
    const { d, sent, runs } = driver();
    await d.handle(req(1, "session/load", { sessionId: "old", cwd: "/b" }));
    expect(sent[0]).toMatchObject({ id: 1, result: {} });
    await d.handle(
      req(2, "session/prompt", {
        sessionId: "old",
        prompt: [{ type: "text", text: "fail now" }],
      }),
    );
    expect(runs[0]?.[0]).toBe("old");
    const last = sent.at(-1) as { error?: { message: string } };
    expect(last.error?.message).toContain("cursor-agent login");
    expect(last.error?.message).toContain("Not signed in");
  });

  test("a method it does not offer is answered with an error, never ignored", async () => {
    const { d, sent } = driver();
    await d.handle(req(9, "fs/read_text_file", {}));
    expect(sent[0]).toMatchObject({ id: 9, error: { code: -32601 } });
  });

  test("end to end over stdio with a stand-in cursor-agent", async () => {
    const fake = join(import.meta.dir, "fixtures", "fake-cursor-agent.mjs");
    const { realDriverIo } = await import("../src/cursor-driver.ts");
    const out: string[] = [];
    const io = realDriverIo(bun);
    // The real io runs `<program> <args>`; the stand-in is a script, so it is the first argument.
    const wrapped = {
      ...io,
      send: (m: Record<string, unknown>) => out.push(JSON.stringify(m)),
      createChat: (cwd: string) =>
        new Promise<string>((resolve, reject) => {
          const { spawn } = require("node:child_process");
          const c = spawn(bun, [fake, "create-chat"], { cwd });
          let o = "";
          c.stdout.on("data", (d: Buffer) => {
            o += String(d);
          });
          c.on("exit", (code: number) =>
            code === 0 ? resolve(o.trim()) : reject(new Error("create-chat")),
          );
        }),
      run: (chat: string, cwd: string, prompt: string) => {
        const { spawn } = require("node:child_process");
        const c = spawn(bun, [fake, "-p", "--resume", chat, prompt], { cwd });
        let stderr = "";
        c.stderr.on("data", (d: Buffer) => {
          stderr += String(d);
        });
        return {
          onText: (cb: (t: string) => void) =>
            c.stdout.on("data", (d: Buffer) => cb(String(d))),
          onExit: (cb: (code: number | null, e: string) => void) =>
            c.on("exit", (code: number | null) => cb(code, stderr)),
          kill: () => c.kill(),
        };
      },
    };
    const input = new PassThrough();
    const done = runCursorDriver(wrapped, input);
    input.write(`${req(1, "initialize", {})}\n`);
    input.write(`${req(2, "session/new", { cwd: tmpdir() })}\n`);
    await until(() => out.length >= 2, "the session");
    input.write(
      `${req(3, "session/prompt", { sessionId: "chat-fake-1", prompt: [{ type: "text", text: "hi there" }] })}\n`,
    );
    await until(() => out.some((l) => l.includes("end_turn")), "the turn");
    expect(out.join("\n")).toContain("cursor answer (chat-fake-1): hi there");
    input.end();
    expect(await done).toBe(0);
  });
});

test("osc7501 is still the host's status word (guards the import)", () => {
  expect(osc7501("idle")).toContain("state=idle");
});
