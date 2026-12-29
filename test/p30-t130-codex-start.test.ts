// Task P30.SS1.SH1.T130: Codex on Windows starts with its brief as its `[PROMPT]` argument (its
// `.cmd` shim unwrapped, and its startup update check switched off), and dispatch sees the turn
// begin — whether the brief was passed on the command line or pasted — or refuses plainly, undoing
// the terminal and Berth so an order sent to the inbox can never be typed behind an unsent brief.
//
// The fast tests run against scripted fake cores with no real Codex started. Set
// `FLEET_PROOF_T130=1` on Windows to also run the live Try-it proof (5 dispatches + an immediate
// order) in a private herdr-core with a scratch FLEET_HOME and scratch `npm_config_prefix`.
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
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import {
  AdapterError,
  buildArgv,
  CLASS_LABEL,
  CODEX_WINDOWS_REFUSAL,
  closeAgent,
  codexDispatchClass,
  codexOnWindows,
  findShipClass,
  launchAgent,
  type ShipClass,
  WIN_CODEX_PROMPT_MAX,
} from "../src/adapters.ts";
import { localTreeHost } from "../src/agent-tree.ts";
import { listBerths } from "../src/berth.ts";
import { commission } from "../src/commission.ts";
import {
  DISPATCH_EVENT,
  DISPATCH_FAILED_EVENT,
  DispatchError,
  dispatchTask,
} from "../src/dispatch.ts";
import { createHcClient } from "../src/herdr/client.ts";
import { createTerminalOps } from "../src/herdr/terminal.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { inboxPass, newInboxTracker, sendInbox } from "../src/inbox.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { findCodexRollout } from "../src/native-session.ts";
import {
  findItem,
  importPlan,
  type Plan,
  requirePlan,
} from "../src/plan-store.ts";
import { teardownTask } from "../src/teardown.ts";
import { allowCodexOnWindows } from "./codex-on-windows.ts";
import { findHc, type PrivateCore, startPrivateCore } from "./private-core.ts";

// What a start does once the switch is on again; the live proof below runs no Codex while it is off.
allowCodexOnWindows();

