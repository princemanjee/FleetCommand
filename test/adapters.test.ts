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
  AGY_FILE_TOKEN_ENV,
  AUTH_SETTLE_MS,
  agentState,
  buildArgv,
  CLASS_LABEL,
  closeAgent,
  findShipClass,
  isSelected,
  launchAgent,
  listAgents,
  PROMPT_SETTLE_MS,
  RUN_SETTLE_MS,
  SHIP_CLASSES,
  type ShipClass,
  unwrapNpmShim,
} from "../src/adapters.ts";
import { runAgentCommand } from "../src/agent-cli.ts";
import { createHcClient } from "../src/herdr/client.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { allowCodexOnWindows } from "./codex-on-windows.ts";
import { findHc, type PrivateCore, startPrivateCore } from "./private-core.ts";

allowCodexOnWindows();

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

describe("the model on the terminal", () => {
  test("a launch records it in fleet.model, and `agent ls` gives it back", async () => {
    const idle = term({
      labels: { [CLASS_LABEL]: "claude-code", "fleet.model": "opus" },
      status: { state: "idle" },
    } as Partial<Terminal>);
    const m = scripted([idle]);
    await launchAgent(
      m.client,
      findShipClass("claude-code"),
      { model: "opus" },
      noSleep,
    );
    const run = m.calls.find((c) => c.method === "terminal.run");
    expect(run?.params.labels).toMatchObject({ "fleet.model": "opus" });
    expect((await listAgents(m.client))[0]).toMatchObject({ model: "opus" });
  });
});

