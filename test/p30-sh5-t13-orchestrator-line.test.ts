// Task P30.SS2.SH5.T13: a report to the Orchestrator reaches its terminal (found by its role), and a line that stays
// waiting says why in the watcher's log. Made-up fleet, scripted core.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import {
  makeStandinFleet,
  ownerCharter,
  STANDIN_SPACEDOCK,
} from "../scripts/director-standin.ts";
import { CLASS_LABEL } from "../src/adapters.ts";
import { createDirectorRuntime, runDirectorPass } from "../src/director.ts";
import {
  DISPATCH_EVENT,
  LABEL_ROLE,
  LABEL_SPACEDOCK,
  LABEL_TASK,
} from "../src/dispatch.ts";
import {
  spacedockMirrorDir,
  writeSpacedockRegistry,
} from "../src/fleet-home.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { addHold } from "../src/hold.ts";
import { appendEvent } from "../src/ledger.ts";
import { say } from "../src/mailbox.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  answeringDecision,
  authorizeItems,
  type Plan,
  setItem,
  updatePlan,
} from "../src/plan-store.ts";
import { REPORT_KIND } from "../src/report.ts";
import {
  createStandstillRuntime,
  standstillPass,
} from "../src/standstill-alarm.ts";
import {
  ASK_FRESH_MS,
  createSupervisorRuntime,
  scanChatNudges,
} from "../src/supervisor.ts";
import { listPending, wakeQueuePaths } from "../src/wake-queue.ts";

