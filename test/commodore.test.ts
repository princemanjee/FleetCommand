// Plan task P28.SS3.SH1.T1 (decision D31): the Commodore of a Space Station, between the Admiral
// and the Captains. Runs against a scripted core and throwaway repositories: the brief names Ships
// and no Task, a Space Station has exactly one Commodore, a Captain's report lands in its
// Commodore's inbox and the topology and the panel show the level. One test starts a private
// herdr-core and runs the real command with a stand-in harness; it skips where there is no `hc`.
// bun test --timeout 120000 test/commodore.test.ts
import { afterAll, describe, expect, test } from "bun:test";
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
import type { ShipClass } from "../src/adapters.ts";
import type { TreeHost } from "../src/agent-tree.ts";
import "./herdr-mod-mock.ts";
import { admiralLabels, renderAdmiralBrief } from "../src/admiral.ts";
import { sendCaptainMessage } from "../src/captain.ts";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import {
  ackCommodoreMessage,
  COMMODORE_ACK_EVENT,
  COMMODORE_MESSAGE_EVENT,
  COMMODORE_START_EVENT,
  COMMODORE_STOP_EVENT,
  commodoreLabels,
  commodoreNameOf,
  renderCommodoreBrief,
  sendCommodoreMessage,
  startCommodore,
  stopCommodore,
} from "../src/commodore.ts";
import { runCommodoreCommand } from "../src/commodore-cli.ts";
import { createHcClient } from "../src/herdr/client.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { listInbox } from "../src/inbox.ts";
import { readLedger } from "../src/ledger.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import { addItem, findItem, type Plan, readPlan } from "../src/plan-store.ts";
import { launchShip } from "../src/ship.ts";
import { buildFleet, runTopologyCommand } from "../src/topology.ts";
import { findHc, startPrivateCore } from "./private-core.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-commodore-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const OPTS = { home: base };
const LEDGER = { home: base, mirrorDir: null };
const SS = "P1.SS1";
const SHIP = "P1.SS1.SH1";

// The screen modules are plain JavaScript and load after the stand-in for the app (herdr-mod-mock.ts).
// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
const mod = (f: string): Promise<any> => import(`../mods/fleet-view/${f}`);
const { liveTopology } = await mod("livepages.js");
const { LiveValues } = await mod("livestore.js");
const { topologyRows } = await mod("topologyview.js");

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

let n = 0;
/** A commissioned repository: Planet P1, one Space Station, one launched Ship with two Tasks. */
async function sampleRepo(): Promise<string> {
  const dir = join(base, `repo${n++}`);
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.invalid");
  git(dir, "config", "user.name", "t");
  writeFileSync(join(dir, "a.txt"), "a\n");
  git(dir, "add", "a.txt");
  git(dir, "commit", "-q", "-m", "init");
  commission(dir);
  writeFileSync(
    join(dir, ".fleet", "ledger", "plan.json"),
    `${JSON.stringify({
      title: "t",
      project: "p",
      labels: {
        epic: "Planet",
        feature: "Space Station",
        sprint: "Ship",
        task: "Task",
        item: "Target",
      },
      items: [],
    })}\n`,
  );
  await addItem(dir, { level: "epic", id: "P1", title: "Command" }, OPTS);
  await addItem(
    dir,
    { level: "feature", id: SS, parent: "P1", title: "Station" },
    OPTS,
  );
  await addItem(
    dir,
    { level: "sprint", id: SHIP, parent: SS, title: "Ship one" },
    OPTS,
  );
  for (const i of [1, 2])
    await addItem(
      dir,
      {
        level: "task",
        id: `${SHIP}.T${i}`,
        parent: SHIP,
        title: `Task detail ${i}`,
        desc: `secret detail ${i}`,
      },
      OPTS,
    );
  await addItem(dir, { level: "epic", id: "P2", title: "Elsewhere" }, OPTS);
  await launchShip(dir, SHIP, OPTS);
  return dir;
}

const kindsOf = (repo: string) =>
  readLedger(join(repo, ".fleet", "ledger", "events.jsonl")).records.map(
    (r) => r.kind,
  );