setDefaultTimeout(120_000);

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-p30-t130-")));
const savedHome = process.env.FLEET_HOME;
afterAll(() => {
  if (savedHome === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = savedHome;
  rmSync(base, { recursive: true, force: true });
});

const PLAN = JSON.parse(
  readFileSync(join(import.meta.dir, "fixtures", "plan-sample.json"), "utf8"),
) as Plan;
const TASK = "P1.SS1.SH2.T1";
const LEDGER = { home: base, mirrorDir: null };
const noSleep = { sleep: async () => {}, now: (() => 0) as () => number };
// A dispatch with platform win32 reads the temporary repository's path as Windows does: not a folder elsewhere.
const notWindows = process.platform !== "win32";

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

let repoCount = 0;
async function sampleRepo(fleetHome?: string): Promise<string> {
  const dir = join(base, `repo-${++repoCount}`);
  mkdirSync(dir);
  git(dir, "init", "-q");
  git(dir, "config", "user.email", "t@example.invalid");
  git(dir, "config", "user.name", "t");
  writeFileSync(join(dir, "a.txt"), "a\n");
  writeFileSync(join(dir, ".gitignore"), ".fleet/\n");
  git(dir, "add", "a.txt", ".gitignore");
  git(dir, "commit", "-q", "-m", "init");
  commission(dir, fleetHome === undefined ? {} : { fleetHome });
  await importPlan(dir, JSON.stringify(PLAN), { home: base });
  return dir;
}

function term(over: Partial<Terminal> = {}): Terminal {
  return {
    address: "t1",
    argv: [],
    cols: 200,
    created_ms: 0,
    cwd: "/work",
    labels: { [CLASS_LABEL]: "codex" },
    rows: 120,
    screen: "exact",
    state: "live",
    ...over,
  };
}

const CODEX_SHIM = [
  "@ECHO off",
  'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*',
].join("\r\n");

describe("Codex startup update check switched off", () => {
  test("every Codex argument list switches check_for_update_on_startup off and keeps Esc for the update menu", () => {
    const codex = findShipClass("codex");
    expect(codex.trustPrompts).toContainEqual({
      text: "Skip until next version",
      keys: ["esc"],
    });
    const plain = buildArgv(codex, { model: "gpt-6-luna" });
    expect(plain).toEqual([
      "codex",
      "--model",
      "gpt-6-luna",
      "-c",
      "check_for_update_on_startup=false",
    ]);
    // Extra arguments (like the Berth sandbox's `--sandbox danger-full-access`) keep their leading
    // positions, and a `[PROMPT]` message still comes very last.
    const withSandboxAndPrompt = buildArgv(
      { ...codex, messageFlag: "" },
      {
        extraArgs: ["--sandbox", "danger-full-access"],
        message: "the brief",
      },
    );
    expect(withSandboxAndPrompt.slice(0, 3)).toEqual([
      "codex",
      "--sandbox",
      "danger-full-access",
    ]);
    expect(withSandboxAndPrompt.slice(-3)).toEqual([
      "-c",
      "check_for_update_on_startup=false",
      "the brief",
    ]);
  });
});

describe("Codex on Windows gets its brief as [PROMPT] and waits for the turn to begin", () => {
  test("codexDispatchClass uses messageFlag '' and disable_paste_burst=true on win32 for normal briefs, and keeps paste elsewhere or past the Win32 limit", () => {
    const codex = findShipClass("codex");
    const win = codexDispatchClass(codex, "win32", "Commander's brief");
    expect(win.messageFlag).toBe("");
    expect(win.tailArgs).toEqual([
      "-c",
      "check_for_update_on_startup=false",
      "-c",
      "disable_paste_burst=true",
    ]);
    expect(
      codexDispatchClass(codex, "darwin", "Commander's brief").messageFlag,
    ).toBeUndefined();
    expect(
      codexDispatchClass(codex, "darwin", "Commander's brief").tailArgs,
    ).toEqual(["-c", "check_for_update_on_startup=false"]);
    expect(
      codexDispatchClass(codex, "linux", "Commander's brief").messageFlag,
    ).toBeUndefined();
    expect(
      codexDispatchClass(codex, "win32", undefined).messageFlag,
    ).toBeUndefined();
    expect(
      codexDispatchClass(codex, "win32", "-flag-looking").messageFlag,
    ).toBeUndefined();
    expect(
      codexDispatchClass(codex, "win32", "x".repeat(WIN_CODEX_PROMPT_MAX + 1))
        .messageFlag,
    ).toBeUndefined();
  });

  test.skipIf(notWindows)(
    "on Windows, dispatchTask unwraps codex.cmd, passes the brief in argv, makes no terminal.send, and waits past startup idle until working",
    async () => {
      const shimDir = join(base, "shim-bin");
      mkdirSync(shimDir, { recursive: true });
      const shimPath = join(shimDir, "codex.cmd");
      writeFileSync(shimPath, CODEX_SHIM);

      const repo = await sampleRepo();
      const calls: { method: string; params: Record<string, unknown> }[] = [];
      let live: Terminal | undefined;
      let gets = 0;
      const client = {
        // biome-ignore lint/suspicious/noExplicitAny: a test double for the generic client
        call: (async (method: string, params: any) => {
          calls.push({ method, params });
          if (method === "terminal.list")
            return {
              terminals:
                live === undefined ||
                Object.entries(params?.labels ?? {}).some(
                  ([k, v]) => live?.labels[k] !== v,
                )
                  ? []
                  : [live],
              hidden_finished: 0,
              machines: [],
            };
          if (method === "terminal.run") {
            // Simulates Codex briefly reporting startup `idle` at turn 0 before `working`.
            live = term({
              argv: params.argv,
              cwd: params.cwd,
              name: params.name,
              labels: params.labels,
              status: { app: "codex", state: "idle" },
              turn: 0,
            });
            return { address: live.address };
          }
          if (method === "terminal.get") {
            gets++;
            if (live !== undefined && gets >= 3)
              live = { ...live, status: { app: "codex", state: "working" } };
            return live as Terminal;
          }
          if (method === "terminal.read") return { text: "OpenAI Codex" };
          if (method === "terminal.send")
            throw new Error(
              "terminal.send must not be called for Windows Codex brief",
            );
          return {};
        }) as never,
      };

      const r = await dispatchTask(
        client,
        {
          task: TASK,
          repo,
          kind: "build",
          shipClass: findShipClass("codex"),
          model: "gpt-6-luna",
        },
        {
          platform: "win32",
          home: base,
          ledger: LEDGER,
          local: { which: (p) => (p === "codex" ? shimPath : null) },
          findSession: async () => "sess-win-1",
          ...noSleep,
        },
      );

      expect(r.class).toBe("codex");
      expect(calls.some((c) => c.method === "terminal.send")).toBe(false);
      const argv = calls.find((c) => c.method === "terminal.run")?.params
        .argv as string[];
      expect(argv[0]).toBe("node");
      expect(argv[1]).toContain("codex.js");
      expect(argv).toContain("check_for_update_on_startup=false");
      expect(argv.at(-1)).toContain(`Commander's brief: ${TASK}`);
      expect(live?.status?.state).toBe("working");
    },
  );

  test.skipIf(notWindows)(
    "on a busy PC, a Codex [PROMPT] turn that begins after 20 seconds of simulated time is not refused",
    async () => {
      const shimDir = join(base, "shim-20s");
      mkdirSync(shimDir, { recursive: true });
      const shimPath = join(shimDir, "codex.cmd");
      writeFileSync(shimPath, CODEX_SHIM);

      const repo = await sampleRepo();
      let clock = 0;
      let live: Terminal | undefined;
      const client = {
        // biome-ignore lint/suspicious/noExplicitAny: a test double for the generic client
        call: (async (method: string, params: any) => {
          if (method === "terminal.list")
            return {
              terminals:
                live === undefined ||
                Object.entries(params?.labels ?? {}).some(
                  ([k, v]) => live?.labels[k] !== v,
                )
                  ? []
                  : [live],
              hidden_finished: 0,
              machines: [],
            };
          if (method === "terminal.run") {
            live = term({
              argv: params.argv,
              cwd: params.cwd,
              name: params.name,
              labels: params.labels,
              status: { app: "codex", state: "idle" },
              turn: 0,
            });
            return { address: live.address };
          }
          if (method === "terminal.get") {
            if (live !== undefined && clock >= 20_000)
              live = { ...live, status: { app: "codex", state: "working" } };
            return live as Terminal;
          }
          if (method === "terminal.read") return { text: "OpenAI Codex" };
          return {};
        }) as never,
      };

      const r = await dispatchTask(
        client,
        {
          task: TASK,
          repo,
          kind: "build",
          shipClass: findShipClass("codex"),
          model: "gpt-6-luna",
        },
        {
          platform: "win32",
          home: base,
          ledger: LEDGER,
          local: { which: (p) => (p === "codex" ? shimPath : null) },
          findSession: async () => "sess-win-20s",
          sleep: async (ms) => {
            clock += ms;
          },
          now: () => clock,
        },
      );

      expect(r.class).toBe("codex");
      expect(clock).toBeGreaterThanOrEqual(20_000);
      expect(clock).toBeLessThan(30_000);
      expect(live?.status?.state).toBe("working");
    },
  );

  test.skipIf(notWindows)(
    "on Windows, if Codex with [PROMPT] stays at startup idle (turn 0) and never begins working, dispatch refuses and undoes the Berth",
    async () => {
      const shimDir = join(base, "shim-stuck");
      mkdirSync(shimDir, { recursive: true });
      const shimPath = join(shimDir, "codex.cmd");
      writeFileSync(shimPath, CODEX_SHIM);

      const repo = await sampleRepo();
      let live: Terminal | undefined;
      const client = {
        // biome-ignore lint/suspicious/noExplicitAny: a test double for the generic client
        call: (async (method: string, params: any) => {
          if (method === "terminal.list")
            return {
              terminals:
                live === undefined ||
                live.state === "finished" ||
                Object.entries(params?.labels ?? {}).some(
                  ([k, v]) => live?.labels[k] !== v,
                )
                  ? []
                  : [live],
              hidden_finished: 0,
              machines: [],
            };
          if (method === "terminal.run") {
            live = term({
              argv: params.argv,
              cwd: params.cwd,
              name: params.name,
              labels: params.labels,
              status: { app: "codex", state: "idle" },
              turn: 0,
            });
            return { address: live.address };
          }
          if (method === "terminal.get") return live as Terminal;
          if (method === "terminal.read")
            return { text: "OpenAI Codex\n› Ask Codex to do anything\n" };
          if (method === "terminal.kill") {
            if (live !== undefined) live = { ...live, state: "finished" };
            return live as Terminal;
          }
          if (method === "terminal.rm") {
            live = undefined;
            return { removed: params.terminal };
          }
          return {};
        }) as never,
      };

      const err = await dispatchTask(
        client,
        { task: TASK, repo, kind: "build", shipClass: findShipClass("codex") },
        {
          platform: "win32",
          home: base,
          ledger: LEDGER,
          local: { which: (p) => (p === "codex" ? shimPath : null) },
          ...noSleep,
        },
      ).catch((e: unknown) => e);

      expect(err).toBeInstanceOf(DispatchError);
      expect((err as DispatchError).kind).toBe("launch");
      expect((err as DispatchError).message).toMatch(/brief was not sent/i);
      expect(live).toBeUndefined();
      expect(listBerths(repo, { home: base })).toEqual([]);
      expect(findItem(requirePlan(repo, { home: base }), TASK).status).toBe(
        "backlog",
      );
      const kinds = readLedger(ledgerPath(repo, LEDGER)).records.map(
        (x) => x.kind,
      );
      expect(kinds).toContain(DISPATCH_FAILED_EVENT);
      expect(kinds).not.toContain(DISPATCH_EVENT);
    },
  );
});

describe("a pasted brief that does not start a turn (28 Dec 06:38 '[Pasted Content 19920 chars]')", () => {
  test("launchAgent refuses plainly when the second Enter still leaves the brief unsent", async () => {
    let killed = false;
    const client = {
      // biome-ignore lint/suspicious/noExplicitAny: a test double for the generic client
      call: (async (method: string, _params: any) => {
        if (method === "terminal.run") return { address: "t9" };
        if (method === "terminal.get")
          return term({
            address: "t9",
            state: killed ? "finished" : "live",
            status: { app: "codex", state: "idle" },
            turn: 1,
          });
        if (method === "terminal.send") return { started: false, turn: 1 };
        if (method === "terminal.keys") return {};
        if (method === "terminal.read")
          return { text: "› [Pasted Content 19920 chars]\n" };
        if (method === "terminal.kill") {
          killed = true;
          return term({ address: "t9", state: "finished" });
        }
        if (method === "terminal.rm") return { removed: "t9" };
        return {};
      }) as never,
    };

    const err = await launchAgent(
      client,
      findShipClass("codex"),
      { message: "x".repeat(19_920) },
      noSleep,
    ).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AdapterError);
    expect((err as AdapterError).kind).toBe("not_ready");
    expect((err as AdapterError).message).toContain(
      "[Pasted Content 19920 chars]",
    );
    expect((err as AdapterError).message).toMatch(/pasted.*not sent/i);
    expect(killed).toBe(true);
  });

  test("a class that is not codex with started false stays open and reports started: false (unless [Pasted Content ... chars] shows on screen)", async () => {
    let killed = false;
    let screenText = "❯ \n";
    const repo = await sampleRepo();
    let live: Terminal | undefined;
    const client = {
      // biome-ignore lint/suspicious/noExplicitAny: a test double for the generic client
      call: (async (method: string, params: any) => {
        if (method === "terminal.list")
          return {
            terminals:
              live === undefined ||
              Object.entries(params?.labels ?? {}).some(
                ([k, v]) => live?.labels[k] !== v,
              )
                ? []
                : [live],
            hidden_finished: 0,
            machines: [],
          };
        if (method === "terminal.run") {
          live = term({
            address: "t9",
            argv: params.argv,
            cwd: params.cwd ?? "/work",
            name: params.name,
            labels: params.labels ?? { [CLASS_LABEL]: "claude-code" },
            status: { app: "claude", state: "idle" },
            turn: 0,
          });
          return { address: "t9" };
        }
        if (method === "terminal.get") return live as Terminal;
        if (method === "terminal.send") return { started: false, turn: 0 };
        if (method === "terminal.keys") return {};
        if (method === "terminal.read") return { text: screenText };
        if (method === "terminal.kill") {
          killed = true;
          return term({ address: "t9", state: "finished" });
        }
        return {};
      }) as never,
    };

    const launched = await launchAgent(
      client,
      findShipClass("claude-code"),
      { message: "the brief" },
      noSleep,
    );
    expect(killed).toBe(false);
    expect(launched.message).toEqual({ started: false });

    // And through dispatchTask: a Claude Code agent slow to show its first turn is left open.
    live = undefined;
    const dispatched = await dispatchTask(
      client,
      {
        task: TASK,
        repo,
        kind: "build",
        shipClass: findShipClass("claude-code"),
      },
      { home: base, ledger: LEDGER, ...noSleep },
    );
    expect(killed).toBe(false);
    expect(dispatched.address).toBe("t9");
    expect((live as Terminal | undefined)?.state).toBe("live");

    // When the screen itself shows `[Pasted Content ... chars]`, any class closes and refuses.
    screenText = "❯ [Pasted Content 19920 chars]\n";
    const pastedErr = await launchAgent(
      client,
      findShipClass("claude-code"),
      { message: "the brief" },
      noSleep,
    ).catch((e: unknown) => e);
    expect(pastedErr).toBeInstanceOf(AdapterError);
    expect((pastedErr as AdapterError).message).toContain(
      "[Pasted Content 19920 chars]",
    );
    expect(killed).toBe(true);
  });

  test.skipIf(notWindows)(
    "dispatchTask undoes the terminal and Berth, so a queued supervisor order is never typed behind an unsent brief",
    async () => {
      const repo = await sampleRepo();
      let live: Terminal | undefined;
      const typed: string[] = [];
      const client = {
        // biome-ignore lint/suspicious/noExplicitAny: a test double for the generic client
        call: (async (method: string, params: any) => {
          if (method === "terminal.list")
            return {
              terminals:
                live === undefined ||
                live.state === "finished" ||
                Object.entries(params?.labels ?? {}).some(
                  ([k, v]) => live?.labels[k] !== v,
                )
                  ? []
                  : [live],
              hidden_finished: 0,
              machines: [],
            };
          if (method === "terminal.run") {
            live = term({
              argv: params.argv,
              cwd: params.cwd,
              name: params.name,
              labels: params.labels,
              status: { app: "codex", state: "idle" },
              turn: 1,
            });
            return { address: live.address };
          }
          if (method === "terminal.get") return live as Terminal;
          if (method === "terminal.send") {
            typed.push(String(params.text));
            return { started: false, turn: 1 };
          }
          if (method === "terminal.keys") return {};
          if (method === "terminal.read")
            return { text: "› [Pasted Content 19920 chars]\n" };
          if (method === "terminal.kill") {
            if (live !== undefined) live = { ...live, state: "finished" };
            return live as Terminal;
          }
          if (method === "terminal.rm") {
            live = undefined;
            return { removed: params.terminal };
          }
          return {};
        }) as never,
      };

      // Paste path (e.g. a brief above WIN_CODEX_PROMPT_MAX, or off Windows).
      const hugeBrief = `Brief header\n${"x".repeat(WIN_CODEX_PROMPT_MAX + 500)}`;
      const err = await dispatchTask(
        client,
        {
          task: TASK,
          repo,
          kind: "build",
          shipClass: findShipClass("codex"),
          brief: hugeBrief,
        },
        { platform: "win32", home: base, ledger: LEDGER, ...noSleep },
      ).catch((e: unknown) => e);

      expect(err).toBeInstanceOf(DispatchError);
      expect((err as DispatchError).kind).toBe("launch");
      expect((err as DispatchError).message).toContain(
        "[Pasted Content 19920 chars]",
      );
      expect(live).toBeUndefined();
      expect(listBerths(repo, { home: base })).toEqual([]);

      // An order sent right then finds no idle Commander with a pasted brief in its box.
      await sendInbox(repo, TASK, "First supervisor order", { home: base });
      const pass = await inboxPass(
        repo,
        TASK,
        live,
        async (_addr, text) => {
          typed.push(text);
        },
        newInboxTracker(),
        { home: base },
      );
      expect(pass.delivered).toEqual([]);
      expect(typed).toEqual([hugeBrief]);
    },
  );
});

