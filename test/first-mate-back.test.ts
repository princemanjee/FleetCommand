// Task P30.SS1.SH1.T95: a First Mate whose program was lost (herdr-core puts a shell in its place) is started again in its
// last conversation by the watcher, and by `fleetctl hq`, and what happened is on record for the window.
// The core part runs in a private core with a stand-in harness; it skips where there is no `hc`.
// The same command in PowerShell and zsh: bun test --timeout 120000 test/first-mate-back.test.ts
import { afterAll, describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  AdapterError,
  agentMissingHere,
  findShipClass,
  type launchAgent,
} from "../src/adapters.ts";
import {
  type BackDeps,
  bringFirstMateBack,
  lastSession,
  MAX_STARTS,
  type MateRecord,
  readMateRecord,
  STARTS_WITHIN_MS,
} from "../src/first-mate-back.ts";
import { createHcClient, type HcClient } from "../src/herdr/client.ts";
import { createTerminalOps } from "../src/herdr/terminal.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { firstMateLabels, runHqCommand } from "../src/hq.ts";
import { childNames } from "../src/process-tree.ts";
import { runWatcher, watcherPaths } from "../src/watcher.ts";
import { findHc, startPrivateCore } from "./private-core.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-mateback-")));
afterAll(() => rmSync(base, { recursive: true, force: true, maxRetries: 5 }));

