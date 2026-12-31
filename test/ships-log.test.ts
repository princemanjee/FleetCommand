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
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { repoName } from "../src/fleet-home.ts";
import { type InboxCore, listInbox, sendInbox } from "../src/inbox.ts";
import { appendEvent } from "../src/ledger.ts";
import { inbox, say } from "../src/mailbox.ts";
import { importPlan } from "../src/plan-store.ts";
import {
  agentRank,
  nameOf,
  ownerSend,
  readAllShipsLogs,
  readShipsLog,
  runShipsLogCommand,
} from "../src/ships-log.ts";

setDefaultTimeout(60_000);

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-shipslog-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const gitEnv = { ...process.env, GIT_CONFIG_COUNT: "0" };
function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: gitEnv });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

let n = 0;
function sampleRepo(): string {
  const dir = join(base, `repo${n++}`);
  mkdirSync(dir);
  git(dir, "init", "-q");
  commission(dir, { fleetHome: join(base, "fleet-home") });
  return dir;
}
const o = { mirrorDir: null };

const report = (root: string, berth: string, state: string, line: string) =>
  appendEvent(
    root,
    { kind: "ship.report", actor: berth, data: { state, line } },
    o,
  );

function standInCore(terminals: { address: string; task: string }[]) {
  const sent: { address: unknown; text: unknown }[] = [];
  const core = async (): Promise<InboxCore> => ({
    client: {
      call: async (method: string, params: Record<string, unknown>) => {
        if (method === "terminal.list") {
          const labels = (params.labels ?? {}) as Record<string, string>;
          return {
            terminals: terminals
              .filter((t) => t.task === labels["fleet.task"])
              .map((t) => ({
                address: t.address,
                state: "running",
                status: { state: "idle" },
              })),
          };
        }
        // What a real idle agent shows: its empty prompt.
        if (method === "terminal.read")
          return { text: "──────────────────────\n❯ \n──────────────────────" };
        if (method === "terminal.send") {
          sent.push({ address: params.terminal, text: params.text });
          return { started: true };
        }
        throw new Error(`unexpected ${method}`);
      },
    } as unknown as InboxCore["client"],
    close: () => {},
  });
  return { sent, core };
}

describe("ranks", () => {
  test("names map to the ranks that exist today", () => {
    expect(agentRank("admiral")).toBe("fleet-admiral");
    expect(agentRank("ty")).toBe("fleet-admiral");
    expect(agentRank("supervisor")).toBe("first-mate");
    expect(agentRank("captain-P9.SS1.SH2")).toBe("captain");
    expect(agentRank("P9.SS1.SH2.T5")).toBe("commander");
    expect(agentRank("cmd-P9.SS1.SH2.T5")).toBe("commander");
    expect(agentRank("P9.SS1.SH2.T5.TG1")).toBe("fighter");
    expect(agentRank("alice")).toBe("agent");
    expect(nameOf("cmd-P9.SS1.SH2.T5")).toBe("P9.SS1.SH2.T5");
    expect(nameOf("ty")).toBe("admiral");
  });
});