const COM: ShipClass = {
  name: "claude-code",
  description: "stand-in Commodore",
  program: process.execPath,
  args: [join(import.meta.dir, "fixtures", "echo-commander.mjs")],
  modelFlag: "--model",
  cheapModel: "x",
  trustPrompts: [],
};

/** A scripted core: `terminal.run` makes an idle terminal, kill and rm work. */
function fakeCore() {
  const terminals = new Map<string, Terminal>();
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  let next = 1;
  const client = {
    // biome-ignore lint/suspicious/noExplicitAny: a test double for the generic client
    call: (async (method: string, params: any) => {
      calls.push({ method, params });
      switch (method) {
        case "terminal.get": {
          const t = terminals.get(params.terminal);
          if (t === undefined)
            throw new Error(`no terminal ${params.terminal}`);
          return t;
        }
        case "terminal.list":
          return {
            terminals: [...terminals.values()].filter(
              (t) =>
                (params?.all === true || t.state !== "finished") &&
                Object.entries(params?.labels ?? {}).every(
                  ([k, v]) => t.labels[k] === v,
                ),
            ),
            hidden_finished: 0,
            machines: [],
          };
        case "terminal.run": {
          const t = {
            address: `t${next++}`,
            argv: [],
            cols: 200,
            created_ms: 0,
            rows: 120,
            screen: "exact",
            state: "live",
            pid: 100,
            name: params.name,
            cwd: params.cwd,
            labels: params.labels,
            status: { state: "idle" },
          } as unknown as Terminal;
          terminals.set(t.address, t);
          return t;
        }
        case "terminal.read":
          return { text: "" };
        case "terminal.send":
          return { started: true, turn: 0 };
        case "terminal.kill": {
          const t = terminals.get(params.terminal) as Terminal;
          const f = { ...t, state: "finished" as const };
          terminals.set(t.address, f);
          return f;
        }
        case "terminal.rm":
          terminals.delete(params.terminal);
          return { removed: params.terminal };
        default:
          return {};
      }
    }) as never,
  };
  return { client, calls, terminals };
}

/**
 * A made-up machine for the look a stop takes (src/agent-tree.ts): the terminal's program 100 and
 * one program it started, 101. With `deaf`, 101 does not end.
 */
function machine(deaf = false) {
  const table = new Map([
    [100, 1],
    [101, 100],
  ]);
  const pick = <T>(pids: number[], v: (pid: number) => T) =>
    new Map(pids.filter((p) => table.has(p)).map((p) => [p, v(p)] as const));
  const host: TreeHost = {
    parentsGoStale: false,
    parents: async () => new Map(table),
    started: async (pids) => pick(pids, () => "a"),
    end: async (pids) => {
      for (const p of pids) if (!(deaf && p === 101)) table.delete(p);
    },
    names: async (pids) => pick(pids, () => "node"),
  };
  return { host: () => host, end: { waitMs: 0, graceMs: 0, passes: 1 } };
}

const deps = {
  home: base,
  ledger: LEDGER,
  sleep: async () => {},
  now: (() => 0) as () => number,
};

describe("the Commodore's brief", () => {
  test("names its Ships by title and status, no Task, no other Planet, no machine path", async () => {
    const repo = await sampleRepo();
    const plan = readPlan(repo, OPTS) as Plan;
    const brief = renderCommodoreBrief({ plan, station: findItem(plan, SS) });
    expect(brief).toContain(`Commodore's brief: ${SS}`);
    expect(brief).toContain(`Ship ${SHIP}  Ship one  [`);
    expect(brief).toContain(
      `fleetctl captain send ${SHIP} '<order>' --to captain`,
    );
    expect(brief).toContain(
      `fleetctl commodore send ${SS} '<line>' --to admiral`,
    );
    expect(brief).toContain(`fleetctl inbox list com-${SS}`);
    expect(brief).not.toContain("Task detail");
    expect(brief).not.toContain("secret detail");
    expect(brief).not.toContain(`${SHIP}.T`);
    expect(brief).not.toContain("Elsewhere");
    expect(brief).not.toContain(repo);
  });

  test("the Admiral's orders go through the Commodore", async () => {
    const repo = await sampleRepo();
    const plan = readPlan(repo, OPTS) as Plan;
    const brief = renderAdmiralBrief({ plan, planet: findItem(plan, "P1") });
    expect(brief).toContain(
      `fleetctl commodore send ${SS} '<order>' --to commodore`,
    );
    expect(brief).not.toContain("fleetctl captain send");
  });
});