describe("an order sent at once comes after the brief, never inside it", () => {
  test.skipIf(notWindows)(
    "on Windows Codex, dispatch returns with Turn 1 working and inboxPass holds the order until Turn 1 ends",
    async () => {
      const shimDir = join(base, "shim-order");
      mkdirSync(shimDir, { recursive: true });
      const shimPath = join(shimDir, "codex.cmd");
      writeFileSync(shimPath, CODEX_SHIM);

      const repo = await sampleRepo();
      let live: Terminal | undefined;
      let polls = 0;
      const sentToTerminal: string[] = [];
      const client = {
        // biome-ignore lint/suspicious/noExplicitAny: a test double for the generic client
        call: (async (method: string, params: any) => {
          if (method === "terminal.list")
            return {
              terminals:
                live === undefined ||
                Object.entries(params?.labels ?? {}).some(
                  ([k, v]) => live?.labels[k] !== v,
                )
                  ? []
                  : [live],
              hidden_finished: 0,
              machines: [],
            };
          if (method === "terminal.run") {
            live = term({
              argv: params.argv,
              cwd: params.cwd,
              name: params.name,
              labels: params.labels,
              status: { app: "codex", state: "idle" },
              turn: 0,
            });
            return { address: live.address };
          }
          if (method === "terminal.get") {
            polls++;
            if (live !== undefined && polls >= 2)
              live = { ...live, status: { app: "codex", state: "working" } };
            return live as Terminal;
          }
          if (method === "terminal.read")
            return { text: "OpenAI Codex\n› Ask Codex to do anything\n" };
          if (method === "terminal.send") {
            sentToTerminal.push(String(params.text));
            return { started: true, turn: 2 };
          }
          return {};
        }) as never,
      };

      const dispatched = await dispatchTask(
        client,
        { task: TASK, repo, kind: "build", shipClass: findShipClass("codex") },
        {
          platform: "win32",
          home: base,
          ledger: LEDGER,
          local: { which: (p) => (p === "codex" ? shimPath : null) },
          findSession: async () => "sess-order-1",
          ...noSleep,
        },
      );

      // Send an order at once right as dispatch returns.
      await sendInbox(repo, TASK, "Supervisor order right after dispatch", {
        home: base,
      });
      const tracker = newInboxTracker();

      // Turn 1 (the brief, passed on argv) is working: nothing has been sent via terminal.send yet,
      // and the first inbox pass waits for Turn 1 to finish.
      expect(live?.status?.state).toBe("working");
      expect(sentToTerminal).toEqual([]);
      const whileWorking = await inboxPass(
        repo,
        TASK,
        live,
        async (_addr, text) => {
          sentToTerminal.push(text);
        },
        tracker,
        { home: base },
      );
      expect(whileWorking.delivered).toEqual([]);
      expect(sentToTerminal).toEqual([]);

      // Turn 1 completes -> inboxPass delivers the order as Turn 2, after the brief.
      live = {
        ...(live as Terminal),
        status: { app: "codex", state: "done" },
        turn: 1,
      };
      const afterBrief = await inboxPass(
        repo,
        TASK,
        live,
        async (addr, text) => {
          expect(addr).toBe(dispatched.address);
          sentToTerminal.push(text);
        },
        tracker,
        { home: base },
      );
      expect(afterBrief.delivered).toEqual([1]);
      expect(sentToTerminal).toHaveLength(1);
      expect(sentToTerminal[0]).toContain(
        "Supervisor order right after dispatch",
      );
      expect(sentToTerminal[0]).not.toContain(`Commander's brief: ${TASK}`);
    },
  );
});