describe("the log", () => {
  test("one screen of conversation: reports, messages and orders, by rank", async () => {
    const root = sampleRepo();
    await report(root, "cmd-P9.SS1.SH2.T5", "working", "building the log");
    await say(root, "cmd-P9.SS1.SH2.T5", "cmd-P9.SS1.SH2.T6", "which file?", o);
    await say(root, "P9.SS1.SH2.T6", "P9.SS1.SH2.T5", "src/clones.ts", o);
    await sendInbox(root, "P9.SS1.SH2.T6", "also doctor");

    const log = readShipsLog(root, o);
    const ids = log.nodes.map((x) => x.id);
    expect(ids).toContain("admiral");
    expect(ids).toContain("first-mate");
    expect(ids).toContain("P9.SS1.SH2.T5");
    expect(ids).toContain("P9.SS1.SH2.T6");

    const t5 = log.nodes.find((x) => x.id === "P9.SS1.SH2.T5");
    expect(t5?.rank).toBe("commander");
    expect(t5?.parent).toBe("first-mate");

    const texts = log.entries.map((e) => `${e.from}>${e.to}:${e.text}`);
    expect(texts).toContain("P9.SS1.SH2.T5>first-mate:building the log");
    expect(texts).toContain("P9.SS1.SH2.T5>P9.SS1.SH2.T6:which file?");
    expect(texts).toContain("P9.SS1.SH2.T6>P9.SS1.SH2.T5:src/clones.ts");
    expect(texts).toContain("first-mate>P9.SS1.SH2.T6:also doctor");
    // oldest first
    const ts = log.entries.map((e) => e.ts);
    expect([...ts].sort()).toEqual(ts);
  });

  test("empty levels are left out: no Captain node unless a Captain has spoken", async () => {
    const root = sampleRepo();
    await report(root, "cmd-P9.SS1.SH2.T5", "working", "go");
    expect(readShipsLog(root, o).nodes.some((x) => x.rank === "captain")).toBe(
      false,
    );
    await appendEvent(
      root,
      {
        kind: "ship.status",
        actor: "captain-P9.SS1.SH2",
        data: {
          ship: "P9.SS1.SH2",
          officer: "captain",
          state: "working",
          line: "ship ok",
        },
      },
      o,
    );
    const log = readShipsLog(root, o);
    const cap = log.nodes.find((x) => x.id === "captain-P9.SS1.SH2");
    expect(cap?.rank).toBe("captain");
    expect(cap?.parent).toBe("first-mate");
    // the ship's Commander now sits under its Captain
    expect(log.nodes.find((x) => x.id === "P9.SS1.SH2.T5")?.parent).toBe(
      "captain-P9.SS1.SH2",
    );
  });

  test("the Commander of a moved ticket reports to the Captain of the Ship it is in now", async () => {
    const root = sampleRepo();
    // P1.SS1.SH1.T1 keeps its id in the Ship P2.SS1.SH1 (task P33.SS1.SH2.T5).
    await importPlan(
      root,
      JSON.stringify({
        title: "t",
        project: "p",
        labels: {
          epic: "Planet",
          feature: "Space Station",
          sprint: "Ship",
          task: "Task",
          item: "Target",
        },
        items: [
          ["P1", "epic", null],
          ["P1.SS1", "feature", "P1"],
          ["P1.SS1.SH1", "sprint", "P1.SS1"],
          ["P2", "epic", null],
          ["P2.SS1", "feature", "P2"],
          ["P2.SS1.SH1", "sprint", "P2.SS1"],
          ["P1.SS1.SH1.T1", "task", "P2.SS1.SH1"],
          ["P1.SS1.SH1.T2", "task", "P1.SS1.SH1"],
        ].map(([id, level, parent], i) => ({
          ...{ id, level, parent, title: id, status: "todo", desc: "" },
          ...(level === "task" ? { ref: i, after: [] } : {}),
        })),
      }),
    );
    for (const ship of ["P1.SS1.SH1", "P2.SS1.SH1"])
      await appendEvent(
        root,
        {
          kind: "ship.status",
          actor: `captain-${ship}`,
          data: { ship, officer: "captain", state: "working", line: "ok" },
        },
        o,
      );
    // T3 is not in the plan: its id says where it was.
    for (const k of [1, 2, 3])
      await report(root, `cmd-P1.SS1.SH1.T${k}`, "working", `go ${k}`);
    const log = readShipsLog(root, o);
    expect(
      [1, 2, 3].map(
        (k) => log.nodes.find((x) => x.id === `P1.SS1.SH1.T${k}`)?.parent,
      ),
    ).toEqual([
      "captain-P2.SS1.SH1",
      "captain-P1.SS1.SH1",
      "captain-P1.SS1.SH1",
    ]);
    expect(log.entries.find((e) => e.text === "go 1")?.to).toBe(
      "captain-P2.SS1.SH1",
    );
  });

  test("an empty ledger shows only the owner", () => {
    const root = sampleRepo();
    const log = readShipsLog(root, o);
    expect(log.entries).toEqual([]);
    expect(log.nodes.map((x) => x.id)).toEqual(["admiral"]);
  });
});