const p = { platform: process.platform as Platform };
const base = realpathSync(mkdtempSync(joinPath(p, tmpdir(), "fc-t13-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

function terminal(address: string, state: string, over: object = {}): Terminal {
  return {
    address,
    name: "orchestrator",
    labels: { "fleet.role": "orchestrator", "herdr.space": "fleet-hq" },
    state: "live",
    status: { state },
    ...over,
  } as unknown as Terminal;
}

let seq = 0;
async function fleet(terminals: Terminal[], fails = false) {
  const home = joinPath(p, base, `home-${seq}`);
  const repo = joinPath(p, base, `dock-${seq++}`);
  mkdirSync(joinPath(p, repo, ".fleet"), { recursive: true });
  writeSpacedockRegistry(home, [{ name: "made-up", path: repo }] as never);
  const sent: string[] = [];
  const logged: string[] = [];
  const client = {
    call: (async (method: string, params: { terminal: string }) => {
      if (method === "terminal.list") return { terminals, machines: [] };
      // What a real idle agent shows: its empty prompt.
      if (method === "terminal.read")
        return { text: "──────────────────────\n❯ \n──────────────────────" };
      if (method === "terminal.send") {
        if (fails) throw new Error("send refused");
        sent.push(params.terminal);
      }
      return {};
    }) as never,
  };
  const rt = createSupervisorRuntime(0);
  const now = Date.now();
  const scan = (after: number) =>
    scanChatNudges(client, rt, {
      fleetHome: home,
      now: now + after,
      log: (l) => logged.push(l),
    });
  await scan(0); // the first look: what is there already is history
  await say(repo, "first-mate", "orchestrator", "the build landed", {
    mirrorDir: spacedockMirrorDir(repo, { fleetHome: home }),
  });
  return { home, sent, logged, scan };
}

describe("a report to the Orchestrator", () => {
  for (const state of ["done", "idle", "working"])
    test(`is typed in its terminal when it is ${state}`, async () => {
      const f = await fleet([terminal("orch", state)]);
      await f.scan(1);
      expect(f.sent).toEqual(["orch"]);
      expect(f.logged).toEqual([]);
    });

  test("is not typed on another machine or into an ended one; the log says so once, the First Mate is woken once", async () => {
    const f = await fleet([
      terminal("mac/orch", "idle"),
      terminal("old", "idle", { state: "finished" }),
    ]);
    await f.scan(1);
    await f.scan(2);
    expect(f.sent).toEqual([]);
    expect(f.logged).toEqual([
      "chat nudges: the line for orchestrator in made-up waits: no terminal was found for it",
    ]);
    expect(listPending(wakeQueuePaths(f.home))).toEqual([]);
    await f.scan(ASK_FRESH_MS + 3);
    await f.scan(ASK_FRESH_MS + 4);
    expect(listPending(wakeQueuePaths(f.home))).toHaveLength(1);
  });

  test("says why in the log when typing fails at a finished turn", async () => {
    const f = await fleet([terminal("orch", "done")], true);
    await f.scan(1);
    await f.scan(60_000);
    expect(f.logged).toEqual([
      "chat nudges: the line for orchestrator in made-up waits: typing into its terminal failed: send refused",
    ]);
  });
});

describe("a Task held by an open owner decision", () => {
  test("gives no Orchestrator line and no standstill alarm until answered, and finished agents are not counted as running", async () => {
    const f = await makeStandinFleet({
      tasks: 1,
      charter: ownerCharter().replace("start = true", "start = false"),
    });
    try {
      await setItem(f.repo, "T1", { desc: "Build it." });
      await authorizeItems(f.repo, "T1", true);
      await updatePlan(f.repo, {}, (p) => {
        const { plan } = addHold(p as Plan, {
          origin: "T1",
          prompt: "Which way?",
          options: ["A", "B"],
          reasons: "taste",
        });
        return {
          plan: {
            ...plan,
            items: plan.items.map((i) =>
              i.hold === undefined
                ? i
                : { ...i, hold: { ...i.hold, with: "owner" } },
            ),
          },
          result: undefined,
        };
      });

      const told: string[] = [];
      const T0 = Date.now();
      const terminals: Terminal[] = [
        {
          address: "dead",
          name: "cmd-old",
          state: "finished",
          labels: {
            [CLASS_LABEL]: "claude-code",
            [LABEL_ROLE]: "commander",
          },
        } as unknown as Terminal,
        {
          address: "shell-only",
          name: "cmd-exited",
          state: "live",
          argv: ["zsh"],
          foreground: { argv: ["zsh"] },
          labels: {
            [CLASS_LABEL]: "claude-code",
            [LABEL_ROLE]: "commander",
          },
        } as unknown as Terminal,
      ];
      const deps = {
        fleetHome: f.fleetHome,
        now: T0,
        self: "mac",
        list: async () => ({ terminals, machines: [] }),
        tellOrchestrator: async (line: string) => {
          told.push(line);
        },
        startTask: async () => ({ ok: true as const }),
        checkHere: async () => ({}),
        checkOn: async () => ({}),
        awaitLogins: true,
      };
      const rt = createDirectorRuntime();
      const srt = createStandstillRuntime();
      const lock = joinPath(p, f.base, "test.lock");
      const alarm = (minutes: number) =>
        standstillPass(srt, {
          fleetHome: f.fleetHome,
          wakes: wakeQueuePaths(f.fleetHome),
          now: T0 + minutes * 60_000,
          lock,
          children: () => [],
          list: async () => terminals,
          startMate: async () => undefined,
        });

      // Step standstill forward without exceeding its 5-minute sleep gap.
      const alarmUntil = async (from: number, to: number) => {
        let hit: string | undefined;
        for (let m = from; m <= to; m += 4) hit ??= await alarm(m);
        if ((to - from) % 4 !== 0) hit ??= await alarm(to);
        return hit;
      };

      await runDirectorPass(rt, deps);
      expect(await alarm(0)).toBeUndefined();

      deps.now = T0 + 31 * 60_000;
      await runDirectorPass(rt, deps);
      expect(told).toEqual([]);
      expect(await alarmUntil(4, 31)).toBeUndefined();

      // Answer the owner's decision: the Task is no longer held.
      await updatePlan(f.repo, answeringDecision({}), (p) => ({
        plan: {
          ...(p as Plan),
          items: (p as Plan).items.map((i) =>
            i.hold === undefined
              ? i
              : {
                  ...i,
                  hold: {
                    ...i.hold,
                    state: "answered",
                    answer: {
                      option: "A",
                      words: "A",
                      at: new Date(T0 + 31 * 60_000).toISOString(),
                    },
                  },
                },
          ),
        },
        result: undefined,
      }));

      // First pass after answering starts the waiting clock and reports fewer agents running (0, not 2).
      // The standstill alarm also fires now that the owner decision is answered.
      deps.now = T0 + 32 * 60_000;
      await runDirectorPass(rt, deps);
      expect(
        told.some((l) => l.startsWith("Fewer agents run than could: 0 run")),
      ).toBe(true);
      expect(
        told.filter((l) => l.startsWith("Authorized work cannot start")),
      ).toEqual([]);
      expect(await alarm(32)).toContain("T1");

      // 31 minutes after answering, the Orchestrator line fires too.
      deps.now = T0 + 63 * 60_000;
      await runDirectorPass(rt, deps);
      const authLines = told.filter((l) =>
        l.startsWith("Authorized work cannot start"),
      );
      expect(authLines).toHaveLength(1);
      expect(authLines[0]).toContain("T1");
    } finally {
      f.cleanup();
    }
  });
});

describe("the Orchestrator's lines beside a held Task", () => {
  test("name a Task that waits for something else, and leave agents that reported done out of the count", async () => {
    const f = await makeStandinFleet({
      tasks: 2,
      charter: ownerCharter().replace("start = true", "start = false"),
    });
    try {
      for (const id of ["T1", "T2"]) {
        await setItem(f.repo, id, { desc: "Build it." });
        await authorizeItems(f.repo, id, true);
      }
      await updatePlan(f.repo, {}, (p) => {
        const { plan } = addHold(p as Plan, {
          origin: "T1",
          prompt: "Which way?",
          options: ["A", "B"],
          reasons: "taste",
        });
        return { plan, result: undefined };
      });

      // Each agent's dispatch and last report, as the ledger keeps them.
      const agents = [
        { task: "W1", status: "working", report: "working" },
        { task: "D1", status: "done", report: "done" },
        { task: "D2", status: "idle", report: "done" },
        // Reported done, then sent back to work.
        { task: "R1", status: "working", report: "done" },
      ];
      for (const a of agents) {
        await appendEvent(f.repo, {
          kind: DISPATCH_EVENT,
          data: { task: a.task },
        });
        await appendEvent(f.repo, {
          kind: REPORT_KIND,
          actor: `cmd-${a.task}`,
          data: { state: a.report, line: "made up" },
        });
      }
      const terminals = agents.map(
        (a) =>
          ({
            address: a.task,
            name: `cmd-${a.task}`,
            state: "live",
            status: { state: a.status },
            labels: {
              [CLASS_LABEL]: "claude-code",
              [LABEL_ROLE]: "commander",
              [LABEL_TASK]: a.task,
              [LABEL_SPACEDOCK]: STANDIN_SPACEDOCK,
            },
          }) as unknown as Terminal,
      );

      const told: string[] = [];
      const T0 = Date.now();
      const deps = {
        fleetHome: f.fleetHome,
        now: T0,
        self: "mac",
        list: async () => ({ terminals, machines: [] }),
        tellOrchestrator: async (line: string) => {
          told.push(line);
        },
        startTask: async () => ({ ok: false as const, error: "no seat" }),
        checkHere: async () => ({}),
        checkOn: async () => ({}),
        awaitLogins: true,
      };
      const rt = createDirectorRuntime();
      await runDirectorPass(rt, deps);
      deps.now = T0 + 31 * 60_000;
      await runDirectorPass(rt, deps);

      const late = told.find((l) =>
        l.startsWith("Authorized work cannot start"),
      );
      expect(late).toContain("T2");
      expect(late).not.toContain("T1");
      const free = told
        .filter((l) => l.startsWith("Fewer agents run than could"))
        .at(-1);
      expect(free).toStartWith("Fewer agents run than could: 2 run");
      expect(free).toContain("T2");
      expect(free).not.toContain("T1");
    } finally {
      f.cleanup();
    }
  });
});