describe("the class table", () => {
  test("Claude Code and Codex are plain data entries", () => {
    expect(SHIP_CLASSES.map((c) => c.name)).toEqual([
      "claude-code",
      "codex",
      "antigravity",
      "opencode",
      "gemini",
      "perplexity",
      "pi",
      "hermes",
      "droid",
      "kimi",
      "devin",
      "openclaw",
      "agent-zero",
      "cursor",
    ]);
    for (const c of SHIP_CLASSES) {
      expect(c.program).toBeTruthy();
      expect(c.cheapModel).toBeTruthy();
      expect(c.modelFlag).toBe("--model");
    }
    expect(findShipClass("codex").program).toBe("codex");
  });

  test("an unknown class names the known ones", () => {
    expect(() => findShipClass("nope")).toThrow(
      /claude-code, codex, antigravity, opencode, gemini/,
    );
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

const PROMPT =
  "Quick safety check: Is this a project you created or one you trust?";

/**
 * A fake core around Claude Code's folder-trust menu, on a virtual clock that only `sleep`
 * advances. The menu starts on "No, exit"; at `redrawAt` ms it is drawn again with the
 * selection back on "No, exit", the way Claude Code does about 130 ms after it first
 * draws, and the first `lostDowns` presses of `down` do nothing. Enter on "No, exit" ends
 * the program; on "Yes" it starts it.
 */
function trustMenu(
  o: {
    redrawAt?: number;
    lostDowns?: number;
    prompt?: string;
    yes?: string;
  } = {},
) {
  let t = 0;
  let choice = 0;
  let redrawn = false;
  let lost = o.lostDowns ?? 0;
  let outcome: "open" | "accepted" | "exited" = "open";
  const keys: { at: number; key: string }[] = [];
  const catchUp = (): void => {
    if (!redrawn && t >= (o.redrawAt ?? 130)) {
      redrawn = true;
      if (outcome === "open") choice = 0;
    }
  };
  const screen = (): string =>
    [
      o.prompt ?? PROMPT,
      ` ${choice === 0 ? "❯" : " "} No, exit`,
      ` ${choice === 1 ? "❯" : " "} ${o.yes ?? "Yes, I trust this folder"}`,
    ].join("\n");
  const client = {
    // biome-ignore lint/suspicious/noExplicitAny: a test double for the generic client
    call: (async (method: string, params: any) => {
      catchUp();
      if (method === "terminal.run") return term({ address: "t9" });
      if (method === "terminal.get")
        return outcome === "accepted"
          ? term({ status: { state: "idle" } })
          : outcome === "exited"
            ? term({ state: "finished", exit_code: 1, reason: "exited" })
            : term({ status: { state: "blocked" } });
      if (method === "terminal.read")
        return { text: outcome === "open" ? screen() : "ready" };
      if (method === "terminal.keys") {
        for (const key of params.keys as string[]) {
          keys.push({ at: t, key });
          if (key === "down" && lost > 0) lost--;
          else if (key === "down") choice = 1;
          else if (key === "enter" && outcome === "open")
            outcome = choice === 1 ? "accepted" : "exited";
        }
        return {};
      }
      if (method === "terminal.kill") return term({ state: "finished" });
      if (method === "terminal.rm") return { removed: params.terminal };
      return {};
    }) as never,
  };
  const deps = {
    sleep: async (ms: number) => {
      t += ms;
    },
    now: () => t,
  };
  return { client, deps, keys, outcome: () => outcome };
}

describe("the folder-trust menu", () => {
  test("the selection marker is found on the named entry only", () => {
    const yes = ["Is this ok?", "   No, exit", " ❯ Yes, I trust this folder"];
    expect(isSelected(yes.join("\n"), "Yes, I trust this folder")).toBe(true);
    expect(isSelected(yes.join("\n"), "No, exit")).toBe(false);
    const no = ["❯ No, exit", "   Yes, I trust this folder"];
    expect(isSelected(no.join("\n"), "yes, i trust")).toBe(false);
    expect(isSelected("no menu here", "Yes")).toBe(false);
  });

  test("no key is sent until the prompt has been on screen for a settling time", async () => {
    const m = trustMenu({ redrawAt: 0 });
    const r = await launchAgent(
      m.client,
      findShipClass("claude-code"),
      {},
      m.deps,
    );
    expect(r.answered).toHaveLength(1);
    expect(m.keys[0]?.at).toBeGreaterThanOrEqual(PROMPT_SETTLE_MS);
  });

  test("Enter is pressed once the trust entry is selected: down, then enter", async () => {
    const m = trustMenu();
    const r = await launchAgent(
      m.client,
      findShipClass("claude-code"),
      {},
      m.deps,
    );
    expect(m.keys.map((k) => k.key)).toEqual(["down", "enter"]);
    expect(m.outcome()).toBe("accepted");
    expect(r.answered).toEqual([
      "Is this a project you created or one you trust",
    ]);
  });

  test("Claude Code 2.1.353's wording, folder and repository, is answered Yes the same way", async () => {
    for (const [prompt, yes] of [
      ["Trust this folder?", "Yes, I trust this folder"],
      ["Trust this repository?", "Yes, I trust this repository"],
    ] as const) {
      const m = trustMenu({ prompt, yes });
      const r = await launchAgent(
        m.client,
        findShipClass("claude-code"),
        {},
        m.deps,
      );
      expect(m.keys.map((k) => k.key)).toEqual(["down", "enter"]);
      expect(m.outcome()).toBe("accepted");
      expect(r.answered).toEqual([prompt]);
    }
  });

  test("a move the harness redrew away is made again, and Enter never lands on 'No, exit'", async () => {
    // The redraw comes after the first `down`: the old answer (down, enter) exited here.
    const m = trustMenu({ redrawAt: PROMPT_SETTLE_MS + 200 });
    await launchAgent(m.client, findShipClass("claude-code"), {}, m.deps);
    expect(m.keys.map((k) => k.key)).toEqual(["down", "down", "enter"]);
    expect(m.outcome()).toBe("accepted");
  });

  test("a menu that will not move fails the launch with no Enter sent", async () => {
    const m = trustMenu({ lostDowns: 100 });
    const e = await launchAgent(
      m.client,
      findShipClass("claude-code"),
      {},
      m.deps,
    ).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(AdapterError);
    expect((e as AdapterError).kind).toBe("not_ready");
    expect((e as AdapterError).message).toContain("Yes, I trust this folder");
    expect(m.keys.some((k) => k.key === "enter")).toBe(false);
    expect(m.outcome()).toBe("open");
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
      labels: { [CLASS_LABEL]: "claude-code", "fleet.model": "haiku" },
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

  test("a plain trust prompt on screen is answered once", async () => {
    const { client, calls } = scripted(
      [term(), term(), term({ status: { state: "idle" } })],
      ["Do you trust the contents of this directory?"],
    );
    const r = await launchAgent(client, findShipClass("codex"), {}, noSleep);
    expect(r.answered).toEqual(["Do you trust the contents of this directory"]);
    const keys = calls.filter((c) => c.method === "terminal.keys");
    expect(keys.map((k) => k.params)).toEqual([
      { terminal: "t9", keys: ["enter"] },
    ]);
    expect(r.message).toBeUndefined();
  });

  test("Codex's update menu is skipped with Esc, never updated", async () => {
    const { client, calls } = scripted(
      [term(), term(), term({ status: { state: "idle" } })],
      [
        "Update available · 0.172.0 → 0.179.0\n› 1. Update now (runs `npm install -g @openai/codex`)\n  2. Skip\n  3. Skip until next version",
      ],
    );
    const r = await launchAgent(client, findShipClass("codex"), {}, noSleep);
    expect(r.answered).toEqual(["Skip until next version"]);
    const keys = calls.filter((c) => c.method === "terminal.keys");
    expect(keys.map((k) => k.params)).toEqual([
      { terminal: "t9", keys: ["esc"] },
    ]);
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
    // it first reads the terminal, for a tunnel label (a local route, plan task 123)
    expect(calls.map((c) => c.method)).toEqual([
      "terminal.get",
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

  // Task P2.SS1.SH1.T74: two repos share task ids, so a row names the repo its task belongs to.
  test("agent ls names each agent's spacedock beside its task", async () => {
    const { client } = scripted([
      term({
        address: "t1",
        labels: {
          [CLASS_LABEL]: "claude-code",
          "fleet.task": "P1.SS1.SH1.T1",
          "fleet.spacedock": "GambitFighters",
        },
      }),
      term({
        address: "t2",
        labels: {
          [CLASS_LABEL]: "claude-code",
          "fleet.task": "P1.SS1.SH1.T1",
          "fleet.spacedock": "PRMLLMLibrary",
        },
      }),
      term({ address: "t3", labels: { [CLASS_LABEL]: "codex" } }),
    ]);
    const rows = await listAgents(client);
    expect(rows.map((r) => [r.address, r.task, r.spacedock])).toEqual([
      ["t1", "P1.SS1.SH1.T1", "GambitFighters"],
      ["t2", "P1.SS1.SH1.T1", "PRMLLMLibrary"],
      ["t3", undefined, undefined],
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
    expect(t.out[1]).toMatch(/^t1\s+a1\s+claude-code\s+waiting for orders/);
    const none = await run(["ls"], [term({ labels: {} })]);
    expect(none.out).toEqual(["no agents"]);
  });

  test("bad usage and an unknown class fail with exit code 1", async () => {
    expect((await run([], [term()])).code).toBe(1);
    expect((await run(["ls", "--nope"], [term()])).code).toBe(1);
    expect((await run(["ls", "extra"], [term()])).code).toBe(1);
    const unknown = await run(["launch", "nope"], [term()]);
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

    test("a menu that is redrawn after the first key is still answered, launch after launch", async () => {
      session ??= await core.connect(60_000);
      const client = createHcClient(session);
      const menu: ShipClass = {
        ...fake,
        name: "fake-menu",
        trustPrompts: [
          {
            text: "Is this a project you created or one you trust",
            keys: ["enter"],
            select: { choice: "Yes, I trust this folder", key: "down" },
          },
        ],
      };
      // Back to back, as the Windows failure came: each launch must reach idle.
      for (let i = 0; i < 4; i++) {
        const r = await launchAgent(client, menu, {
          extraArgs: ["--menu"],
          readyTimeoutMs: 40_000,
        });
        expect(r.answered).toEqual([
          "Is this a project you created or one you trust",
        ]);
        expect(r.terminal.status?.state).toBe("idle");
        await closeAgent(client, r.address);
      }
    }, 120_000);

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

describe("Claude Code's question about CLAUDE.md imports from outside the berth (plan task 156)", () => {
  test("it is answered with its safe default, No, and the launch goes on", async () => {
    let t = 0;
    let open = true;
    let selected = 0; // 0 = "No, disable external imports" (the default), 1 = "Yes, allow"
    const keys: string[] = [];
    const client = {
      // biome-ignore lint/suspicious/noExplicitAny: a test double for the generic client
      call: (async (method: string, params: any) => {
        if (method === "terminal.run") return term({ address: "t9" });
        if (method === "terminal.get")
          return open
            ? term({ status: null })
            : term({ status: { state: "idle" } });
        if (method === "terminal.read")
          return {
            text: open
              ? [
                  "Allow external CLAUDE.md file imports?",
                  ` ${selected === 0 ? "❯" : " "} No, disable external imports`,
                  ` ${selected === 1 ? "❯" : " "} Yes, allow external imports`,
                ].join("\n")
              : "ready",
          };
        if (method === "terminal.keys") {
          for (const k of params.keys as string[]) {
            keys.push(k);
            if (k === "up") selected = 0;
            if (k === "down") selected = 1;
            if (k === "enter") open = false;
          }
          return {};
        }
        return {};
      }) as never,
    };
    const r = await launchAgent(
      client,
      findShipClass("claude-code"),
      {},
      {
        sleep: async (ms: number) => {
          t += ms;
        },
        now: () => t,
      },
    );
    expect(keys).toEqual(["enter"]);
    expect(selected).toBe(0);
    expect(r.answered).toEqual(["Allow external CLAUDE.md file imports"]);
  });
});

describe("Claude Code's question about a project's .mcp.json servers (bug B3)", () => {
  const fakeClock = () => {
    let t = 0;
    return {
      sleep: async (ms: number) => {
        t += ms;
      },
      now: () => t,
    };
  };

  for (const name of ["claude-code", "perplexity"]) {
    test(`${name}: one server is answered "Continue without using this MCP server" and the launch goes on`, async () => {
      let open = true;
      let selected = 0; // 0 = Use this, 1 = Use this and all future, 2 = Continue without
      const chosen: number[] = [];
      const keys: string[] = [];
      const options = [
        "Use this MCP server",
        "Use this and all future MCP servers in this project",
        "Continue without using this MCP server",
      ];
      const client = {
        // biome-ignore lint/suspicious/noExplicitAny: a test double for the generic client
        call: (async (method: string, params: any) => {
          if (method === "terminal.run") return term({ address: "t9" });
          if (method === "terminal.list") return { terminals: [] };
          if (method === "terminal.get")
            return open
              ? term({ status: null })
              : term({ status: { state: "idle" } });
          if (method === "terminal.read")
            return {
              text: open
                ? [
                    "New MCP server found in this project: mempalace",
                    ...options.map(
                      (o, i) => ` ${selected === i ? "❯" : " "} ${i + 1}. ${o}`,
                    ),
                  ].join("\n")
                : "ready",
            };
          if (method === "terminal.keys") {
            for (const k of params.keys as string[]) {
              keys.push(k);
              if (k === "up") selected = Math.max(0, selected - 1);
              if (k === "down") selected = Math.min(2, selected + 1);
              if (k === "enter") {
                chosen.push(selected);
                open = false;
              }
            }
            return {};
          }
          return {};
        }) as never,
      };
      const r = await launchAgent(
        client,
        findShipClass(name),
        {},
        { ...fakeClock(), which: () => "/bin/claude" },
      );
      expect(keys).toEqual(["down", "down", "enter"]);
      expect(chosen).toEqual([2]);
      expect(r.answered).toEqual(["New MCP server found in this project"]);
    });
  }

  test("several servers are all rejected with Esc, never enabled with Enter", async () => {
    let open = true;
    const keys: string[] = [];
    const client = {
      // biome-ignore lint/suspicious/noExplicitAny: a test double for the generic client
      call: (async (method: string, params: any) => {
        if (method === "terminal.run") return term({ address: "t9" });
        if (method === "terminal.get")
          return open
            ? term({ status: null })
            : term({ status: { state: "idle" } });
        if (method === "terminal.read")
          return {
            text: open
              ? [
                  "2 new MCP servers found in this project",
                  "Select any you wish to enable.",
                  " ❯ ◉ mempalace",
                  "   ◉ other",
                  "   Enable selected",
                  "Space to select · Esc to reject all",
                ].join("\n")
              : "ready",
          };
        if (method === "terminal.keys") {
          for (const k of params.keys as string[]) {
            keys.push(k);
            if (k === "esc") open = false;
          }
          return {};
        }
        return {};
      }) as never,
    };
    const r = await launchAgent(
      client,
      findShipClass("claude-code"),
      {},
      fakeClock(),
    );
    expect(keys).toEqual(["esc"]);
    expect(r.answered).toEqual(["new MCP servers found in this project"]);
  });
});

describe("the antigravity class (plan task P9.SS1.SH2.T8)", () => {
  const agy = () => findShipClass("antigravity");
  const present = { which: () => "/bin/agy" };

  test("is an entry after claude-code and codex that runs agy", () => {
    expect(SHIP_CLASSES.map((c) => c.name)).toEqual([
      "claude-code",
      "codex",
      "antigravity",
      "opencode",
      "gemini",
      "perplexity",
      "pi",
      "hermes",
      "droid",
      "kimi",
      "devin",
      "openclaw",
      "agent-zero",
      "cursor",
    ]);
    expect(agy().program).toBe("agy");
    expect(agy().cheapModel).toBe("gemini-3.8-flash-medium");
  });

  test("the brief is the first message: it goes in the argument list after -i, with the model", async () => {
    const { client, calls } = scripted([term({ status: { state: "idle" } })]);
    const r = await launchAgent(
      client,
      agy(),
      { cwd: "/work", model: "gemini-3.8-flash-medium", message: "the brief" },
      // Not a Mac: there the same argv follows `fleetctl owner-session --` (T229, tested below).
      { ...noSleep, ...present, platform: "linux" },
    );
    const run = calls.find((c) => c.method === "terminal.run");
    expect(run?.params.argv).toEqual([
      "agy",
      "--dangerously-skip-permissions",
      "--model",
      "gemini-3.8-flash-medium",
      "-i",
      "the brief",
    ]);
    expect(calls.some((c) => c.method === "terminal.send")).toBe(false);
    expect(r.message).toEqual({ started: true });
  });

  test("a missing agy program is a blocked launch, and nothing is started", async () => {
    const { client, calls } = scripted([term()]);
    const e = await launchAgent(
      client,
      agy(),
      { message: "x" },
      { ...noSleep, which: () => null },
    ).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(AdapterError);
    expect((e as AdapterError).kind).toBe("blocked");
    expect((e as AdapterError).message).toMatch(/agy.*not found/);
    expect(calls.some((c) => c.method === "terminal.run")).toBe(false);
  });

  test("a failed login is a blocked launch and the terminal is closed", async () => {
    const { client, calls } = scripted(
      [term(), term()],
      ["Please sign in to continue: run agy auth login"],
    );
    const e = await launchAgent(
      client,
      agy(),
      {},
      { ...noSleep, ...present },
    ).catch((x: unknown) => x);
    expect((e as AdapterError).kind).toBe("blocked");
    expect((e as AdapterError).message).toMatch(/login/);
    expect(calls.map((c) => c.method)).toContain("terminal.kill");
  });

  test("a launch over 5 live antigravity terminals is refused in plain words", async () => {
    const live = Array.from({ length: 5 }, (_, i) =>
      term({
        address: `a${i}`,
        labels: { [CLASS_LABEL]: "antigravity" },
        status: { state: "working" },
      }),
    );
    const { client, calls } = scripted(live);
    const e = await launchAgent(
      client,
      agy(),
      {},
      { ...noSleep, ...present },
    ).catch((x: unknown) => x);
    expect((e as AdapterError).kind).toBe("limit");
    expect((e as AdapterError).message).toBe(
      "at most 5 Antigravity workers may run at once and 5 are running; close one or wait for one to finish",
    );
    expect(calls.some((c) => c.method === "terminal.run")).toBe(false);
  });

  test("finished antigravity terminals and other classes do not count toward the 5", async () => {
    const mixed = [
      term({ status: { state: "idle" } }),
      ...Array.from({ length: 4 }, (_, i) =>
        term({ address: `a${i}`, labels: { [CLASS_LABEL]: "antigravity" } }),
      ),
      term({
        address: "f",
        labels: { [CLASS_LABEL]: "antigravity" },
        state: "finished",
      }),
      term({ address: "c", labels: { [CLASS_LABEL]: "codex" } }),
    ];
    const { client } = scripted(mixed);
    const r = await launchAgent(client, agy(), {}, { ...noSleep, ...present });
    expect(r.class).toBe("antigravity");
  });
});

describe("antigravity readiness (plan task P8.SS1.SH1.T50)", () => {
  const agy = () => findShipClass("antigravity");
  const present = { which: () => "/bin/agy" };
  const TRUST = [
    "Do you trust the contents of this project?",
    "Antigravity CLI requires permission to read, edit, and execute files here.",
    "> Yes, I trust this folder",
    "  No, exit",
  ].join("\n");

  test("its folder-trust menu is answered with Yes, then the launch goes on", async () => {
    const blocked = term({
      labels: { [CLASS_LABEL]: "antigravity" },
      status: {
        state: "blocked",
        kind: "permission",
        msg: "Trust this folder?",
      },
    });
    const { client, calls } = scripted(
      [blocked, blocked, term({ status: { state: "working" } })],
      [TRUST],
    );
    const r = await launchAgent(
      client,
      agy(),
      { message: "the brief" },
      { ...noSleep, ...present },
    );
    expect(r.answered).toEqual(["Do you trust the contents of this project"]);
    const keys = calls
      .filter((c) => c.method === "terminal.keys")
      .map((c) => c.params.keys);
    expect(keys).toEqual([["enter"]]);
  });

  test("working on the brief given with -i is launched: it does not wait for the brief to finish", async () => {
    let t = 0;
    const { client } = scripted([term({ status: { state: "working" } })]);
    const r = await launchAgent(
      client,
      agy(),
      { message: "a long brief", readyTimeoutMs: 1000 },
      {
        sleep: async () => {},
        now: () => {
          t += 600;
          return t;
        },
        ...present,
      },
    );
    expect(r.message).toEqual({ started: true });
  });

  // Bug B24: what agy 1.5.22 drew in a FleetCommand terminal on the Mac, read through the core.
  const MAC_SIGN_IN = [
    " Welcome to the Antigravity CLI. You are currently not signed in.",
    "",
    " Select login method:",
    " > 1. Google OAuth",
    "   2. Use a Google Cloud project",
    "",
    "   ↑/↓ Navigate · enter Select",
  ].join("\n");
  const authBlocked = term({
    labels: { [CLASS_LABEL]: "antigravity" },
    status: {
      app: "antigravity",
      kind: "auth",
      msg: "Sign in required",
      state: "blocked",
    },
  });

  test("agy's sign-in menu on the Mac is a blocked launch at once, naming the step, with no key sent (bug B24)", async () => {
    let t = 0;
    const { client, calls } = scripted([authBlocked], [MAC_SIGN_IN]);
    const e = await launchAgent(
      client,
      agy(),
      { message: "the brief", readyTimeoutMs: 1000 },
      {
        sleep: async () => {},
        now: () => {
          t += 600;
          return t;
        },
        ...present,
      },
    ).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(AdapterError);
    expect((e as AdapterError).kind).toBe("blocked");
    expect((e as AdapterError).message).toMatch(/not signed in/);
    expect((e as AdapterError).message).toMatch(/Select login method/);
    // Task P10.SS1.SH1.T229: FleetCommand never signs in; the owner's own agy is the way.
    expect((e as AdapterError).message).toMatch(/run agy in a terminal/);
    expect((e as AdapterError).message).not.toMatch(/fleetctl signin/);
    expect(calls.some((c) => c.method === "terminal.keys")).toBe(false);
    expect(calls.map((c) => c.method)).toContain("terminal.kill");
  });

  test("an agy launch never forces agy's file store, so it reads the owner's sign-in (T229)", async () => {
    for (const platform of ["darwin", "win32", "linux"] as const) {
      const { client, calls } = scripted([
        term({ status: { state: "working" } }),
      ]);
      await launchAgent(
        client,
        agy(),
        { message: "the brief", env: { FLEET_TASK: "x" } },
        {
          sleep: async () => {},
          now: () => 0,
          platform,
          findProgram: () => ({ path: null, pathEnv: "", searched: [] }),
          ...present,
        },
      );
      const run = calls.find((c) => c.method === "terminal.run");
      const env = (run?.params as { env?: Record<string, string> }).env ?? {};
      expect(env[AGY_FILE_TOKEN_ENV]).toBeUndefined();
    }
  });

  test("on a Mac agy goes through fleetctl owner-session; elsewhere it starts as it is (T229)", async () => {
    const argvOn = async (platform: "darwin" | "win32" | "linux") => {
      const { client, calls } = scripted([
        term({ status: { state: "working" } }),
      ]);
      await launchAgent(
        client,
        agy(),
        { message: "the brief" },
        {
          sleep: async () => {},
          now: () => 0,
          platform,
          self: ["/opt/fleetctl"],
          findProgram: () => ({
            path: "/Users/owner/.local/bin/agy",
            pathEnv: "/usr/bin:/Users/owner/.local/bin",
            searched: [],
          }),
          ...present,
        },
      );
      return (
        (
          calls.find((c) => c.method === "terminal.run")?.params as {
            argv: string[];
          }
        ).argv ?? []
      );
    };
    const mac = await argvOn("darwin");
    expect(mac.slice(0, 4)).toEqual([
      "/opt/fleetctl",
      "owner-session",
      "--",
      "/Users/owner/.local/bin/agy",
    ]);
    expect(mac).toContain("the brief");
    for (const p of ["win32", "linux"] as const) {
      const a = await argvOn(p);
      expect(a[0]).toBe("agy");
      expect(a).not.toContain("owner-session");
    }
  });

  test("a core status of blocked/auth is a blocked launch whatever the screen says (bug B24)", async () => {
    let t = 0;
    const { client } = scripted([authBlocked], ["Something we never saw"]);
    const e = await launchAgent(
      client,
      agy(),
      { message: "the brief", readyTimeoutMs: 60_000 },
      {
        sleep: async () => {},
        now: () => {
          t += 1000;
          return t;
        },
        ...present,
      },
    ).catch((x: unknown) => x);
    expect((e as AdapterError).kind).toBe("blocked");
    expect((e as AdapterError).message).toMatch(/Sign in required/);
    expect(t).toBeGreaterThanOrEqual(AUTH_SETTLE_MS);
  });

  test("agy's silent sign-in (blocked/auth, Signing in...) that succeeds is a launch, not a block (bug B24)", async () => {
    let t = 0;
    const signing =
      " Welcome to the Antigravity CLI. You are currently not signed in.\n ⡿  Signing in...";
    const { client } = scripted(
      [
        authBlocked,
        authBlocked,
        authBlocked,
        term({ status: { state: "working" } }),
      ],
      [signing],
    );
    const r = await launchAgent(
      client,
      agy(),
      { message: "the brief" },
      {
        sleep: async () => {},
        now: () => {
          t += 1000;
          return t;
        },
        ...present,
      },
    );
    expect(r.message).toEqual({ started: true });
  });

  test("a prompt it cannot answer is named when the launch gives up (bug B24)", async () => {
    let t = 0;
    const asked = term({
      labels: { [CLASS_LABEL]: "antigravity" },
      status: { state: "blocked", kind: "question", msg: "Pick a theme" },
    });
    const { client } = scripted(
      [asked],
      ["\n Pick a colour theme:\n > 1. Dark\n   2. Light\n"],
    );
    const e = await launchAgent(
      client,
      agy(),
      { message: "the brief", readyTimeoutMs: 1000 },
      {
        sleep: async () => {},
        now: () => {
          t += 600;
          return t;
        },
        ...present,
      },
    ).catch((x: unknown) => x);
    expect((e as AdapterError).kind).toBe("not_ready");
    expect((e as AdapterError).message).toMatch(/Pick a theme/);
    expect((e as AdapterError).message).toMatch(/Pick a colour theme/);
  });

  test("a class that is sent its brief still waits for idle", async () => {
    let t = 0;
    const { client } = scripted([term({ status: { state: "working" } })]);
    const e = await launchAgent(
      client,
      findShipClass("claude-code"),
      { message: "the brief", readyTimeoutMs: 1000 },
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
});

describe("the opencode class (plan task P8.SS1.SH1.T50)", () => {
  const oc = () => findShipClass("opencode");
  const present = { which: () => "/bin/opencode" };

  test("runs the brief with opencode run: model flag, then the brief as the last argument", async () => {
    const { client, calls } = scripted([term()]);
    let t = 0;
    const r = await launchAgent(
      client,
      oc(),
      { cwd: "/work", model: "opencode/big-pickle", message: "the brief" },
      {
        sleep: async () => {},
        now: () => {
          t += 1000;
          return t;
        },
        ...present,
      },
    );
    const run = calls.find((c) => c.method === "terminal.run");
    expect(run?.params.argv).toEqual([
      "opencode",
      "run",
      "--standalone",
      "--auto",
      "--model",
      "opencode/big-pickle",
      "the brief",
    ]);
    expect(calls.some((c) => c.method === "terminal.send")).toBe(false);
    expect(r.message).toEqual({ started: true });
  });

  test("it reports no status, so running past the settle time is launched", async () => {
    const { client } = scripted([term()]);
    let t = 0;
    const r = await launchAgent(
      client,
      oc(),
      { message: "x", readyTimeoutMs: 60_000 },
      {
        sleep: async () => {},
        now: () => {
          t += 500;
          return t;
        },
        ...present,
      },
    );
    expect(r.class).toBe("opencode");
    expect(t).toBeGreaterThanOrEqual(RUN_SETTLE_MS);
  });

  test("a brief already done (ended with exit code 0) is launched; a failed run is not", async () => {
    const ok = scripted([term({ state: "finished", exit_code: 0 })]);
    const r = await launchAgent(
      ok.client,
      oc(),
      { message: "x" },
      { ...noSleep, ...present },
    );
    expect(r.class).toBe("opencode");
    const bad = scripted([term({ state: "finished", exit_code: 1 })]);
    const e = await launchAgent(
      bad.client,
      oc(),
      { message: "x" },
      { ...noSleep, ...present },
    ).catch((x: unknown) => x);
    expect((e as AdapterError).kind).toBe("exited");
  });

  test("a missing opencode program is a blocked launch, and at most 5 run at once", async () => {
    const none = scripted([term()]);
    const e = await launchAgent(
      none.client,
      oc(),
      { message: "x" },
      { ...noSleep, which: () => null },
    ).catch((x: unknown) => x);
    expect((e as AdapterError).kind).toBe("blocked");
    const live = Array.from({ length: 5 }, (_, i) =>
      term({ address: `o${i}`, labels: { [CLASS_LABEL]: "opencode" } }),
    );
    const full = scripted(live);
    const f = await launchAgent(
      full.client,
      oc(),
      { message: "x" },
      { ...noSleep, ...present },
    ).catch((x: unknown) => x);
    expect((f as AdapterError).message).toMatch(/at most 5 OpenCode workers/);
  });
});

describe("a first message that starts no turn (plan task P8.SS1.SH1.T50)", () => {
  test("Enter is pressed once more and the launch says so", async () => {
    const idle = term({ status: { state: "idle" } });
    const working = term({ status: { state: "working" } });
    const calls: { method: string; params: Record<string, unknown> }[] = [];
    let entered = false;
    const client = {
      // biome-ignore lint/suspicious/noExplicitAny: a test double for the generic client
      call: (async (method: string, params: any) => {
        calls.push({ method, params });
        if (method === "terminal.run") return term({ address: "t9" });
        if (method === "terminal.get") return entered ? working : idle;
        if (method === "terminal.send") return { started: false, turn: 0 };
        if (method === "terminal.keys") {
          entered = true;
          return {};
        }
        return {};
      }) as never,
    };
    const r = await launchAgent(
      client,
      findShipClass("codex"),
      { message: "a long brief" },
      noSleep,
    );
    expect(
      calls
        .filter((c) => c.method === "terminal.keys")
        .map((c) => c.params.keys),
    ).toEqual([["enter"]]);
    expect(r.message).toEqual({ started: true, resubmitted: true });
  });

  test("a message that started a turn gets no extra key", async () => {
    const { client, calls } = scripted([term({ status: { state: "idle" } })]);
    await launchAgent(
      client,
      findShipClass("codex"),
      { message: "brief" },
      noSleep,
    );
    expect(calls.some((c) => c.method === "terminal.keys")).toBe(false);
  });
});

describe("the gemini class (plan task P8.SS1.SH1.T50)", () => {
  const gem = () => findShipClass("gemini");
  const present = { which: () => "/bin/gemini" };

  test("the brief goes after -i, with yolo approvals and the berth trusted for the session", async () => {
    const { client, calls } = scripted([
      term({ status: { state: "working" } }),
    ]);
    const r = await launchAgent(
      client,
      gem(),
      { model: "gemini-2.5-flash", message: "the brief" },
      { ...noSleep, ...present },
    );
    const run = calls.find((c) => c.method === "terminal.run");
    expect(run?.params.argv).toEqual([
      "gemini",
      "--approval-mode",
      "yolo",
      "--skip-trust",
      "--model",
      "gemini-2.5-flash",
      "-i",
      "the brief",
    ]);
    expect(r.message).toEqual({ started: true });
  });

  test("the refused Google sign-in is a blocked launch, never retried on another class", async () => {
    const { client, calls } = scripted(
      [term(), term()],
      [
        "How would you like to authenticate for this project?\nFailed to sign in. Message: This client is no longer supported for Gemini Code Assist for individuals.",
      ],
    );
    const e = await launchAgent(
      client,
      gem(),
      { message: "x" },
      { ...noSleep, ...present },
    ).catch((x: unknown) => x);
    expect((e as AdapterError).kind).toBe("blocked");
    expect(calls.map((c) => c.method)).toContain("terminal.kill");
  });
});

describe("a Windows npm shim (plan task P8.SS1.SH1.T50)", () => {
  const SCRIPT_SHIM = [
    "@ECHO off",
    'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@google\\gemini-cli\\bundle\\gemini.js" %*',
  ].join("\r\n");
  const EXE_SHIM = [
    "@ECHO off",
    '"%dp0%\\node_modules\\opencode-ai\\bin\\opencode.exe"   %*',
  ].join("\r\n");

  test("a script shim becomes node and the script; an exe shim becomes the exe", () => {
    expect(
      unwrapNpmShim(
        "C:\\npm\\gemini.cmd",
        () => SCRIPT_SHIM,
        () => false,
      ),
    ).toEqual([
      "node",
      "C:\\npm\\node_modules\\@google\\gemini-cli\\bundle\\gemini.js",
    ]);
    expect(unwrapNpmShim("C:\\npm\\opencode.CMD", () => EXE_SHIM)).toEqual([
      "C:\\npm\\node_modules\\opencode-ai\\bin\\opencode.exe",
    ]);
    expect(unwrapNpmShim("C:\\bin\\agy.exe", () => EXE_SHIM)).toBeNull();
  });

  test("on Windows a brief in the argument list goes to the program the shim runs", async () => {
    const { client, calls } = scripted([
      term({ status: { state: "working" } }),
    ]);
    await launchAgent(
      client,
      findShipClass("gemini"),
      { message: "line one\nline two" },
      {
        ...noSleep,
        which: () => "C:\\npm\\gemini.cmd",
        platform: "win32",
        unwrapShim: () => ["node", "C:\\npm\\gemini.js"],
      },
    );
    const argv = calls.find((c) => c.method === "terminal.run")?.params
      .argv as string[];
    expect(argv.slice(0, 2)).toEqual(["node", "C:\\npm\\gemini.js"]);
    expect(argv.at(-1)).toBe("line one\nline two");
  });
});

describe("Perplexity in Chrome (plan task P8.SS1.SH1.T50)", () => {
  test("Claude Code with Claude in Chrome gets the route before the brief", async () => {
    const { client, calls } = scripted([term({ status: { state: "idle" } })]);
    await launchAgent(
      client,
      findShipClass("perplexity"),
      { message: "What is the latest Bun?" },
      { ...noSleep, which: () => "claude" },
    );
    const run = calls.find((c) => c.method === "terminal.run");
    expect(run?.params.argv).toEqual(["claude", "--chrome"]);
    const send = calls.find((c) => c.method === "terminal.send");
    const text = send?.params.text as string;
    expect(text).toContain("https://www.perplexity.ai/search?q=");
    expect(text).toContain("fleetctl report done");
    expect(text.endsWith("What is the latest Bun?")).toBe(true);
    expect(text.toLowerCase()).not.toContain("api key");
  });
});