describe("the owner replies", () => {
  test("a reply to a Commander is logged, queued in its inbox and typed into its terminal", async () => {
    const root = sampleRepo();
    await report(root, "cmd-P9.SS1.SH2.T5", "working", "go");
    const spacedock = repoName(root);
    const c = standInCore([{ address: "t-1", task: "P9.SS1.SH2.T5" }]);
    void spacedock;
    const r = await ownerSend(root, "P9.SS1.SH2.T5", "use the inbox files", {
      ...o,
      core: c.core,
    });
    expect(r.told).toContain("told the agent");
    expect(listInbox(root, "P9.SS1.SH2.T5").map((m) => m.line)).toEqual([
      "use the inbox files",
    ]);
    expect(inbox(root, "P9.SS1.SH2.T5", o).map((m) => m.text)).toEqual([
      "use the inbox files",
    ]);
    expect(c.sent).toHaveLength(1);
    // the owner's words appear once in the log, from the Fleet Admiral
    const mine = readShipsLog(root, o).entries.filter(
      (e) => e.text === "use the inbox files",
    );
    expect(mine).toHaveLength(1);
    expect(mine[0]?.from).toBe("admiral");
    expect(mine[0]?.to).toBe("P9.SS1.SH2.T5");
  });

  test("a reply to the First Mate is a logged message for the watcher to deliver", async () => {
    const root = sampleRepo();
    const r = await ownerSend(root, "first-mate", "status please", {
      ...o,
      core: standInCore([]).core,
    });
    expect(r.told).toContain("watcher");
    const e = readShipsLog(root, o).entries.at(-1);
    expect(e?.from).toBe("admiral");
    expect(e?.to).toBe("first-mate");
  });

  test("an empty or two-line reply is refused", async () => {
    const root = sampleRepo();
    await expect(ownerSend(root, "P9.SS1.SH2.T5", "  ", o)).rejects.toThrow();
    await expect(ownerSend(root, "P9.SS1.SH2.T5", "a\nb", o)).rejects.toThrow();
  });
});

describe("from a berth", () => {
  test("say and shipslog from a worktree reach the spacedock's ledger, not an empty copy", async () => {
    const root = sampleRepo();
    writeFileSync(join(root, "f.txt"), "x");
    git(root, "add", "f.txt");
    git(
      root,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "commit",
      "-qm",
      "c",
    );
    const berth = join(base, `berth${n++}`);
    git(root, "worktree", "add", "-q", "-b", "fleet/cmd/x", berth);
    const out: string[] = [];
    const err: string[] = [];
    const code = await main(
      [
        "say",
        "admiral",
        "hello from the berth",
        "--from",
        "cmd-P9.SS1.SH2.T5",
        "--root",
        berth,
      ],
      (l) => out.push(l),
      (l) => err.push(l),
    );
    expect(err).toEqual([]);
    expect(code).toBe(0);
    expect(inbox(root, "admiral", o).map((m) => m.text)).toEqual([
      "hello from the berth",
    ]);
    const j: string[] = [];
    await main(
      ["shipslog", "--json", "--root", berth],
      (l) => j.push(l),
      () => {},
    );
    const parsed = JSON.parse(j.join("\n"));
    expect(parsed.entries.map((e: { text: string }) => e.text)).toContain(
      "hello from the berth",
    );
  });
});

describe("fleet-wide log (--all)", () => {
  test("reads every registered spacedock in one call and rejects --all with --root", async () => {
    const fh = join(base, `fh-all-${n++}`);
    const mk = (label: string) => {
      const dir = join(base, `${label}-${n++}`);
      mkdirSync(dir);
      git(dir, "init", "-q");
      commission(dir, { fleetHome: fh });
      return dir;
    };
    const alpha = mk("alpha");
    const beta = mk("beta");
    await report(alpha, "cmd-P1.SS1.SH1.T1", "working", "from alpha");
    await report(beta, "cmd-P1.SS1.SH1.T1", "done", "from beta");

    const all = readAllShipsLogs({ ...o, fleetHome: fh });
    const byPath = new Map(all.spacedocks.map((s) => [s.path, s]));
    expect(byPath.get(alpha)?.entries.map((e) => e.text)).toContain(
      "from alpha",
    );
    expect(byPath.get(beta)?.entries.map((e) => e.text)).toContain("from beta");

    const jOut: string[] = [];
    const jErr: string[] = [];
    const code = await runShipsLogCommand(["--json", "--all"], {
      out: (l) => jOut.push(l),
      err: (l) => jErr.push(l),
      fleetHome: fh,
    });
    expect(code).toBe(0);
    expect(jErr).toEqual([]);
    const parsed = JSON.parse(jOut.join("\n"));
    expect(Array.isArray(parsed.spacedocks)).toBe(true);
    expect(
      parsed.spacedocks.some((s: { path: string }) => s.path === alpha),
    ).toBe(true);
    expect(
      parsed.spacedocks.some((s: { path: string }) => s.path === beta),
    ).toBe(true);

    const badErr: string[] = [];
    const badCode = await runShipsLogCommand(["--all", "--root", alpha], {
      out: () => {},
      err: (l) => badErr.push(l),
      fleetHome: fh,
    });
    expect(badCode).toBe(1);
    expect(badErr.join("\n")).toContain("cannot be used together");
  });
});