describe("start, stop and messages against a scripted core", () => {
  test("a Space Station gets exactly one Commodore; a second start is refused; stop closes it", async () => {
    const repo = await sampleRepo();
    const core = fakeCore();
    const input = { station: SS, repo, shipClass: COM };
    const r = await startCommodore(core.client, input, deps);
    expect(r.name).toBe("cmd-ss-p1.ss1");
    expect(r.name).toBe(commodoreNameOf(SS));
    expect(r.labels).toMatchObject(
      commodoreLabels({ station: SS, spacedock: r.spacedock }),
    );
    expect(r.labels["fleet.role"]).toBe("commodore");
    expect(r.labels["fleet.rank"]).toBe("commodore");
    // The plan's rights (task P28.SS2.SH1.T3) tell a Commodore's Space Station by this label.
    expect(r.labels["fleet.station"]).toBe(SS);
    const sent = core.calls.find((c) => c.method === "terminal.send")?.params
      .text as string;
    expect(sent).toContain(`Commodore's brief: ${SS}`);
    expect(kindsOf(repo)).toContain(COMMODORE_START_EVENT);
    await expect(
      startCommodore(core.client, input, deps),
    ).rejects.toMatchObject({ kind: "already_started" });
    expect(core.terminals.size).toBe(1);

    const s = await stopCommodore(
      core.client,
      { station: SS, repo },
      { ...deps, stop: machine() },
    );
    expect(s.closed).toEqual([r.address]);
    expect(s.unclean).toEqual([]);
    expect(core.terminals.size).toBe(0);
    expect(kindsOf(repo)).toContain(COMMODORE_STOP_EVENT);
    expect(
      (await stopCommodore(core.client, { station: SS, repo }, deps)).stopped,
    ).toBe(false);
  });

  test("with the labels it is started with, it changes its own Space Station's items and no other", async () => {
    const repo = await sampleRepo();
    await addItem(
      repo,
      { level: "feature", id: "P1.SS2", parent: "P1", title: "Other station" },
      OPTS,
    );
    const core = fakeCore();
    const r = await startCommodore(
      core.client,
      { station: SS, repo, shipClass: COM },
      deps,
    );
    const set = async (id: string) => {
      const err: string[] = [];
      const code = await runPlanCommand(
        "plan",
        ["set", id, "--title", `new ${id}`, "--root", repo],
        {
          env: {},
          cwd: base,
          home: base,
          callerLabels: async () => r.labels,
          out: () => {},
          err: (l) => err.push(l),
        },
      );
      return { code, err: err.join("\n") };
    };
    for (const id of [SS, SHIP, `${SHIP}.T1`])
      expect([id, await set(id)]).toEqual([id, { code: 0, err: "" }]);
    for (const id of ["P1", "P1.SS2"]) {
      const refused = await set(id);
      expect([id, refused.code]).toEqual([id, 1]);
      expect(refused.err).toContain(`the Commodore of ${SS} runs this`);
    }
  });

  test("a stop that leaves a program running says so and does not say closed", async () => {
    const repo = await sampleRepo();
    const core = fakeCore();
    const r = await startCommodore(
      core.client,
      { station: SS, repo, shipClass: COM },
      deps,
    );
    const s = await stopCommodore(
      core.client,
      { station: SS, repo },
      { ...deps, stop: machine(true) },
    );
    expect(s.closed).toEqual([]);
    expect(s.unclean).toEqual([
      `${r.address} is not closed: its terminal is ended, but 1 of its programs still run: node (101)`,
    ]);
  });

  test("an item that is not a Space Station is refused before anything starts", async () => {
    const repo = await sampleRepo();
    const core = fakeCore();
    await expect(
      startCommodore(
        core.client,
        { station: "P1", repo, shipClass: COM },
        deps,
      ),
    ).rejects.toMatchObject({ kind: "usage" });
    expect(core.calls.some((c) => c.method === "terminal.run")).toBe(false);
  });

  test("a Captain's report reaches its Commodore's inbox, not the Admiral's", async () => {
    const repo = await sampleRepo();
    const r = await sendCaptainMessage(
      { sprint: SHIP, repo, to: "commodore", line: "status" },
      deps,
    );
    expect(r.inbox).toBe(`com-${SS}`);
    expect(listInbox(repo, `com-${SS}`, OPTS).map((m) => m.line)).toEqual([
      `Captain of ${SHIP}: status`,
    ]);
    expect(listInbox(repo, "adm-P1", OPTS)).toEqual([]);
    const err: string[] = [];
    expect(
      await main(
        ["captain", "send", SHIP, "x", "--to", "admiral", "--repo", repo],
        () => {},
        (l) => err.push(l),
      ),
    ).toBe(1);
    expect(err.join("\n")).toContain("--to commodore");
    expect(listInbox(repo, "adm-P1", OPTS)).toEqual([]);
  });

  test("the Admiral orders down into com-<id>, the Commodore reports up into adm-<planet>", async () => {
    const repo = await sampleRepo();
    const down = await sendCommodoreMessage(
      { station: SS, repo, to: "commodore", line: "Fly Ship one" },
      deps,
    );
    expect(down.inbox).toBe(`com-${SS}`);
    const up = await sendCommodoreMessage(
      { station: SS, repo, to: "admiral", line: "Ship one is done" },
      deps,
    );
    expect(up.inbox).toBe("adm-P1");
    expect(listInbox(repo, "adm-P1", OPTS)[0]?.line).toBe(
      `Commodore of ${SS}: Ship one is done`,
    );
    const ack = {
      station: SS,
      repo,
      reader: "commodore" as const,
      num: down.num,
    };
    expect((await ackCommodoreMessage(ack, deps)).moved).toBe(true);
    expect((await ackCommodoreMessage(ack, deps)).moved).toBe(false);
    const kinds = kindsOf(repo);
    expect(kinds.filter((k) => k === COMMODORE_MESSAGE_EVENT)).toHaveLength(2);
    expect(kinds.filter((k) => k === COMMODORE_ACK_EVENT)).toHaveLength(1);
  });

  test("fleetctl commodore brief prints the brief; a bad verb prints the usage", async () => {
    const repo = await sampleRepo();
    const out: string[] = [];
    const err: string[] = [];
    const run = (args: string[]) =>
      main(
        args,
        (l) => out.push(l),
        (l) => err.push(l),
      );
    expect(await run(["commodore", "brief", SS, "--repo", repo])).toBe(0);
    expect(out.join("\n")).toContain(`Commodore's brief: ${SS}`);
    expect(out.join("\n")).toContain("template: commodore");
    expect(await run(["commodore", "fly"])).toBe(1);
    expect(err.join("\n")).toContain("Usage: fleetctl commodore start");
  });
});

