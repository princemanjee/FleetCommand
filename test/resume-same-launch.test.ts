// Task P30.SS1.SH1.T30: a resumed agent is started with the permission mode and the limits of its
// dispatch (effort, tools, MCP servers, settings, skills), and never with more. The dispatch is the
// real `dispatchTask` on a fake core; the resume's program is a fake that records its arguments.
// The same command on macOS and Windows: bun test test/resume-same-launch.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildArgv,
  findShipClass,
  type LaunchOptions,
} from "../src/adapters.ts";
import { COMMANDER_ENV } from "../src/command-guard-hook.ts";
import { commission } from "../src/commission.ts";
import { DISPATCH_EVENT, dispatchTask } from "../src/dispatch.ts";
import { registerSpacedock } from "../src/fleet-home.ts";
import type { HarnessLimits } from "../src/harness-limits.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { sendInbox } from "../src/inbox.ts";
import { inboxHookInstalled, runInboxHook } from "../src/inbox-hook.ts";
import { appendEvent, ledgerPath, readLedger } from "../src/ledger.ts";
import {
  claudeModeArgs,
  claudeRecordedMode,
  claudeShownMode,
} from "../src/permission-mode.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import { acceptItem, addItem } from "../src/plan-store.ts";
import { limitsOfRecord, type ResumeDeps, resumeTask } from "../src/resume.ts";
import {
  createSupervisorRuntime,
  runSupervisorPass,
  type SupervisorRuntime,
} from "../src/supervisor.ts";
import { rebuildTaskMap } from "../src/teardown.ts";
import { wakeQueuePaths } from "../src/wake-queue.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-resume-same-")));
const savedHome = process.env.FLEET_HOME;
process.env.FLEET_HOME = join(base, "home");
afterAll(() => {
  if (savedHome === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = savedHome;
  rmSync(base, { recursive: true, force: true });
});

const TASK = "T1";
const LEDGER = { home: base, mirrorDir: null };
const RULE = "─".repeat(60);
/** Claude Code's screen, as read on the Mac on 24 Dec 2026, with `mode` in its last line. */
const screenIn = (mode: string) =>
  `⏺ noted: plan mode on\n${RULE}\n❯\n${RULE}\n  ${mode} · ← for agents            ○ low · /effort\n`;
const AUTO = screenIn("⏵⏵ auto mode on (shift+tab to cycle)");
const LIMITS: HarnessLimits = {
  effort: "low",
  tools: ["Read", "Bash(bun test:*)"],
  mcp: ["context7"],
  readOnly: false,
};

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

let n = 0;
async function makeRepo(): Promise<string> {
  const repo = join(base, `repo${n++}`);
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.invalid");
  git(repo, "config", "user.name", "t");
  writeFileSync(join(repo, "a.txt"), "a\n");
  writeFileSync(join(repo, ".gitignore"), ".fleet/\n");
  git(repo, "add", "a.txt", ".gitignore");
  git(repo, "commit", "-q", "-m", "init");
  commission(repo);
  const quiet = { out: () => {}, err: () => {} };
  await runPlanCommand("plan", ["init", "--root", repo], quiet);
  await addItem(repo, { level: "epic", id: "P1", title: "E" });
  await addItem(repo, { level: "feature", id: "F1", parent: "P1", title: "F" });
  await addItem(repo, { level: "sprint", id: "S1", parent: "F1", title: "S" });
  // Accepted work: a running project, which the plan gate lets go on (task P30.SS1.SH1.T40).
  await addItem(repo, { level: "task", id: "T90", parent: "S1", title: "B" });
  await acceptItem(repo, "T90", "it works");
  await addItem(repo, { level: "task", id: TASK, parent: "S1", title: "T" });
  return repo;
}

/** A fake core whose one agent shows `screen`; `lose()` ends its terminal. */
function fakeCore(screen: string) {
  let t: Terminal | undefined;
  const runs: string[][] = [];
  const sent: string[] = [];
  const client = {
    // biome-ignore lint/suspicious/noExplicitAny: a test double for the generic client
    call: (async (method: string, params: any) => {
      switch (method) {
        case "terminal.list":
          return {
            terminals:
              t !== undefined && (t.state === "live" || params?.all === true)
                ? [t]
                : [],
            hidden_finished: 0,
            machines: [],
          };
        case "terminal.run":
          runs.push(params.argv);
          t = {
            address: "t1",
            argv: params.argv,
            cols: 200,
            created_ms: 0,
            cwd: params.cwd,
            labels: params.labels,
            name: params.name,
            rows: 120,
            screen: "exact",
            state: "live",
            status: { state: "idle" },
          } as unknown as Terminal;
          return t;
        case "terminal.get":
          return t;
        case "terminal.read":
          return { text: screen };
        case "terminal.send":
          sent.push(params.text);
          return { started: true, turn: 0 };
        case "terminal.rm":
          t = undefined;
          return {};
        default:
          return {};
      }
    }) as never,
  };
  return {
    client,
    runs,
    sent,
    lose: () => {
      if (t !== undefined) t = { ...t, state: "finished" } as Terminal;
    },
  };
}

/** Writes the session's file with one turn, so the preflight calls it ready. */
function transcript(berth: string, session: string, first?: string): void {
  const dir = join(
    base,
    ".claude",
    "projects",
    berth.replace(/[^A-Za-z0-9]/g, "-"),
  );
  mkdirSync(dir, { recursive: true });
  const lines = [
    ...(first === undefined
      ? []
      : [{ type: "permission-mode", permissionMode: first }]),
    { type: "user" },
    { type: "assistant" },
  ];
  writeFileSync(
    join(dir, `${session}.jsonl`),
    lines.map((l) => `${JSON.stringify(l)}\n`).join(""),
  );
}

async function dispatched(o: {
  screen?: string;
  limits?: HarnessLimits;
  ready?: boolean;
  first?: string;
  ruleCard?: () => string[] | null;
  fullPack?: () => string[] | null;
}) {
  const repo = await makeRepo();
  const core = fakeCore(o.screen ?? AUTO);
  const d = await dispatchTask(
    core.client,
    {
      task: TASK,
      repo,
      kind: "build",
      shipClass: findShipClass("claude-code"),
      model: "haiku",
      ...(o.limits === undefined ? {} : { limits: o.limits }),
    },
    {
      home: base,
      ledger: LEDGER,
      sleep: async () => {},
      ...(o.ruleCard === undefined ? {} : { ruleCard: o.ruleCard }),
      // Never this machine's own pack.
      fullPack: o.fullPack ?? (() => null),
    },
  );
  core.lose();
  const argv = core.runs[0] as string[];
  const session = argv[argv.indexOf("--session-id") + 1] as string;
  if (o.ready !== false) transcript(d.berth.path, session, o.first);
  const record = readLedger(ledgerPath(repo)).records.find(
    (r) => r.kind === DISPATCH_EVENT,
  );
  const sent = core.sent[0] ?? "";
  return { repo, core, argv, sent, session, record, berth: d.berth.path };
}

/** Resumes with a fake program; returns the arguments it was given. */
async function resumed(
  repo: string,
  core: ReturnType<typeof fakeCore>,
  ruleCard?: () => string[] | null,
  o: { fullPack?: () => string[] | null; quiet?: boolean } = {},
) {
  let argv: string[] = [];
  let opts: LaunchOptions = {};
  const launch: ResumeDeps["launch"] = async (_c, cls, o) => {
    opts = o;
    argv = buildArgv(cls, o);
    return {
      address: "t2",
      class: cls.name,
      terminal: {} as Terminal,
      answered: [],
    };
  };
  const r = await resumeTask(
    core.client,
    {
      task: TASK,
      repo,
      ...(o.quiet === undefined ? {} : { quiet: o.quiet }),
    },
    {
      home: base,
      ledger: LEDGER,
      launch,
      ...(ruleCard === undefined ? {} : { ruleCard }),
      fullPack: o.fullPack ?? (() => null),
    },
  );
  return { r, argv, opts };
}

/** The arguments after the model, without the ask tool's server launchAgent adds last. */
const limitArgs = (argv: string[]): string[] => {
  const from = argv.indexOf("--effort");
  const ask = argv.findIndex((a) => a.includes('"fleet-ask"'));
  return argv.slice(from, ask < 0 ? undefined : ask - 1);
};

const modeOf = (argv: string[]): string | undefined => {
  const i = argv.indexOf("--permission-mode");
  return i < 0 ? undefined : argv[i + 1];
};

describe("a resumed agent", () => {
  test("comes back in the mode and with the limits of its dispatch", async () => {
    const d = await dispatched({ limits: LIMITS });
    expect(d.record?.data).toMatchObject({
      permission_mode: "auto",
      limits: {
        effort: "low",
        tools: ["Read", "Bash(bun test:*)"],
        mcp: ["context7"],
        read_only: false,
      },
    });
    const { r, argv, opts } = await resumed(d.repo, d.core);
    expect(r.how).toBe("resume");
    expect(r.warnings).toEqual([]);
    expect(argv.slice(0, 3)).toEqual(["claude", "--resume", d.session]);
    expect(modeOf(argv)).toBe("auto");
    expect(limitArgs(argv)).toContain("--strict-mcp-config");
    expect(limitArgs(argv)).toContain("--disable-slash-commands");
    expect(limitArgs(argv)).toEqual(limitArgs(d.argv));
    // The ask tool every dispatch gives, which the limits would else have turned off.
    expect(opts.mcpServers?.map((s) => s.name)).toEqual(["fleet-ask"]);
  });

  test("a fresh launch in its place gets the same mode and limits", async () => {
    const d = await dispatched({ limits: LIMITS, ready: false });
    const { r, argv } = await resumed(d.repo, d.core);
    expect(r.how).toBe("fresh");
    expect(modeOf(argv)).toBe("auto");
    expect(limitArgs(argv)).toEqual(limitArgs(d.argv));
  });

  test("a dispatch in manual mode comes back in manual mode", async () => {
    const d = await dispatched({ screen: screenIn("⏸ manual mode on") });
    expect(modeOf((await resumed(d.repo, d.core)).argv)).toBe("manual");
  });

  test("a dispatch without limits gets none", async () => {
    const d = await dispatched({});
    expect(d.record?.data?.limits).toBeUndefined();
    const { argv } = await resumed(d.repo, d.core);
    expect(argv).toEqual([
      "claude",
      "--resume",
      d.session,
      "--model",
      "haiku",
      "--permission-mode",
      "auto",
    ]);
  });

  test("a dispatch whose brief carried a rule card comes back with the global instructions off; one without does not (task P29.SS5.SH1.T1)", async () => {
    const card = await dispatched({
      ruleCard: () => ["Rule card (Commander)", "  - A made-up rule."],
    });
    expect(card.record?.data?.rule_card).toBe(true);
    expect(card.argv).toContain("--setting-sources");
    const again = (await resumed(card.repo, card.core)).argv;
    expect(again[again.indexOf("--setting-sources") + 1]).toBe("project,local");
    expect(again).toContain("--settings");

    const none = await dispatched({ ruleCard: () => null });
    expect(none.record?.data?.rule_card).toBeUndefined();
    expect(none.argv).not.toContain("--setting-sources");
    expect((await resumed(none.repo, none.core)).argv).not.toContain(
      "--setting-sources",
    );
  });

  test("a lost conversation: the fresh start sends the rule card again, and with no card now it starts with the global instructions on (task P29.SS5.SH1.T1)", async () => {
    const CARD = ["Rule card (Commander)", "  - A made-up rule."];
    // With no template.
    const sent = await dispatched({ ruleCard: () => CARD, ready: false });
    const again = await resumed(sent.repo, sent.core, () => CARD);
    expect(again.argv).not.toContain("--resume");
    expect(again.opts.message).toContain("You were restarted");
    expect(again.opts.message).toContain(`\n\n${CARD.join("\n")}`);
    expect(again.argv).toContain("--setting-sources");

    const lost = await dispatched({ ruleCard: () => CARD, ready: false });
    const plain = await resumed(lost.repo, lost.core, () => null);
    expect(plain.argv).not.toContain("--resume");
    expect(plain.opts.message).not.toContain("Rule card");
    expect(plain.argv).not.toContain("--setting-sources");
    expect(plain.argv).not.toContain("--settings");

    // With a template: his user scope and global files are left out only with a card.
    const excludes = (argv: string[]) =>
      JSON.parse(argv[argv.indexOf("--settings") + 1] as string)
        .claudeMdExcludes;
    const t1 = await dispatched({
      limits: LIMITS,
      ruleCard: () => CARD,
      ready: false,
    });
    const withCard = await resumed(t1.repo, t1.core, () => CARD);
    expect(withCard.opts.message).toContain(CARD.join("\n"));
    expect(excludes(withCard.argv)).toHaveLength(2);
    const t2 = await dispatched({
      limits: LIMITS,
      ruleCard: () => CARD,
      ready: false,
    });
    const without = await resumed(t2.repo, t2.core, () => null);
    expect(without.opts.message).not.toContain("Rule card");
    expect(excludes(without.argv)).toBeUndefined();
    expect(without.argv).not.toContain("--setting-sources");
  });

  test("a templated dispatch with no card gets the whole pack in its place and stays strict, at the first launch and at a resume (task P29.SS5.SH1.T2)", async () => {
    const PACK = ["Rule pack (in full)", "  - Every made-up rule."];
    const none = () => null;
    const fullPack = () => PACK;
    const strict = (argv: string[]) => {
      expect(argv[argv.indexOf("--setting-sources") + 1]).toBe("project,local");
      expect(argv[argv.indexOf("--settings") + 1]).toContain(
        "claudeMdExcludes",
      );
    };
    for (const ready of [true, false]) {
      const d = await dispatched({
        limits: LIMITS,
        ruleCard: none,
        fullPack,
        ready,
      });
      strict(d.argv);
      expect(d.sent).toContain(`\n\n${PACK.join("\n")}\n\nRules\n`);
      expect(d.record?.data?.rule_card).toBe(true);
      expect(JSON.stringify(d.record)).not.toContain("made-up rule");
      const again = await resumed(d.repo, d.core, none, { fullPack });
      expect(again.r.how).toBe(ready ? "resume" : "fresh");
      strict(again.argv);
      // The resumed conversation has the pack from its brief; a fresh one is sent it.
      expect(again.opts.message?.includes(PACK.join("\n"))).toBe(!ready);
    }

    // A conversation that never had the rules is sent them once, and the record says so.
    const old = await dispatched({ limits: LIMITS, ruleCard: none });
    const first = await resumed(old.repo, old.core, none, { fullPack });
    strict(first.argv);
    expect(first.opts.message).toContain(PACK.join("\n"));
    const ledger = readLedger(ledgerPath(old.repo)).records;
    expect(ledger.at(-1)?.data?.rule_card).toBe(true);
    expect(JSON.stringify(ledger)).not.toContain("made-up rule");
    const second = await resumed(old.repo, old.core, none, { fullPack });
    strict(second.argv);
    expect(second.opts.message).not.toContain(PACK.join("\n"));

    // A quiet resume types nothing, so rules it never had cannot be sent: the user scope stays.
    const quiet = await dispatched({ limits: LIMITS, ruleCard: none });
    const q = await resumed(quiet.repo, quiet.core, none, {
      fullPack,
      quiet: true,
    });
    expect(q.opts.message).toBeUndefined();
    expect(q.argv).not.toContain("--setting-sources");

    // With no template nothing changes: no pack is sent.
    const plain = await dispatched({ ruleCard: none, fullPack });
    expect(plain.sent).not.toContain("Rule pack");
    expect(plain.argv).not.toContain("--setting-sources");
  });

  test("a templated dispatch with no card and no pack that can be read keeps the owner's user scope, at the first launch and at a resume (task P29.SS5.SH1.T2)", async () => {
    for (const ready of [true, false]) {
      const d = await dispatched({
        limits: LIMITS,
        ruleCard: () => null,
        ready,
      });
      const again = await resumed(d.repo, d.core, () => null);
      expect(again.r.how).toBe(ready ? "resume" : "fresh");
      for (const argv of [d.argv, again.argv]) {
        expect(argv).not.toContain("--setting-sources");
        expect(argv[argv.indexOf("--settings") + 1]).not.toContain(
          "claudeMdExcludes",
        );
      }
    }
  });

  test("gets its rule card in the first message and its unread orders at its first step, resumed or started afresh (tasks P29.SS5.SH1.T1 and P30.SS1.SH1.T83)", async () => {
    const CARD = ["Rule card (Commander)", "  - A made-up rule."];
    for (const ready of [true, false]) {
      const d = await dispatched({ ruleCard: () => CARD, ready });
      await sendInbox(d.repo, TASK, "a made-up order");
      // An isolated copy from before the inbox hook: the resume writes it.
      rmSync(join(d.berth, ".claude", "settings.local.json"));
      const { r, argv, opts } = await resumed(d.repo, d.core, () => CARD);
      expect(r.how).toBe(ready ? "resume" : "fresh");
      // The hook is in the `local` settings, which a launch with a card must still read.
      expect(inboxHookInstalled(d.berth)).toBe(true);
      expect(argv[argv.indexOf("--setting-sources") + 1]).toBe("project,local");
      expect(opts.env?.[COMMANDER_ENV]).toBe(TASK);
      // A resumed conversation has the card from its brief; a fresh one is sent it again.
      expect(opts.message?.includes(CARD.join("\n"))).toBe(!ready);
      expect(opts.message).not.toContain("a made-up order");
      const step = () =>
        runInboxHook(
          JSON.stringify({
            hook_event_name: "PostToolUse",
            session_id: r.session,
          }),
          { repo: d.repo, task: TASK, harness: "claude-code" },
          { env: opts.env ?? {} },
        );
      expect(await step()).toContain("a made-up order");
      expect(await step()).toBe("");
    }
  });

  test("a REA task's server and copied skills are given again", async () => {
    const d = await dispatched({ limits: LIMITS });
    await appendEvent(
      d.repo,
      {
        kind: DISPATCH_EVENT,
        data: { ...d.record?.data, rea: true, skills: ["tdd"] },
      },
      LEDGER,
    );
    await appendSession(d);
    const { argv } = await resumed(d.repo, d.core);
    expect(argv.some((a) => a.includes('"rea"'))).toBe(true);
    expect(argv).not.toContain("--disable-slash-commands");
  });

  test("bypass permissions is never asked for, whatever the record says", async () => {
    const d = await dispatched({
      screen: screenIn("⏵⏵ bypass permissions on"),
    });
    const { r, argv } = await resumed(d.repo, d.core);
    expect(modeOf(argv)).toBeUndefined();
    expect(r.warnings.join()).toContain("bypassPermissions");
  });
});

/** The session record a second dispatch record needs after it. */
async function appendSession(d: {
  repo: string;
  session: string;
  berth: string;
}): Promise<void> {
  const seen = readLedger(ledgerPath(d.repo)).records.find(
    (r) => r.kind === "ship.session",
  );
  await appendEvent(
    d.repo,
    { kind: "ship.session", data: { ...seen?.data } },
    LEDGER,
  );
}

describe("a dispatch from before the mode and limits were recorded", () => {
  /** The same Task dispatched again with a record that has neither. */
  async function older(first: string, template: string) {
    const d = await dispatched({ first });
    const { permission_mode: _m, ...data } = d.record?.data ?? {};
    await appendEvent(
      d.repo,
      { kind: DISPATCH_EVENT, data: { ...data, template } },
      LEDGER,
    );
    await appendSession(d);
    return d;
  }

  test("goes by its template and its session file", async () => {
    const d = await older("auto", "builder");
    const { argv } = await resumed(d.repo, d.core);
    expect(modeOf(argv)).toBe("auto");
    expect(argv).toContain("--strict-mcp-config");
    expect(argv.some((a) => a.startsWith("--tools=Read,"))).toBe(true);
  });

  test("a session file that says default is no answer, and that is said", async () => {
    const d = await older("default", "builder");
    const { r, argv } = await resumed(d.repo, d.core);
    expect(modeOf(argv)).toBeUndefined();
    expect(r.warnings.join()).toContain("is not known");
  });

  test("a template that is gone is refused, not resumed without limits", async () => {
    const d = await older("auto", "no-such-template");
    await expect(resumed(d.repo, d.core)).rejects.toThrow("no-such-template");
  });
});

// Task P30.SS1.SH1.T31: when the watcher cannot resume an agent it starts it fresh with the limits
// and the mode of its dispatch, or does not start it and `fleetctl recover` says why.
describe("the watcher's fresh restart", () => {
  const mapRow = async (d: {
    repo: string;
    core: ReturnType<typeof fakeCore>;
  }) =>
    (
      await rebuildTaskMap(d.core.client, d.repo, {
        home: base,
        ledger: LEDGER,
      })
    ).find((r) => r.task === TASK);

  /** One supervisor pass over the Task's repo; its program is a fake that records its arguments. */
  async function pass(
    d: Awaited<ReturnType<typeof dispatched>>,
    o: { runtime?: SupervisorRuntime; now?: number; failResume?: boolean } = {},
  ) {
    const fleetHome = `${d.repo}-fleet`;
    registerSpacedock({
      fleetHome,
      spacedock: { name: String(d.record?.data?.spacedock), path: d.repo },
    });
    const runs: string[][] = [];
    const launch: ResumeDeps["launch"] = async (_c, cls, l) => {
      const argv = buildArgv(cls, l);
      runs.push(argv);
      if (o.failResume === true && argv.includes("--resume"))
        throw new Error("No conversation found");
      return {
        address: "t2",
        class: cls.name,
        terminal: {} as Terminal,
        answered: [],
      };
    };
    const actions = await runSupervisorPass(
      d.core.client,
      o.runtime ?? createSupervisorRuntime(0),
      {
        fleetHome,
        wakes: wakeQueuePaths(fleetHome),
        now: o.now ?? 100_000,
        getProviderLeftPct: () => 80,
        preflight: { home: base },
        resumeLaunch: (c, input) =>
          resumeTask(c, input, { home: base, ledger: LEDGER, launch }),
        restartLaunch: async () => {
          runs.push(["started without limits"]);
        },
      },
    );
    const records = readLedger(ledgerPath(d.repo)).records;
    return { runs, actions, records, row: await mapRow(d) };
  }

  /** The dispatch's record again, changed: `undefined` takes a field out. */
  async function recordedAs(
    d: Awaited<ReturnType<typeof dispatched>>,
    over: Record<string, unknown>,
  ) {
    await appendEvent(
      d.repo,
      { kind: DISPATCH_EVENT, data: { ...d.record?.data, ...over } },
      LEDGER,
    );
    await appendSession(d);
  }

  test("has the limits, the mode and the model of the dispatch when the session file is gone", async () => {
    const d = await dispatched({ limits: LIMITS, ready: false });
    const { runs, records } = await pass(d);
    expect(runs).toHaveLength(1);
    const argv = runs[0] as string[];
    expect(argv).not.toContain("--resume");
    expect(modeOf(argv)).toBe("auto");
    expect(argv[argv.indexOf("--model") + 1]).toBe("haiku");
    expect(limitArgs(argv)).toEqual(limitArgs(d.argv));
    expect(
      records.find((r) => r.kind === "supervisor.retried")?.data,
    ).toMatchObject({ task: TASK, how: "fresh" });
  });

  test("has them too when the resume was tried and failed", async () => {
    const d = await dispatched({ limits: LIMITS });
    const { runs } = await pass(d, { failResume: true });
    expect(runs.map((a) => a.includes("--resume"))).toEqual([true, false]);
    expect(modeOf(runs[1] as string[])).toBe("auto");
    expect(limitArgs(runs[1] as string[])).toEqual(limitArgs(d.argv));
  });

  for (const ready of [false, true])
    test(`does not happen when the template cannot be read (session ${ready ? "ready" : "gone"}), and recover says why`, async () => {
      const d = await dispatched({ limits: LIMITS, ready });
      await recordedAs(d, { limits: undefined, template: "no-such-template" });
      const { runs, actions, records, row } = await pass(d);
      expect(runs).toEqual([]);
      expect(actions.map((a) => a.kind)).toContain("not_started");
      expect(actions.map((a) => a.kind)).not.toContain("restart");
      expect(records.some((r) => r.kind === "supervisor.restart")).toBe(false);
      expect(row?.not_started).toContain("no-such-template cannot be read");
      expect(row?.next).toContain("no-such-template cannot be read");
    });

  test("does not happen when the mode is not known, though the owner's own resume does", async () => {
    const d = await dispatched({ limits: LIMITS, ready: false });
    await recordedAs(d, { permission_mode: undefined });
    const { runs, row } = await pass(d);
    expect(runs).toEqual([]);
    expect(row?.not_started).toContain("permission mode");
    expect((await resumed(d.repo, d.core)).r.how).toBe("fresh");
    // Started since: the old reason is over.
    expect((await mapRow(d))?.not_started).toBeNull();
  });

  test("is given up after three refusals, with the reason", async () => {
    const d = await dispatched({ limits: LIMITS, ready: false });
    await recordedAs(d, { limits: undefined, template: "no-such-template" });
    const runtime = createSupervisorRuntime(0);
    let last = await pass(d, { runtime });
    for (let i = 1; i <= 3; i++)
      last = await pass(d, { runtime, now: 100_000 + i * 30_000 });
    expect(last.runs).toEqual([]);
    const gaveUp = last.records.find((r) => r.kind === "supervisor.gave_up");
    expect(String(gaveUp?.data?.line)).toContain(
      "no-such-template cannot be read",
    );
  });

  test("limits in a record that cannot be read are never taken for no limits", () => {
    const o = { repoRoot: base, home: base };
    for (const limits of ["all", null, [], { tools: "Read" }, { mcp: [1] }])
      expect(limitsOfRecord({ limits }, o).unreadable).toBeDefined();
    expect(limitsOfRecord({}, o)).toEqual({});
  });
});

describe("Claude Code's permission mode", () => {
  test("is read under the input box only", () => {
    expect(claudeShownMode(AUTO)).toBe("auto");
    expect(claudeShownMode(screenIn("⏸ plan mode on"))).toBe("plan");
    expect(claudeShownMode(screenIn("⏵⏵ accept edits on"))).toBe("acceptEdits");
    expect(claudeShownMode("⏵⏵ auto mode on")).toBeNull();
    expect(claudeShownMode(screenIn("? for shortcuts"))).toBeNull();
  });

  test("an unknown mode gives no argument, and a missing file no mode", () => {
    expect(claudeModeArgs("somethingNew")).toEqual([]);
    expect(claudeRecordedMode(join(base, "none.jsonl"))).toBeNull();
  });
});