describe("the switch off, as it ships (task P30.SS1.SH1.T134)", () => {
  test.skipIf(notWindows)(
    "dispatch of Codex on Windows is refused with the sentence, runs nothing and leaves no Berth",
    async () => {
      const repo = await sampleRepo();
      const methods: string[] = [];
      const client = {
        call: (async (method: string) => {
          methods.push(method);
          return method === "terminal.list"
            ? { terminals: [], hidden_finished: 0, machines: [] }
            : {};
        }) as never,
      };
      codexOnWindows.allowed = false;
      const err = await dispatchTask(
        client,
        { task: TASK, repo, kind: "build", shipClass: findShipClass("codex") },
        { platform: "win32", home: base, ledger: LEDGER, ...noSleep },
      ).catch((e: unknown) => e);
      codexOnWindows.allowed = true;

      expect((err as DispatchError).message).toContain(CODEX_WINDOWS_REFUSAL);
      expect(methods).not.toContain("terminal.run");
      expect(listBerths(repo, { home: base })).toEqual([]);
    },
  );
});

// ---------------------------------------------------------------------------
// Opt-in live Windows proof (`FLEET_PROOF_T130=1`): runs the Task's exact Try-it steps against
// Codex 0.172.0 in a private herdr-core with a scratch FLEET_HOME and scratch npm_config_prefix.
const runLiveProof =
  process.platform === "win32" &&
  process.env.FLEET_PROOF_T130 === "1" &&
  findHc() !== undefined &&
  Bun.which("codex") !== null;