const terminal = (
  address: string,
  name: string,
  labels: Record<string, string>,
) => ({
  address,
  name,
  labels: { "fleet.class": "claude-code", ...labels },
  state: "live",
  status: { state: "working" },
});

/** The row texts of the panel for one fleet, in order. */
// biome-ignore lint/suspicious/noExplicitAny: the screen module is plain JavaScript
const texts = (fleets: any) => topologyRows(fleets).map((r: any) => r.text);

describe("the topology", () => {
  test("lists the Commodore between the Admiral and the Captains, not as a Commander", () => {
    const f = buildFleet(
      "local",
      true,
      [
        {
          name: "alpha",
          path: base,
          exists: true,
          missing: false,
          gone: false,
        },
      ],
      () => [
        {
          sprint: SHIP,
          branch: "ship/x",
          commanding_officer: { rank: "captain" },
        } as never,
      ],
      [
        terminal(
          "t6",
          "cmd-ss-p1.ss1",
          commodoreLabels({ station: SS, spacedock: "alpha" }),
        ),
        terminal(
          "t5",
          "adm-p1",
          admiralLabels({ planet: "P1", spacedock: "alpha" }),
        ),
        terminal("t7", "cpt-p1.ss1.sh1", {
          "fleet.role": "captain",
          "fleet.ship": SHIP,
          "fleet.spacedock": "alpha",
        }),
      ],
    );
    const d = f.spacedocks[0];
    expect(d?.commodores).toEqual([
      expect.objectContaining({
        rank: "commodore",
        station: SS,
        address: "t6",
      }),
    ]);
    expect(d?.loose).toEqual([]);
    expect(f.counts.commanders).toBe(0);
    const rows = texts([f]).filter((t: string) =>
      /^(Admiral|Commodore|Captain) /.test(t),
    );
    expect(rows).toEqual([
      "Admiral of P1 adm-p1",
      `Commodore of ${SS} cmd-ss-p1.ss1`,
      "Captain cpt-p1.ss1.sh1",
    ]);
  });

  test("the panel's live tree holds the Admiral and the Commodore apart from the Commanders", () => {
    const v = new LiveValues();
    v.set("fleet", "pc._.machine", { version: "1" });
    v.set("spacedocks", "pc.Alpha.listing", { name: "Alpha" });
    for (const [id, rank] of [
      ["cmd-ss-p1", "commodore"],
      ["adm-p1", "admiral"],
    ] as const)
      v.set("agents", `pc.Alpha.${id}`, {
        name: id,
        terminal: id,
        rank,
        live: { status: "working" },
      });
    const [f] = liveTopology(v, { here: "pc" });
    expect(f.spacedocks[0].loose).toEqual([]);
    expect(f.counts.commanders).toBe(0);
    expect(
      texts([f]).filter((t: string) => /^(Admiral|Commodore) /.test(t)),
    ).toEqual(["Admiral adm-p1", "Commodore cmd-ss-p1"]);
  });
});