describe("supervisor log in the Ship's Log (P15.SS1.SH1.T2, decision D3)", () => {
  test("reads First Mate notes and plain-code supervisor records as First Mate lines in time order with --json and plain text", async () => {
    const root = sampleRepo();
    await report(root, "cmd-P15.SS1.SH1.T2", "working", "started task");
    const noteOut: string[] = [];
    const noteErr: string[] = [];
    expect(
      await main(
        [
          "supervisor",
          "note",
          "checked",
          "P15.SS1.SH1.T2",
          "--why",
          "tests running smoothly",
          "--root",
          root,
        ],
        (l) => noteOut.push(l),
        (l) => noteErr.push(l),
      ),
    ).toBe(0);
    expect(noteErr).toEqual([]);
    expect(
      await main(
        [
          "supervisor",
          "note",
          "nudged",
          "P15.SS1.SH1.T2",
          "--why",
          "stopped after lint error",
          "--sent",
          "run bun run format and continue",
          "--rule",
          "L-5",
          "--root",
          root,
        ],
        () => {},
        (l) => noteErr.push(l),
      ),
    ).toBe(0);
    expect(
      await main(
        [
          "supervisor",
          "note",
          "retried",
          "P15.SS1.SH1.T2",
          "--why",
          "terminal closed mid-build",
          "--root",
          root,
        ],
        () => {},
        (l) => noteErr.push(l),
      ),
    ).toBe(0);
    expect(
      await main(
        [
          "supervisor",
          "note",
          "left_for_owner",
          "P15.SS1.SH1.T2",
          "--why",
          "needs production API key",
          "--root",
          root,
        ],
        () => {},
        (l) => noteErr.push(l),
      ),
    ).toBe(0);
    expect(
      await main(
        [
          "supervisor",
          "note",
          "skipped",
          "P15.SS1.SH1.T3",
          "--why",
          "waiting on P15.SS1.SH1.T2",
          "--root",
          root,
        ],
        () => {},
        (l) => noteErr.push(l),
      ),
    ).toBe(0);

    // Plain-code watcher supervisor records.
    await appendEvent(
      root,
      {
        kind: "supervisor.restart",
        actor: "P15.SS1.SH1.T2",
        data: {
          attempt: 1,
          maxRestarts: 3,
          reason: "open-tasks",
          task: "P15.SS1.SH1.T2",
        },
      },
      o,
    );
    await appendEvent(
      root,
      {
        kind: "supervisor.nudge",
        actor: "P15.SS1.SH1.T2",
        data: {
          kind: "unblocked",
          task: "P15.SS1.SH1.T2",
          terminal: "term-1",
        },
      },
      o,
    );
    await appendEvent(
      root,
      {
        kind: "supervisor.nudge",
        actor: "P15.SS1.SH1.T2",
        data: {
          kind: "owner_nudge",
          task: "P15.SS1.SH1.T2",
          text: "keep tests fast",
          terminal: "term-1",
        },
      },
      o,
    );
    await appendEvent(
      root,
      {
        kind: "supervisor.gave_up",
        actor: "P15.SS1.SH1.T2",
        data: {
          restarts: 3,
          windowMs: 900_000,
          open: 1,
          task: "P15.SS1.SH1.T2",
          line: "P15.SS1.SH1.T2 stopped 3 times in 15 min; paused auto-restart",
        },
      },
      o,
    );
    await appendEvent(
      root,
      {
        kind: "supervisor.stuck",
        actor: "P15.SS1.SH1.T2",
        data: {
          stage: "asked",
          quietMinutes: 20,
          task: "P15.SS1.SH1.T2",
        },
      },
      o,
    );
    await appendEvent(
      root,
      {
        kind: "supervisor.limit_hold",
        actor: "P15.SS1.SH1.T2",
        data: {
          provider: "claude",
          leftPct: 5,
          line: "Claude has only 5% left in its main window. Auto-restart is on hold.",
        },
      },
      o,
    );
    await appendEvent(
      root,
      {
        kind: "supervisor.lease",
        actor: "P15.SS1.SH1.T2",
        data: {
          action: "released",
          task: "P15.SS1.SH1.T2",
          expiredAt: "2026-12-18T10:00:00Z",
        },
      },
      o,
    );
    // An empty sweep skip record is not a per-Commander supervisor log line.
    await appendEvent(
      root,
      {
        kind: "supervisor.sweep_skipped",
        actor: "watcher",
        data: { count: 4 },
      },
      o,
    );
    await say(root, "P15.SS1.SH1.T2", "admiral", "ready for check", o);

    const textOut: string[] = [];
    const textErr: string[] = [];
    expect(
      await main(
        ["shipslog", "--root", root],
        (l) => textOut.push(l),
        (l) => textErr.push(l),
      ),
    ).toBe(0);
    expect(textErr).toEqual([]);
    const joined = textOut.join("\n");
    expect(joined).toContain(
      "first-mate checked P15.SS1.SH1.T2: tests running smoothly",
    );
    expect(joined).toContain(
      'first-mate nudged P15.SS1.SH1.T2: stopped after lint error — sent: "run bun run format and continue" (rule L-5)',
    );
    expect(joined).toContain(
      "first-mate retried P15.SS1.SH1.T2: terminal closed mid-build",
    );
    expect(joined).toContain(
      "first-mate left for owner P15.SS1.SH1.T2: needs production API key",
    );
    expect(joined).toContain(
      "first-mate skipped P15.SS1.SH1.T3: waiting on P15.SS1.SH1.T2",
    );
    expect(joined).toContain(
      "first-mate restarted P15.SS1.SH1.T2: open tasks (attempt 1/3)",
    );
    expect(joined).toContain(
      "first-mate nudged P15.SS1.SH1.T2: P15.SS1.SH1.T2 is unblocked",
    );
    expect(joined).toContain(
      'first-mate nudged P15.SS1.SH1.T2: task update on P15.SS1.SH1.T2 — sent: "keep tests fast"',
    );
    expect(joined).toContain(
      "first-mate gave up on P15.SS1.SH1.T2: P15.SS1.SH1.T2 stopped 3 times in 15 min; paused auto-restart",
    );
    expect(joined).toContain(
      "first-mate flagged stuck P15.SS1.SH1.T2: asked if stuck (20 min quiet)",
    );
    expect(joined).toContain(
      "first-mate held on limit P15.SS1.SH1.T2: Claude has only 5% left in its main window. Auto-restart is on hold.",
    );
    expect(joined).toContain(
      "first-mate checked claim on P15.SS1.SH1.T2: released expired claim on P15.SS1.SH1.T2",
    );
    expect(joined).not.toContain("sweep_skipped");

    const jsonOut: string[] = [];
    expect(
      await main(
        ["shipslog", "--json", "--root", root],
        (l) => jsonOut.push(l),
        () => {},
      ),
    ).toBe(0);
    const parsed = JSON.parse(jsonOut.join("\n"));
    // 1 report + 5 First Mate notes + 7 plain-code supervisor records + 1 say = 14 entries.
    expect(parsed.entries).toHaveLength(14);
    const ts = parsed.entries.map((e: { ts: string }) => e.ts);
    expect([...ts].sort()).toEqual(ts);

    const supEntries = parsed.entries.filter(
      (e: { kind: string }) => e.kind === "supervisor",
    );
    expect(supEntries).toHaveLength(12);
    expect(
      supEntries.every((e: { from: string }) => e.from === "first-mate"),
    ).toBe(true);
    const nudged = supEntries.find(
      (e: { action: string }) => e.action === "nudged",
    );
    expect(nudged).toMatchObject({
      kind: "supervisor",
      from: "first-mate",
      to: "P15.SS1.SH1.T2",
      action: "nudged",
      task: "P15.SS1.SH1.T2",
      why: "stopped after lint error",
      sent: "run bun run format and continue",
      rule: "L-5",
      source: "first-mate",
    });
    const restarted = supEntries.find(
      (e: { action: string }) => e.action === "restart",
    );
    expect(restarted).toMatchObject({
      kind: "supervisor",
      from: "first-mate",
      to: "P15.SS1.SH1.T2",
      action: "restart",
      why: "open tasks (attempt 1/3)",
      source: "watcher",
    });
    // Both P15.SS1.SH1.T2 and skipped-only P15.SS1.SH1.T3 appear in the rank tree under first-mate.
    const nodeIds = parsed.nodes.map((x: { id: string }) => x.id);
    expect(nodeIds).toContain("first-mate");
    expect(nodeIds).toContain("P15.SS1.SH1.T2");
    expect(nodeIds).toContain("P15.SS1.SH1.T3");
  });
});