describe.skipIf(!runLiveProof)(
  "Try it live on Windows: 5 Codex dispatches and an immediate order (opt-in: FLEET_PROOF_T130=1)",
  () => {
    let core: PrivateCore;
    let session: HcSession | undefined;
    const scratch = join(base, "live-proof");
    const fleetHome = join(scratch, "fleet-home");
    const npmPrefix = join(scratch, "npm-prefix");

    function assertCodex0172(): void {
      const r = spawnSync("cmd.exe", ["/d", "/c", "codex", "--version"], {
        encoding: "utf8",
        windowsHide: true,
        timeout: 15_000,
      });
      expect(r.status).toBe(0);
      expect(r.stdout.trim()).toBe("codex-cli 0.172.0");
    }

    beforeAll(async () => {
      mkdirSync(fleetHome, { recursive: true });
      mkdirSync(npmPrefix, { recursive: true });
      assertCodex0172();
      core = startPrivateCore(findHc() as string, {
        npm_config_prefix: npmPrefix,
      });
      session = await core.connect(60_000);
      const client = createHcClient(session);
      const ops = createTerminalOps(client);
      const check = await ops.run(
        ["cmd.exe", "/d", "/c", "set", "npm_config_prefix"],
        { cwd: scratch, no_parent: true, no_notify: true },
      );
      await ops.wait(check.address, { timeout: 10 });
      const text = (await ops.read(check.address)).text;
      await ops.remove(check.address).catch(() => undefined);
      expect(text).toContain(`npm_config_prefix=${npmPrefix}`);
    });

    afterAll(() => {
      session?.close();
      core?.stop();
      assertCodex0172();
    });

    test("1. Dispatch a small Task to Codex on Windows five times (working each time); 2. Send an order at once (after the brief, never inside it)", async () => {
      const savedCheck = process.env.FLEETCTL_NO_SIGNIN_CHECK;
      process.env.FLEET_HOME = fleetHome;
      delete process.env.FLEETCTL_NO_SIGNIN_CHECK;
      try {
        const client = createHcClient(session as HcSession);
        const ops = createTerminalOps(client);
        const codex = findShipClass("codex") as ShipClass;
        const pad = Array.from(
          { length: 230 },
          (_, i) =>
            `Brief padding line ${i}: stay inside your isolated copy and follow standing rules.`,
        ).join("\n");

        for (let run = 1; run <= 5; run++) {
          const repo = join(scratch, `dock-${run}`);
          mkdirSync(repo, { recursive: true });
          git(repo, "init", "-q");
          git(repo, "config", "user.email", "t@example.invalid");
          git(repo, "config", "user.name", "t");
          writeFileSync(join(repo, ".gitignore"), ".fleet/\n");
          git(repo, "add", ".gitignore");
          git(repo, "commit", "-q", "-m", "init");
          commission(repo, { fleetHome });
          const marker = `BRIEF_DONE_${run}`;
          const plan: Plan = {
            title: "TryIt",
            project: `tryit-${run}`,
            labels: {
              epic: "Planet",
              feature: "Space Station",
              sprint: "Ship",
              task: "Task",
              item: "Target",
            },
            items: [
              {
                id: "E1",
                level: "epic",
                parent: null,
                title: "P",
                status: "backlog",
                desc: "",
              },
              {
                id: "E1.F1",
                level: "feature",
                parent: "E1",
                title: "S",
                status: "backlog",
                desc: "",
              },
              {
                id: "E1.F1.S1",
                level: "sprint",
                parent: "E1.F1",
                title: "H",
                status: "backlog",
                desc: "",
              },
              {
                id: "E1.F1.S1.T1",
                level: "task",
                parent: "E1.F1.S1",
                title: `Small task ${run}`,
                status: "backlog",
                ref: run,
                after: [],
                priority: "normal",
                desc: `Call no tool and run no shell command. Reply in plain text with only ${marker}.\n${pad}`,
              },
            ],
          };
          await importPlan(repo, JSON.stringify(plan), { home: scratch });

          const t0 = Date.now();
          let address: string | undefined;
          try {
            const dispatched = await dispatchTask(
              client,
              {
                task: "E1.F1.S1.T1",
                repo,
                kind: "scout",
                shipClass: codex,
                model: "gpt-6-luna",
                readyTimeoutMs: 45_000,
              },
              {
                home: scratch,
                fleetHome,
                ledger: { home: scratch, mirrorDir: null },
              },
            );
            address = dispatched.address;
            const rightAfter = await client.call("terminal.get", {
              terminal: address,
            });
            const firstScreen = (await ops.read(address)).text;
            expect(firstScreen).not.toMatch(/\[Pasted Content \d+ chars\]/i);
            // Either still working on Turn 1, or a very fast Turn 1 already finished (`done`, turn >= 1).
            expect(
              rightAfter.status?.state === "working" ||
                (rightAfter.status?.state === "done" &&
                  (rightAfter.turn ?? 0) >= 1),
            ).toBe(true);

            // On run 5, also exercise Step 2 live: send an order at once right as dispatch returns!
            const tracker = newInboxTracker();
            if (run === 5) {
              await sendInbox(
                repo,
                "E1.F1.S1.T1",
                "Call no tool and run no shell command; reply in plain text with only ORDER_AFTER_5.",
                { home: scratch },
              );
              await inboxPass(
                repo,
                "E1.F1.S1.T1",
                rightAfter,
                async (addr, text, guard) => {
                  await ops.send(addr, text, guard ? { if: "idle" } : {});
                },
                tracker,
                { home: scratch },
              );
            }

            // Wait (strictly bounded to 45 s) for Turn 1's marker.
            let sawBriefDone = false;
            const deadline1 = Date.now() + 45_000;
            while (Date.now() < deadline1) {
              const t = await client.call("terminal.get", {
                terminal: address,
              });
              const s = (await ops.read(address)).text;
              if (
                s.includes(marker) &&
                (t.status?.state === "done" || t.status?.state === "idle") &&
                (t.turn ?? 0) >= 1
              ) {
                sawBriefDone = true;
                break;
              }
              await Bun.sleep(1000);
            }
            expect(sawBriefDone).toBe(true);

            if (run === 5) {
              const afterTurn1 = await client.call("terminal.get", {
                terminal: address,
              });
              await inboxPass(
                repo,
                "E1.F1.S1.T1",
                afterTurn1,
                async (addr, text, guard) => {
                  await ops.send(addr, text, guard ? { if: "idle" } : {});
                },
                tracker,
                { home: scratch },
              );
              let sawOrderDone = false;
              const deadline2 = Date.now() + 45_000;
              while (Date.now() < deadline2) {
                const t = await client.call("terminal.get", {
                  terminal: address,
                });
                const s = (await ops.read(address)).text;
                if (
                  s.includes("ORDER_AFTER_5") &&
                  (t.status?.state === "done" || t.status?.state === "idle")
                ) {
                  sawOrderDone = true;
                  break;
                }
                await Bun.sleep(1000);
              }
              expect(sawOrderDone).toBe(true);

              // Read Codex's own rollout transcript for this Berth: user message 1 is the brief
              // alone (no ORDER_AFTER_5 inside it), and user message 2 is the order after Turn 1.
              const rolloutId = findCodexRollout({
                cwd: dispatched.berth.path,
                since: t0 - 5000,
                home: homedir(),
              });
              expect(rolloutId).not.toBeNull();
              const fullScreen = (await ops.read(address, 200)).text;
              const briefReplyAt = fullScreen.lastIndexOf(`• ${marker}`);
              const orderReplyAt = fullScreen.lastIndexOf("• ORDER_AFTER_5");
              expect(briefReplyAt).toBeGreaterThan(-1);
              expect(orderReplyAt).toBeGreaterThan(briefReplyAt);
            }
          } finally {
            if (address !== undefined) {
              const stopped = await closeAgent(client, address, {
                host: () => localTreeHost(),
              });
              expect(stopped.left).toEqual([]);
            }
            await teardownTask(
              client,
              { task: "E1.F1.S1.T1", repo },
              { home: scratch, ledger: { home: scratch, mirrorDir: null } },
            ).catch(() => undefined);
            assertCodex0172();
          }
        }
      } finally {
        if (savedCheck === undefined)
          delete process.env.FLEETCTL_NO_SIGNIN_CHECK;
        else process.env.FLEETCTL_NO_SIGNIN_CHECK = savedCheck;
      }
    }, 480_000);
  },
);