describe.skipIf(findHc() === undefined)("against a private core", () => {
  test("fleetctl commodore start --headless, a refused second start, then stop", async () => {
    const repo = await sampleRepo();
    const core = startPrivateCore(findHc() as string);
    try {
      const commodore = async (args: string[]) => {
        const out: string[] = [];
        const err: string[] = [];
        const code = await runCommodoreCommand(args, {
          out: (l) => out.push(l),
          err: (l) => err.push(l),
          home: base,
          classes: [COM],
          install: false,
          window: null,
          connectOptions: { env: core.env },
        });
        return { code, out: out.join("\n"), err: err.join("\n") };
      };
      const args = ["start", SS, "--headless", "--repo", repo];
      const first = await commodore(args);
      expect(first.err).not.toContain("fleetctl commodore start:");
      expect(first.code).toBe(0);
      const second = await commodore(args);
      expect(second.code).toBe(1);
      expect(second.err).toContain("already_started");
      const session: HcSession = await core.connect();
      try {
        const client = createHcClient(session);
        await client.hello();
        const live = await client.call("terminal.list", {
          labels: { "fleet.role": "commodore" },
        });
        expect(live.terminals.map((t) => t.name)).toEqual(["cmd-ss-p1.ss1"]);
        // What `fleetctl topology` prints for it, from the same core.
        const shown: string[] = [];
        expect(
          await runTopologyCommand(["--local"], {
            out: (l) => shown.push(l),
            err: (l) => shown.push(l),
            home: base,
            connect: () => core.connect(),
          }),
        ).toBe(0);
        expect(shown.join("\n")).toContain(
          `commodore cmd-ss-p1.ss1 (Space Station ${SS})`,
        );
      } finally {
        session.close();
      }
      // The suite reaches no real program (test/preload.ts), so this stop cannot look at the
      // machine after it: the command says that and exits 1.
      const stopped = await commodore(["stop", SS, "--repo", repo]);
      expect(stopped.out).toContain("its terminal is ended, but its machine");
      expect(stopped.out).not.toContain("stopped the Commodore");
      expect(stopped.code).toBe(1);
    } finally {
      core.stop();
    }
  }, 120_000);
});
