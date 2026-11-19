// Plan task 44: Ship Class adapters. The unit tests run against a scripted fake
// client. The integration tests start a private herdr-core (test/private-core.ts)
// and launch a fake harness (test/fixtures/fake-harness.mjs) in it; they skip
// where there is no `hc` program. The proof with the real harnesses costs model
// tokens and runs only when FLEET_PROOF_LAUNCH is set (see docs/ship-classes.md).
// The same command on macOS and Windows: bun test test/adapters.test.ts
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  AdapterError,
  agentState,
  buildArgv,
  CLASS_LABEL,
  closeAgent,
  findShipClass,
  launchAgent,
  listAgents,
  SHIP_CLASSES,
  type ShipClass,
} from "../src/adapters.ts";
import { runAgentCommand } from "../src/agent-cli.ts";
import { createHcClient } from "../src/herdr/client.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { findHc, type PrivateCore, startPrivateCore } from "./private-core.ts";

const FAKE = join(import.meta.dir, "fixtures", "fake-harness.mjs");

function term(over: Partial<Terminal> = {}): Terminal {
  return {
    address: "t1",
    argv: [],
    cols: 200,
    created_ms: 0,
    cwd: "/work",
    labels: { [CLASS_LABEL]: "claude-code" },
    rows: 120,
    screen: "exact",
    state: "live",
    ...over,
  };
}

/** A fake client: `get` answers from a script, one entry per call (the last repeats). */
function scripted(gets: Terminal[], screens: string[] = [""]) {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  let g = 0;
  let s = 0;
  const client = {
    // biome-ignore lint/suspicious/noExplicitAny: a test double for the generic client
    call: (async (method: string, params: any) => {
      calls.push({ method, params });
      if (method === "terminal.run") return term({ address: "t9" });
      if (method === "terminal.get")
        return gets[Math.min(g++, gets.length - 1)];
      if (method === "terminal.read")
        return { text: screens[Math.min(s++, screens.length - 1)] };
      if (method === "terminal.send") return { started: true, turn: 0 };
      if (method === "terminal.kill") return term({ state: "finished" });
      if (method === "terminal.rm") return { removed: params.terminal };
      if (method === "terminal.list")
        return { terminals: gets, hidden_finished: 0, machines: [] };
      return {};
    }) as never,
  };
  return { client, calls };
}

const noSleep = { sleep: async () => {}, now: (() => 0) as () => number };

describe("the class table", () => {
  test("Claude Code and Codex are plain data entries", () => {
    expect(SHIP_CLASSES.map((c) => c.name)).toEqual(["claude-code", "codex"]);
    for (const c of SHIP_CLASSES) {
      expect(c.program).toBeTruthy();
      expect(c.cheapModel).toBeTruthy();
      expect(c.modelFlag).toBe("--model");
    }
    expect(findShipClass("codex").program).toBe("codex");
  });

  test("an unknown class names the known ones", () => {
    expect(() => findShipClass("gemini")).toThrow(/claude-code, codex/);
  });

  test("a third harness is one more entry", () => {
    const third: ShipClass = {
      name: "third",
      description: "Another harness",
      program: "third-agent",
      args: ["--tui"],
      modelFlag: "-m",
      cheapModel: "small",
      trustPrompts: [],
    };
    expect(findShipClass("third", [...SHIP_CLASSES, third])).toBe(third);
    expect(buildArgv(third, { model: "small" })).toEqual([
      "third-agent",
      "--tui",
      "-m",
      "small",
    ]);
  });

  test("the argument list is program, fixed arguments, model, extras", () => {
    const c = findShipClass("claude-code");
    expect(buildArgv(c)).toEqual(["claude"]);
    expect(buildArgv(c, { model: "haiku", extraArgs: ["--x", "a b"] })).toEqual(
      ["claude", "--model", "haiku", "--x", "a b"],
    );
  });
});

describe("states", () => {
  test("what the core reports maps to the words agent ls prints", () => {
    expect(agentState(term())).toBe("starting");
    expect(agentState(term({ status: { state: "idle" } }))).toBe("idle");
    expect(agentState(term({ status: { state: "done" } }))).toBe("idle");
    expect(agentState(term({ status: { state: "working" } }))).toBe("working");
    expect(agentState(term({ status: { state: "blocked" } }))).toBe("blocked");
    expect(agentState(term({ status: { state: "error" } }))).toBe("error");
    expect(agentState(term({ status: { state: "odd" } }))).toBe("unknown");
    expect(agentState(term({ state: "finished", status: null }))).toBe(
      "exited",
    );
  });
});