const CLAUDE = findShipClass("claude-code");
let n = 0;
/** A home folder, a watcher folder and the First Mate's own folder. */
function place() {
  const root = join(base, `p${++n}`);
  const cwd = join(root, "fleet", "first-mate");
  const watcher = join(root, "fleet", "watcher");
  mkdirSync(cwd, { recursive: true });
  return { home: root, cwd, watcher };
}
/** Writes a Claude Code session file of `cwd`, `ageMin` minutes old. */
function session(
  p: { home: string; cwd: string },
  id: string,
  ageMin: number,
  o: { by?: string; answered?: boolean } = {},
) {
  const dir = CLAUDE.transcripts?.({ home: p.home, cwd: p.cwd }).dir as string;
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${id}.jsonl`);
  const lines = [
    { type: "user", entrypoint: o.by ?? "cli", message: { role: "user" } },
    ...(o.answered === false ? [] : [{ type: "assistant", message: {} }]),
  ];
  writeFileSync(file, lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
  const at = new Date(Date.now() - ageMin * 60_000);
  utimesSync(file, at, at);
}

const SHELL = ["/bin/zsh", "-l"];
function terminal(cwd: string, over: Partial<Terminal> = {}): Terminal {
  return {
    address: "t1",
    argv: SHELL,
    cols: 200,
    created_ms: 0,
    cwd,
    foreground: { argv: SHELL, cwd, name: "zsh", pid: 7 },
    keep: true,
    labels: {
      ...firstMateLabels(),
      "fleet.class": "claude-code",
      "herdr.seen": "12",
    },
    name: "first-mate",
    pid: 7,
    rows: 50,
    screen: "exact",
    state: "live",
    status: null,
    ...over,
  };
}
const running = (cwd: string, address = "t2") =>
  terminal(cwd, {
    address,
    argv: ["claude"],
    foreground: { argv: ["claude"], cwd, name: "claude", pid: 9 },
    status: { state: "idle" },
  });

/** A core that holds `terminals`, and a launch that adds one or fails. */
function scripted(terminals: Terminal[]) {
  const launches: Parameters<typeof launchAgent>[2][] = [];
  const state = { terminals, launches, fail: undefined as string | undefined };
  const client = {
    call: async (method: string, params: Record<string, unknown>) => {
      const at = state.terminals.find((t) => t.address === params.terminal);
      if (method === "terminal.list") return { terminals: state.terminals };
      if (method === "terminal.get" || method === "terminal.keep") return at;
      // Any other call here is a part of closing the shell.
      state.terminals = state.terminals.filter((t) => t !== at);
      return {};
    },
  } as unknown as Pick<HcClient, "call">;
  const launch = (async (_c, cls, opts = {}) => {
    launches.push(opts);
    if (state.fail !== undefined)
      throw new AdapterError("not_ready", state.fail);
    const t = running(opts.cwd as string, `t${10 + launches.length}`);
    state.terminals = [...state.terminals, t];
    return { address: t.address, class: cls.name, terminal: t, answered: [] };
  }) as typeof launchAgent;
  return { state, client, launch };
}
const quiet: BackDeps = { children: () => [] };

describe("the last conversation", () => {
  test("is the newest one with an answer, never a `claude -p` run", async () => {
    const p = place();
    session(p, "old", 60);
    session(p, "last", 10);
    session(p, "printed", 5, { by: "sdk-cli" });
    session(p, "unanswered", 1, { answered: false });
    expect(await lastSession(CLAUDE, p.cwd, p.home)).toBe("last");
  });
  test("is none in a folder without one", async () => {
    const p = place();
    expect(await lastSession(CLAUDE, p.cwd, p.home)).toBeNull();
  });
});

describe("a First Mate whose program was lost", () => {
  test("is started again in its conversation, folder and place, and it is on record", async () => {
    const p = place();
    session(p, "last", 1);
    const c = scripted([terminal(p.cwd)]);
    const r = await bringFirstMateBack(c.client, p.watcher, {
      ...quiet,
      home: p.home,
      launch: c.launch,
    });
    expect(r).toMatchObject({ did: "started", how: "resume", session: "last" });
    expect(c.state.launches).toHaveLength(1);
    const l = c.state.launches[0];
    expect(l?.extraArgs).toEqual(["--resume", "last"]);
    expect(l?.cwd).toBe(p.cwd);
    expect(l?.name).toBe("first-mate");
    expect(l?.labels).toEqual(firstMateLabels());
    expect(l?.message).toContain("same conversation");
    // The shell is gone: one First Mate.
    expect(c.state.terminals.map((t) => t.address)).toEqual(["t11"]);
    expect(readMateRecord(p.watcher)).toMatchObject({
      state: "back",
      how: "resume",
      session: "last",
    });
    // And it stays at that.
    const again = await bringFirstMateBack(c.client, p.watcher, quiet);
    expect(again).toEqual({ did: "nothing" });
    expect(readMateRecord(p.watcher)?.state).toBe("back");
  });

  test("with no conversation to go on with it starts a new one, with its contract", async () => {
    const p = place();
    const c = scripted([terminal(p.cwd)]);
    const r = await bringFirstMateBack(c.client, p.watcher, {
      ...quiet,
      home: p.home,
      launch: c.launch,
    });
    expect(r).toMatchObject({ did: "started", how: "fresh", session: null });
    expect(c.state.launches[0]?.extraArgs).toEqual([]);
    expect(c.state.launches[0]?.message).toContain("Read AGENTS.md");
  });

  test("one that runs, one that was closed and another machine's are left alone", async () => {
    const p = place();
    for (const list of [
      [running(p.cwd)],
      [],
      [terminal(p.cwd, { address: "rog/t1" })],
      [terminal(p.cwd, { state: "finished" })],
      [terminal(p.cwd), running(p.cwd)],
    ]) {
      const c = scripted(list);
      const r = await bringFirstMateBack(c.client, p.watcher, {
        ...quiet,
        launch: c.launch,
      });
      expect(r).toEqual({ did: "nothing" });
      expect(c.state.launches).toHaveLength(0);
    }
    expect(readMateRecord(p.watcher)).toBeUndefined();
  });

  test("a shell in which one ended by itself keeps its old status: `fleetctl hq` starts it again there, the watcher does not", async () => {
    const p = place();
    session(p, "last", 1);
    const c = scripted([terminal(p.cwd, { status: { state: "done" } })]);
    const deps: BackDeps = { ...quiet, home: p.home, launch: c.launch };
    expect(await bringFirstMateBack(c.client, p.watcher, deps)).toEqual({
      did: "nothing",
    });
    const r = await bringFirstMateBack(c.client, p.watcher, {
      ...deps,
      asked: true,
    });
    expect(r).toMatchObject({ did: "started", how: "resume", session: "last" });
    // The shell is closed: one First Mate.
    expect(c.state.terminals.map((t) => t.address)).toEqual(["t11"]);
  });

  test("a shell with a program in it is never closed, asked or not; it is started when that program ends", async () => {
    const p = place();
    session(p, "last", 1);
    const c = scripted([terminal(p.cwd)]);
    let names: string[] | undefined = ["claude.exe"];
    const deps: BackDeps = {
      home: p.home,
      launch: c.launch,
      settleMs: 0,
      children: (pid) => (pid === 7 ? names : []),
    };
    for (const asked of [false, true]) {
      const r = await bringFirstMateBack(c.client, p.watcher, {
        ...deps,
        asked,
      });
      expect(r).toMatchObject({
        did: "held",
        why: "claude.exe runs in the shell in its terminal",
      });
      expect(c.state.terminals.map((t) => t.address)).toEqual(["t1"]);
      expect(readMateRecord(p.watcher)?.state).toBe("held");
    }
    // Where the system cannot tell, the shell stays too.
    names = undefined;
    const r = await bringFirstMateBack(c.client, p.watcher, deps);
    expect(r.did).toBe("held");
    names = [];
    expect(await bringFirstMateBack(c.client, p.watcher, deps)).toMatchObject({
      did: "started",
      how: "resume",
    });
  });

  test("a program started while the conversation is looked for is not closed", async () => {
    const p = place();
    session(p, "last", 1);
    const c = scripted([terminal(p.cwd)]);
    let looks = 0;
    const r = await bringFirstMateBack(c.client, p.watcher, {
      home: p.home,
      launch: c.launch,
      asked: true,
      settleMs: 0,
      children: () => (++looks === 1 ? [] : ["claude.exe"]),
    });
    expect(r.did).toBe("held");
    expect(c.state.launches).toHaveLength(0);
    expect(c.state.terminals.map((t) => t.address)).toEqual(["t1"]);
    expect(readMateRecord(p.watcher)?.starts).toEqual([]);
  });

  test("asked, a helper of the shell's prompt that ends at once holds nothing", async () => {
    const p = place();
    session(p, "last", 1);
    const c = scripted([terminal(p.cwd)]);
    let looks = 0;
    const r = await bringFirstMateBack(c.client, p.watcher, {
      home: p.home,
      launch: c.launch,
      asked: true,
      children: () => (++looks < 3 ? ["oh-my-posh.exe"] : []),
    });
    expect(r).toMatchObject({ did: "started", how: "resume" });
  });

  test("asked, it passes over the limit on starts", async () => {
    const p = place();
    session(p, "last", 1);
    const c = scripted([terminal(p.cwd)]);
    c.state.fail = "no";
    const deps = { ...quiet, home: p.home, launch: c.launch };
    for (let i = 0; i <= MAX_STARTS; i++)
      await bringFirstMateBack(c.client, p.watcher, deps);
    expect(c.state.launches).toHaveLength(MAX_STARTS);
    c.state.fail = undefined;
    expect(
      await bringFirstMateBack(c.client, p.watcher, { ...deps, asked: true }),
    ).toMatchObject({ did: "started", session: "last" });
  });

  test("a start that fails is tried again with the shell gone, a few times, then again later", async () => {
    const p = place();
    session(p, "last", 1);
    const c = scripted([terminal(p.cwd)]);
    c.state.fail = "claude-code was still starting";
    let now = Date.parse("2026-12-25T19:52:00Z");
    const deps: BackDeps = {
      ...quiet,
      home: p.home,
      launch: c.launch,
      now: () => now,
    };
    const look = () => bringFirstMateBack(c.client, p.watcher, deps);
    for (let i = 0; i < MAX_STARTS + 3; i++) {
      expect((await look()).did).toBe("failed");
      now += 5000;
    }
    expect(c.state.launches).toHaveLength(MAX_STARTS);
    const rec = readMateRecord(p.watcher) as MateRecord;
    expect(rec).toMatchObject({
      state: "failed",
      why: "claude-code was still starting",
      lost: "2026-12-25T19:52:00.000Z",
    });
    now += STARTS_WITHIN_MS;
    c.state.fail = undefined;
    expect(await look()).toMatchObject({ did: "started", session: "last" });
    expect(c.state.launches.at(-1)).toMatchObject({
      cwd: p.cwd,
      labels: firstMateLabels(),
    });
  });

  test("one that is lost over and over is not started for ever", async () => {
    const p = place();
    session(p, "last", 1);
    const c = scripted([]);
    const kinds: string[] = [];
    for (let i = 0; i < MAX_STARTS + 1; i++) {
      c.state.terminals = [terminal(p.cwd)];
      const r = await bringFirstMateBack(c.client, p.watcher, {
        ...quiet,
        home: p.home,
        launch: c.launch,
      });
      kinds.push(r.did);
    }
    expect(kinds).toEqual([...Array(MAX_STARTS).fill("started"), "failed"]);
    expect(readMateRecord(p.watcher)?.why).toContain("lost again each time");
  });

  test("one started by hand after a failure ends the notice", async () => {
    const p = place();
    const c = scripted([terminal(p.cwd)]);
    c.state.fail = "no";
    const deps = { ...quiet, home: p.home, launch: c.launch };
    await bringFirstMateBack(c.client, p.watcher, deps);
    expect(readMateRecord(p.watcher)?.state).toBe("failed");
    c.state.terminals = [running(p.cwd)];
    await bringFirstMateBack(c.client, p.watcher, deps);
    expect(readMateRecord(p.watcher)?.state).toBe("running");
  });
});

const hc = findHc();
describe.skipIf(hc === undefined)("in a private core", () => {
  test("the core ends and starts again: the watcher, and later `hq`, bring the First Mate back", async () => {
    const p = place();
    session(p, "last", 1);
    const fleetHome = join(p.home, "fleet");
    const fake = join(import.meta.dir, "fixtures", "fake-harness.mjs");
    const harness = { program: process.execPath, args: [fake] };
    const contract = join(p.home, "contract.md");
    writeFileSync(contract, "# contract\n");
    // `hq` builds a new First Mate from the machine agent template (task P28.SS2.SH1.T1): the
    // skills it names are in this made-up home, so the start has nothing to warn about.
    for (const skill of ["prm-rules", "decide-as-prm", "write-as-prm"]) {
      const d = join(p.home, ".claude", "skills", skill);
      mkdirSync(d, { recursive: true });
      writeFileSync(
        join(d, "SKILL.md"),
        `---\nname: ${skill}\ndescription: A stand-in skill.\n---\n\nStand-in.\n`,
      );
    }
    const savedHome = process.env.FLEET_HOME;
    process.env.FLEET_HOME = fleetHome;
    const core = startPrivateCore(hc as string);
    const stop = new AbortController();
    let watching: Promise<unknown> | undefined;
    const lines: string[] = [];
    const hq = async () => {
      const out: string[] = [];
      const code = await runHqCommand([], {
        out: (l) => out.push(l),
        err: (l) => out.push(`err: ${l}`),
        connectOptions: { env: core.env, timeoutMs: 60_000 },
        focus: () => undefined,
        window: null,
        watcher: async () => undefined,
        harness,
        home: p.home,
        contractFile: contract,
        charterFile: join(p.home, "none.toml"),
      });
      expect(out.join("\n")).not.toContain("err:");
      expect(code).toBe(0);
      return out[0] as string;
    };
    const mates = async () => {
      const s = await core.connect();
      try {
        const { terminals } = await createHcClient(s).call("terminal.list", {
          labels: { "fleet.role": "first-mate" },
        });
        return terminals.filter((t) => t.state !== "finished");
      } finally {
        s.close();
      }
    };
    const until = async (what: string, ok: () => Promise<boolean>) => {
      for (let i = 0; !(await ok()); i++) {
        if (i > 200) throw new Error(`${what}: never\n${lines.join("\n")}`);
        await sleep(200);
      }
    };
    /** Ends the core with the First Mate in it, and waits for the shell in its place. */
    const crash = async () => {
      core.restart();
      await until("a shell in its place", async () => {
        const [t] = await mates();
        return t !== undefined && agentMissingHere(t);
      });
    };
    try {
      expect(await hq()).toContain("started the First Mate as");
      await crash();
      // A program a person runs in that shell: attached to, named, and never ended.
      // The core names the shell before it runs: until it has a process, the core takes no input for it
      // ("is lost, waiting for its new shell", task P30.SS1.SH1.T115).
      let shell: Terminal | undefined;
      await until("the new shell's process", async () => {
        [shell] = await mates();
        return typeof shell?.pid === "number";
      });
      const s = await core.connect();
      try {
        await createTerminalOps(createHcClient(s)).send(
          shell?.address as string,
          `${process.platform === "win32" ? "& " : ""}"${process.execPath}" -e "setTimeout(() => {}, 9000)"`,
          { force: true },
        );
      } finally {
        s.close();
      }
      const pid = shell?.pid as number;
      await until("the program in the shell", async () =>
        Boolean(childNames(pid)?.some((x) => /^bun/.test(x))),
      );
      const leftAlone = async () => {
        const left = await hq();
        expect(left).toContain("started nothing");
        expect(left).toMatch(/bun(\.exe)? runs in the shell/);
      };
      await leftAlone();
      // The system shows the program before the core names it in the terminal; `hq` says the same either side of
      // that moment (task P32.SS1.SH2.T13). On Windows the core can go on naming the shell, so it is not waited for.
      if (process.platform !== "win32") {
        await until("the core names the program", async () => {
          const [t] = await mates();
          return /bun$/.test(t?.foreground?.argv?.[0] ?? "");
        });
        await leftAlone();
      }
      expect((await mates())[0]?.address).toBe(shell?.address as string);
      expect(childNames(pid)?.some((x) => /^bun/.test(x))).toBe(true);
      // The core names an ended program for a moment longer than the system does, and `hq` asks the core.
      await until("its end", async () => {
        const [t] = await mates();
        return (
          childNames(pid)?.length === 0 &&
          t !== undefined &&
          agentMissingHere(t)
        );
      });
      // Asked by hand: before this task it said "attached" to the empty shell.
      expect(await hq()).toContain("in its last conversation");
      const [byHand] = await mates();
      expect(byHand?.argv).toContain("--resume");

      await crash();
      watching = runWatcher({
        fleetHome,
        connect: { env: core.env },
        signal: stop.signal,
        log: (l) => lines.push(l),
        pollMs: 50,
        firstMateMs: 300,
        firstMateDeps: { home: p.home, harness },
        verifyMs: null,
        landMs: null,
        monitorMs: null,
        clonesMs: null,
        rosterMs: null,
        presenceMs: null,
        berthPushMs: null,
        providerMs: null,
        routeMs: null,
        memoryMs: null,
        kernelMs: null,
        macSecurityMs: null,
        brandMs: null,
        servicesMs: null,
        budgetCheckMs: null,
        quotaCheckMs: null,
        supervisorMs: null,
        directorMs: null,
        nudgePollMs: null,
        chatPollMs: null,
        unblockMs: null,
        homePullMs: null,
        answerMs: null,
        inboxMs: null,
        loopsMs: null,
        tokensMs: null,
        sweepMs: null,
        fleetMainMs: null,
        liveStoreMs: null,
        staleScanMs: 3_600_000,
      });
      const dir = watcherPaths(fleetHome).dir;
      await until("back", async () =>
        lines.some((l) => l.includes("first mate: started again")),
      );
      const all = await mates();
      expect(all).toHaveLength(1);
      expect(all[0]?.argv.slice(-2)).toEqual(["--resume", "last"]);
      expect(all[0]?.keep).toBe(true);
      expect(all[0]?.labels).toMatchObject(firstMateLabels());
      expect(readMateRecord(dir)?.state).toBe("back");
      expect(
        JSON.parse(readFileSync(join(dir, "first-mate.json"), "utf8")).session,
      ).toBe("last");
    } finally {
      stop.abort();
      await watching;
      core.stop();
      if (savedHome === undefined) delete process.env.FLEET_HOME;
      else process.env.FLEET_HOME = savedHome;
    }
  }, 120_000);
});