describe("launching against a scripted client", () => {
  test("starts from an argument list, labels it, waits for idle, sends the message", async () => {
    const { client, calls } = scripted([
      term(),
      term({ status: { state: "idle" } }),
    ]);
    const r = await launchAgent(
      client,
      findShipClass("claude-code"),
      { cwd: "/work", name: "a1", model: "haiku", message: "hello" },
      noSleep,
    );
    expect(r.address).toBe("t9");
    expect(r.message).toEqual({ started: true });
    const run = calls.find((c) => c.method === "terminal.run");
    expect(run?.params).toEqual({
      argv: ["claude", "--model", "haiku"],
      cwd: "/work",
      name: "a1",
      labels: { [CLASS_LABEL]: "claude-code" },
      no_parent: true,
      no_notify: true,
    });
    expect("line" in (run?.params ?? {})).toBe(false);
    const send = calls.find((c) => c.method === "terminal.send");
    expect(send?.params).toEqual({ terminal: "t9", text: "hello" });
    // the message went in after the agent was idle, not before
    const methods = calls.map((c) => c.method);
    expect(methods.indexOf("terminal.send")).toBeGreaterThan(
      methods.lastIndexOf("terminal.get"),
    );
  });

  test("a trust prompt on screen is answered once", async () => {
    const { client, calls } = scripted(
      [term(), term(), term({ status: { state: "idle" } })],
      ["Quick safety check: Is this a project you created or one you trust?"],
    );
    const r = await launchAgent(
      client,
      findShipClass("claude-code"),
      {},
      noSleep,
    );
    expect(r.answered).toEqual([
      "Is this a project you created or one you trust",
    ]);
    const keys = calls.filter((c) => c.method === "terminal.keys");
    expect(keys.map((k) => k.params)).toEqual([
      { terminal: "t9", keys: ["down"] },
      { terminal: "t9", keys: ["enter"] },
    ]);
    expect(r.message).toBeUndefined();
  });

  test("a program that ends first fails the launch and its terminal is cleaned up", async () => {
    const { client, calls } = scripted([
      term({ state: "finished", exit_code: 3, reason: "exited" }),
    ]);
    const e = await launchAgent(
      client,
      findShipClass("codex"),
      {},
      noSleep,
    ).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(AdapterError);
    expect((e as AdapterError).kind).toBe("exited");
    expect((e as AdapterError).message).toContain("exit code 3");
    expect(calls.map((c) => c.method)).toContain("terminal.kill");
  });

  test("an agent that never becomes idle times out", async () => {
    const { client } = scripted([term()]);
    let t = 0;
    const e = await launchAgent(
      client,
      findShipClass("codex"),
      { readyTimeoutMs: 1000 },
      {
        sleep: async () => {},
        now: () => {
          t += 600;
          return t;
        },
      },
    ).catch((x: unknown) => x);
    expect((e as AdapterError).kind).toBe("not_ready");
  });

  test("close kills, then removes the finished terminal", async () => {
    const { client, calls } = scripted([term()]);
    await closeAgent(client, "t9");
    expect(calls.map((c) => c.method)).toEqual([
      "terminal.kill",
      "terminal.rm",
    ]);
  });

  test("agent ls lists only terminals that carry a class label", async () => {
    const { client } = scripted([
      term({ address: "t1", name: "a", status: { state: "working" }, turn: 2 }),
      term({ address: "t2", labels: {} }),
      term({
        address: "t3",
        labels: { [CLASS_LABEL]: "codex" },
        state: "finished",
      }),
    ]);
    const rows = await listAgents(client);
    expect(rows.map((r) => [r.address, r.class, r.state, r.turn])).toEqual([
      ["t1", "claude-code", "working", 2],
      ["t3", "codex", "exited", 0],
    ]);
  });
});

describe("fleetctl agent (fake session)", () => {
  function run(args: string[], gets: Terminal[]) {
    const out: string[] = [];
    const err: string[] = [];
    const { client } = scripted(gets);
    const session = {
      request: (method: string, params?: object) =>
        method === "hello"
          ? Promise.resolve({
              generation: 1,
              core: {},
              features: [],
              methods: [],
            })
          : (
              client.call as unknown as (
                m: string,
                p?: object,
              ) => Promise<unknown>
            )(method, params),
      close: () => {},
    } as unknown as HcSession;
    return runAgentCommand(args, {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      connect: async () => session,
    }).then((code) => ({ code, out, err }));
  }

  test("ls --json prints the rows", async () => {
    const r = await run(
      ["ls", "--json"],
      [term({ name: "a1", status: { state: "idle" } })],
    );
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out.join("\n"))).toEqual([
      {
        address: "t1",
        name: "a1",
        class: "claude-code",
        state: "idle",
        status: "idle",
        turn: 0,
        cwd: "/work",
      },
    ]);
  });

  test("ls prints a table, and `no agents` for none", async () => {
    const t = await run(
      ["ls"],
      [term({ name: "a1", status: { state: "idle" } })],
    );
    expect(t.out[0]).toMatch(/^ADDRESS\s+NAME\s+CLASS\s+STATE/);
    expect(t.out[1]).toMatch(/^t1\s+a1\s+claude-code\s+idle/);
    const none = await run(["ls"], [term({ labels: {} })]);
    expect(none.out).toEqual(["no agents"]);
  });

  test("bad usage and an unknown class fail with exit code 1", async () => {
    expect((await run([], [term()])).code).toBe(1);
    expect((await run(["ls", "--nope"], [term()])).code).toBe(1);
    expect((await run(["ls", "extra"], [term()])).code).toBe(1);
    const unknown = await run(["launch", "gemini"], [term()]);
    expect(unknown.code).toBe(1);
    expect(unknown.err.join("\n")).toContain("unknown_class");
  });
});

const hc = findHc();

describe.skipIf(hc === undefined)(
  "a fake harness in a private core (skipped without hc)",
  () => {
    let core: PrivateCore;
    let session: HcSession | undefined;
    const fake: ShipClass = {
      name: "fake",
      description: "test harness",
      program: process.execPath,
      args: [FAKE],
      modelFlag: "--model",
      cheapModel: "none",
      trustPrompts: [{ text: "Do you trust this folder", keys: ["y"] }],
    };

    beforeAll(() => {
      core = startPrivateCore(hc as string);
    });
    afterAll(() => {
      session?.close();
      core?.stop();
    });

    async function waitFor(
      client: ReturnType<typeof createHcClient>,
      want: string,
      address: string,
    ) {
      const deadline = Date.now() + 40_000;
      for (;;) {
        const rows = await listAgents(client);
        const row = rows.find((r) => r.address === address);
        if (row?.state === want) return row;
        if (Date.now() > deadline)
          throw new Error(`still ${row?.state}, wanted ${want}`);
        await new Promise((r) => setTimeout(r, 250));
      }
    }

    test("idle, then working, then idle again, as agent ls reports it", async () => {
      session = await core.connect(60_000);
      const client = createHcClient(session);
      await client.hello();
      const r = await launchAgent(client, fake, {
        name: "fk44",
        message: "go",
        readyTimeoutMs: 40_000,
      });
      expect(r.terminal.status?.state).toBe("idle");
      expect(r.message?.started).toBe(true);
      await waitFor(client, "working", r.address);
      const done = await waitFor(client, "idle", r.address);
      expect(done.class).toBe("fake");
      expect(done.status).toBe("done");
      expect(done.turn).toBe(1);
      await closeAgent(client, r.address);
      expect(await listAgents(client, { all: true })).toEqual([]);
    });

    test("a trust prompt is answered through the terminal", async () => {
      session ??= await core.connect(60_000);
      const client = createHcClient(session);
      const r = await launchAgent(client, fake, {
        extraArgs: ["--trust"],
        readyTimeoutMs: 40_000,
      });
      expect(r.answered).toEqual(["Do you trust this folder"]);
      await closeAgent(client, r.address);
    });

    test("a harness that dies at start fails the launch and leaves nothing behind", async () => {
      session ??= await core.connect(60_000);
      const client = createHcClient(session);
      const e = await launchAgent(client, fake, {
        extraArgs: ["--crash"],
        readyTimeoutMs: 40_000,
      }).catch((x: unknown) => x);
      expect((e as AdapterError).kind).toBe("exited");
      expect(await listAgents(client, { all: true })).toEqual([]);
    });
  },
);
