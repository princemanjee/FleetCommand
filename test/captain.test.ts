// Plan task 59: the Captain of a big Ship. Unit tests run against a scripted core and throwaway
// repositories; the integration test starts a private herdr-core (test/private-core.ts), launches a
// sample big Ship and a small one, runs `captain start` through the real command with a stand-in
// harness, and checks that the big Ship has exactly one Captain terminal, that a message sent to it
// is acknowledged in the ledger, that the small Ship gets a Captain too (decision D18), and that nothing is
// left. It skips where there is no `hc`. The same command on macOS and Windows:
// bun test --timeout 120000 test/captain.test.ts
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
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listAgents, type ShipClass } from "../src/adapters.ts";
import {
  readBridgeLog,
  validateBridgeLog,
  writeBridgeLog,
} from "../src/bridge-log.ts";
import {
  ackCaptainMessage,
  CAPTAIN_ACK_EVENT,
  CAPTAIN_MESSAGE_EVENT,
  CAPTAIN_START_EVENT,
  CAPTAIN_STOP_EVENT,
  CaptainError,
  captainLabels,
  captainNameOf,
  inboxNameOf,
  renderCaptainBrief,
  sendCaptainMessage,
  startCaptain,
  stopCaptain,
} from "../src/captain.ts";
import { runCaptainCommand } from "../src/captain-cli.ts";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { createHcClient } from "../src/herdr/client.ts";
import { createTerminalOps } from "../src/herdr/terminal.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { listInbox } from "../src/inbox.ts";
import { readLedger } from "../src/ledger.ts";
import { addItem, findItem, type Plan, readPlan } from "../src/plan-store.ts";
import { launchShip } from "../src/ship.ts";
import { parseToml } from "../src/toml.ts";
import { findHc, type PrivateCore, startPrivateCore } from "./private-core.ts";

setDefaultTimeout(120_000);

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-captain-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const OPTS = { home: base };
const LEDGER = { home: base, mirrorDir: null };

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

let n = 0;
/** A commissioned repository with a plan holding a big Ship `big` (3 Tasks) and a small Ship `small` (2). */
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
  await addItem(dir, { level: "epic", id: "P1", title: "Planet" }, OPTS);
  await addItem(
    dir,
    { level: "feature", id: "SS1", parent: "P1", title: "S" },
    OPTS,
  );
  for (const [ship, tasks] of [
    ["big", 3],
    ["small", 2],
  ] as const) {
    await addItem(
      dir,
      { level: "sprint", id: ship, parent: "SS1", title: `${ship} Ship` },
      OPTS,
    );
    for (let i = 1; i <= tasks; i++)
      await addItem(
        dir,
        {
          level: "task",
          id: `${ship}-t${i}`,
          parent: ship,
          title: `${ship} task ${i}`,
          ...(i === 2 ? { after: [`${ship}-t1`] } : {}),
        },
        OPTS,
      );
  }
  await launchShip(dir, "big", OPTS);
  await launchShip(dir, "small", OPTS);
  return dir;
}

const kindsOf = (repo: string) =>
  readLedger(join(repo, ".fleet", "ledger", "events.jsonl")).records.map(
    (r) => r.kind,
  );

const CAP: ShipClass = {
  name: "claude-code",
  description: "stand-in Captain",
  program: process.execPath,
  args: [join(import.meta.dir, "fixtures", "echo-commander.mjs")],
  modelFlag: "--model",
  cheapModel: "x",
  trustPrompts: [],
};

function term(over: Partial<Terminal> = {}): Terminal {
  return {
    address: "t1",
    argv: [],
    cols: 200,
    created_ms: 0,
    cwd: "/work",
    labels: {},
    rows: 120,
    screen: "exact",
    state: "live",
    ...over,
  };
}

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
          const t = term({
            address: `t${next++}`,
            name: params.name,
            cwd: params.cwd,
            labels: params.labels,
            status: { state: "idle" } as Terminal["status"],
          });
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

const deps = {
  home: base,
  ledger: LEDGER,
  sleep: async () => {},
  now: (() => 0) as () => number,
};
const runs = (core: ReturnType<typeof fakeCore>) =>
  core.calls.filter((c) => c.method === "terminal.run").length;

describe("the Captain's brief", () => {
  test("names what it owns, the Tasks it may dispatch, the limit and when to ask, with no machine path", async () => {
    const repo = await sampleRepo();
    const plan = readPlan(repo, OPTS) as Plan;
    const log = readBridgeLog(repo, "big", OPTS);
    if (log === undefined) throw new Error("no log");
    const input = {
      plan,
      ship: findItem(plan, "big"),
      tasks: plan.items.filter((i) => i.parent === "big"),
      charter: { merge: { policy: "pr" } } as never,
      log,
      limit: 2,
    };
    const brief = renderCaptainBrief(input);
    expect(brief).toContain("Captain's brief: big");
    expect(brief).toContain("What you own");
    expect(brief).toContain("fleet/ship/sprint-big");
    for (const t of ["big-t1", "big-t2", "big-t3"]) expect(brief).toContain(t);
    expect(brief).not.toContain("small-t1");
    expect(brief).toContain("after big-t1");
    expect(brief).toContain("at most 2 Commanders active at once");
    // The Captain reports up the chain of command to its Space Station's Commodore (D31).
    expect(brief).toContain("When you must ask the Commodore of SS1");
    expect(brief).toContain(
      "fleetctl captain send big '<line>' --to commodore",
    );
    expect(brief).not.toContain("--to first-mate");
    expect(brief).toContain("fleetctl inbox list big");
    expect(brief).not.toContain(repo);
    expect(brief).not.toMatch(/\r/);
    expect(renderCaptainBrief(input)).toBe(brief);
  });
});

describe("the bridge log's Captain record", () => {
  const log = `schema_version = 1
sprint = "s1"
branch = "fleet/ship/sprint-s1"
base = "abc"
ship_class = "codex"
launched_at = "2026-01-01T00:00:00.000Z"
active_commanders = []

[commanding_officer]
rank = "captain"
`;
  test("a good record passes and each bad field is named", () => {
    const good = `${log}
[captain]
terminal = "t1"
started_at = "2026-01-01T00:00:00.000Z"
dispatch_limit = 3
`;
    expect(validateBridgeLog(parseToml(good))).toEqual([]);
    const bad = `${log}
[captain]
terminal = ""
dispatch_limit = 0
extra = 1
`;
    const p = validateBridgeLog(parseToml(bad)).join("\n");
    expect(p).toContain("captain.extra: unknown key");
    expect(p).toContain("captain.terminal");
    expect(p).toContain("captain.started_at");
    expect(p).toContain("captain.dispatch_limit");
  });
});

describe("start, stop and messages against a scripted core", () => {
  test("a big Ship gets one Captain: labels, brief, log record, ledger", async () => {
    const repo = await sampleRepo();
    const core = fakeCore();
    const r = await startCaptain(
      core.client,
      { sprint: "big", repo, shipClass: CAP, limit: 2 },
      deps,
    );
    expect(r.name).toBe(captainNameOf("big"));
    expect(r.labels).toMatchObject(
      captainLabels({ ship: "big", spacedock: r.spacedock }),
    );
    expect(r.labels["fleet.rank"]).toBe("captain");
    // Headless the way a Commander is (task P10.SS1.SH1.T171): the spacedock's space and a tab
    // of its own as FleetCommand's labels, no window label, and kept by the core.
    expect(r.labels["fleet.space"]).toBe(r.spacedock);
    expect(r.labels["fleet.tab"]).toBe(
      `${r.spacedock}:${captainNameOf("big")}`,
    );
    expect(r.labels["herdr.space"]).toBeUndefined();
    const run = core.calls.find((c) => c.method === "terminal.run")
      ?.params as Record<string, unknown>;
    expect(run.no_parent).toBe(true);
    expect(run.labels).toMatchObject({
      "fleet.space": r.spacedock,
      "fleet.tab": `${r.spacedock}:cpt-big`,
    });
    expect(
      captainLabels({ ship: "big", spacedock: "d", show: true }),
    ).toMatchObject({ "herdr.space": "d", "herdr.tab": "d:cpt-big" });
    expect(
      core.calls.find((c) => c.method === "terminal.keep")?.params,
    ).toEqual({ terminal: r.address, keep: true });
    const sent = core.calls.find((c) => c.method === "terminal.send")?.params
      .text as string;
    expect(sent).toContain("Captain's brief: big");
    const log = readBridgeLog(repo, "big", OPTS);
    expect(log?.captain?.terminal).toBe(r.address);
    expect(log?.captain?.dispatch_limit).toBe(2);
    expect(kindsOf(repo)).toContain(CAPTAIN_START_EVENT);

    // A second start is refused and starts nothing.
    const again = await startCaptain(
      core.client,
      { sprint: "big", repo, shipClass: CAP },
      deps,
    ).catch((e) => e);
    expect(again).toBeInstanceOf(CaptainError);
    expect(again.kind).toBe("already_started");
    expect(runs(core)).toBe(1);

    // Stop closes it, clears the log and a second stop changes nothing.
    const s = await stopCaptain(core.client, { sprint: "big", repo }, deps);
    expect(s.stopped).toBe(true);
    expect(s.closed).toEqual([r.address]);
    expect(readBridgeLog(repo, "big", OPTS)?.captain).toBeUndefined();
    const before = kindsOf(repo).length;
    expect(
      (await stopCaptain(core.client, { sprint: "big", repo }, deps)).stopped,
    ).toBe(false);
    expect(kindsOf(repo)).toHaveLength(before);
    expect(kindsOf(repo)).toContain(CAPTAIN_STOP_EVENT);
  });

  test("every Ship has a Captain: one launched small before D18 is promoted when its Captain starts", async () => {
    const repo = await sampleRepo();
    // A new launch gives even a two-Task Ship a Captain.
    expect(readBridgeLog(repo, "small", OPTS)?.commanding_officer).toEqual({
      rank: "captain",
    });
    // A bridge log written under the old size rule: a Commander commands it.
    const old = readBridgeLog(repo, "small", OPTS);
    if (old === undefined) throw new Error("no log");
    writeBridgeLog(
      repo,
      { ...old, commanding_officer: { rank: "commander", task: "small-t1" } },
      OPTS,
    );
    const core = fakeCore();
    const r = await startCaptain(
      core.client,
      { sprint: "small", repo, shipClass: CAP },
      deps,
    );
    expect(r.rank).toBe("captain");
    expect(r.warnings.join("\n")).toContain("decision D18");
    expect(r.warnings.join("\n")).toContain("small-t1");
    expect(readBridgeLog(repo, "small", OPTS)?.commanding_officer).toEqual({
      rank: "captain",
    });
    expect(kindsOf(repo)).toContain(CAPTAIN_START_EVENT);
  });

  test("a Captain's report goes to its Space Station's Commodore, in the Commodore's inbox", async () => {
    const repo = await sampleRepo();
    const m = await sendCaptainMessage(
      { sprint: "big", repo, to: "commodore", line: "big-t1 is done" },
      deps,
    );
    expect(m.inbox).toBe("com-SS1");
    expect(inboxNameOf("big", "commodore", "SS1")).toBe("com-SS1");
    const waiting = listInbox(repo, "com-SS1", OPTS);
    expect(waiting).toHaveLength(1);
    expect(waiting[0]?.line).toBe("Captain of big: big-t1 is done");
  });

  test("an unknown Ship, a Task and a Ship that is not launched are refused", async () => {
    const repo = await sampleRepo();
    const core = fakeCore();
    const kind = async (sprint: string) =>
      (
        await startCaptain(
          core.client,
          { sprint, repo, shipClass: CAP },
          deps,
        ).catch((e) => e)
      ).kind;
    expect(await kind("nope")).toBe("plan");
    expect(await kind("big-t1")).toBe("usage");
    await addItem(
      repo,
      { level: "sprint", id: "later", parent: "SS1", title: "Later" },
      OPTS,
    );
    expect(await kind("later")).toBe("not_launched");
    expect(runs(core)).toBe(0);
  });

  test("--captain at launch makes a small Ship big", async () => {
    const repo = await sampleRepo();
    await addItem(
      repo,
      { level: "sprint", id: "forced", parent: "SS1", title: "Forced" },
      OPTS,
    );
    await launchShip(repo, "forced", { ...OPTS, captain: true });
    expect(readBridgeLog(repo, "forced", OPTS)?.commanding_officer.rank).toBe(
      "captain",
    );
    const core = fakeCore();
    const r = await startCaptain(
      core.client,
      { sprint: "forced", repo, shipClass: CAP },
      deps,
    );
    expect(r.ship).toBe("forced");
  });

  test("a launch that fails leaves no Captain in the log and says so", async () => {
    const repo = await sampleRepo();
    const core = fakeCore();
    const failing = {
      call: (m: string, p: unknown) =>
        m === "terminal.run"
          ? Promise.reject(new Error("the core refused to run it"))
          : (core.client.call as (m: string, p: unknown) => Promise<unknown>)(
              m,
              p,
            ),
    };
    const err = await startCaptain(
      failing as never,
      { sprint: "big", repo, shipClass: CAP },
      deps,
    ).catch((e) => e);
    expect(err.kind).toBe("launch");
    expect(readBridgeLog(repo, "big", OPTS)?.captain).toBeUndefined();
  });

  test("a message goes through the inbox and its acknowledgement is in the ledger", async () => {
    const repo = await sampleRepo();
    const sent = await sendCaptainMessage(
      { sprint: "big", repo, to: "captain", line: "Hold big-t3 until I say" },
      deps,
    );
    expect(sent.inbox).toBe("big");
    expect(listInbox(repo, "big", OPTS).map((m) => m.line)).toEqual([
      "Hold big-t3 until I say",
    ]);
    const ack = await ackCaptainMessage(
      { sprint: "big", repo, reader: "captain", num: sent.num },
      deps,
    );
    expect(ack.moved).toBe(true);
    expect(listInbox(repo, "big", OPTS)).toEqual([]);
    const records = readLedger(
      join(repo, ".fleet", "ledger", "events.jsonl"),
    ).records.filter((r) => r.kind === CAPTAIN_ACK_EVENT);
    expect(records).toHaveLength(1);
    expect(records[0]?.data).toMatchObject({
      ship: "big",
      by: "captain",
      num: "0001",
    });
    // A second acknowledgement succeeds and writes nothing more; a missing number is an error.
    expect(
      (
        await ackCaptainMessage(
          { sprint: "big", repo, reader: "captain", num: sent.num },
          deps,
        )
      ).moved,
    ).toBe(false);
    expect(kindsOf(repo).filter((k) => k === CAPTAIN_ACK_EVENT)).toHaveLength(
      1,
    );
    const missing = await ackCaptainMessage(
      { sprint: "big", repo, reader: "captain", num: 9 },
      deps,
    ).catch((e) => e);
    expect(missing.kind).toBe("inbox");
    // The other direction has its own inbox.
    const up = await sendCaptainMessage(
      { sprint: "big", repo, to: "first-mate", line: "big-t1 is done" },
      deps,
    );
    expect(up.inbox).toBe(inboxNameOf("big", "first-mate"));
    expect(listInbox(repo, up.inbox, OPTS)).toHaveLength(1);
    expect(kindsOf(repo)).toContain(CAPTAIN_MESSAGE_EVENT);
  });

  test("a bad line or a bad option is refused", async () => {
    const repo = await sampleRepo();
    const bad = await sendCaptainMessage(
      { sprint: "big", repo, to: "captain", line: "two\nlines" },
      deps,
    ).catch((e) => e);
    expect(bad.kind).toBe("inbox");
    const out: string[] = [];
    const err: string[] = [];
    const code = await runCaptainCommand(["start"], {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      home: base,
    });
    expect(code).toBe(1);
    expect(err.join("\n")).toContain("Usage: fleetctl captain start");
    expect(
      await main(
        ["captain", "bogus"],
        () => {},
        () => {},
      ),
    ).toBe(1);
  });
});

describe.skipIf(findHc() === undefined)(
  "a Captain in a private herdr-core",
  () => {
    let core: PrivateCore;
    let session: HcSession | undefined;
    beforeAll(() => {
      core = startPrivateCore(findHc() as string);
    });
    afterAll(() => {
      session?.close();
      core?.stop();
    });

    async function until(
      what: string,
      f: () => Promise<boolean>,
    ): Promise<void> {
      for (let i = 0; i < 120; i++) {
        if (await f()) return;
        await new Promise((r) => setTimeout(r, 250));
      }
      throw new Error(`timed out waiting for ${what}`);
    }

    test("big Ship: one Captain, a message acknowledged in the ledger; small Ship: a Captain too (D18)", async () => {
      const repo = await sampleRepo();
      session ??= await core.connect(60_000);
      const client = createHcClient(session);
      const ops = createTerminalOps(client);
      const captain = async (args: string[]) => {
        const out: string[] = [];
        const err: string[] = [];
        const code = await runCaptainCommand(args, {
          out: (l) => out.push(l),
          err: (l) => err.push(l),
          home: base,
          classes: [CAP],
          connectOptions: { env: core.env },
          // The real `herdr-app` is never run from a test.
          window: null,
        });
        return { code, out, err };
      };
      const captains = async (all = false) =>
        (
          await client.call("terminal.list", {
            ...(all ? { all: true } : {}),
            labels: { "fleet.role": "captain" },
          })
        ).terminals;

      // Every Ship has a Captain (decision D18): the two-Task Ship gets one too.
      const small = await captain([
        "start",
        "small",
        "--repo",
        repo,
        "--headless",
      ]);
      expect(small.code).toBe(0);
      expect(await captains()).toHaveLength(1);
      expect((await captain(["stop", "small", "--repo", repo])).code).toBe(0);
      expect(await captains(true)).toEqual([]);

      // The big Ship gets exactly one Captain terminal, with its labels.
      const started = await captain([
        "start",
        "big",
        "--repo",
        repo,
        "--limit",
        "2",
        "--json",
      ]);
      // The throwaway home has no plugins, so the start says which of the captain template's
      // skills it began without (task P28.SS2.SH1.T1); nothing else is said.
      expect(
        started.err.filter((l) => !l.includes("template captain: started")),
      ).toEqual([]);
      expect(started.code).toBe(0);
      const info = JSON.parse(started.out.join("\n"));
      expect(info.template).toMatchObject({
        template: "captain",
        model: "opus",
        effort: "high",
      });
      const found = await captains();
      expect(found).toHaveLength(1);
      expect(found[0]?.address).toBe(info.address);
      expect(found[0]?.labels).toMatchObject({
        "fleet.ship": "big",
        "fleet.role": "captain",
        "fleet.rank": "captain",
        "fleet.tab": `${info.spacedock}:cpt-big`,
      });
      expect(found[0]?.labels["fleet.space"]).toBe(info.spacedock);
      expect(found[0]?.labels["herdr.space"]).toBeUndefined();
      expect(found[0]?.keep).toBe(true);
      expect(readBridgeLog(repo, "big", OPTS)?.captain).toMatchObject({
        terminal: info.address,
        dispatch_limit: 2,
      });
      const second = await captain(["start", "big", "--repo", repo]);
      expect(second.code).toBe(1);
      expect(second.err.join("\n")).toContain("already_started");
      expect(await captains()).toHaveLength(1);

      // The First Mate's message is a file in the Captain's inbox; the Captain acknowledges it.
      const sent = await captain([
        "send",
        "big",
        "Dispatch big-t1 first",
        "--repo",
        repo,
      ]);
      expect(sent.err).toEqual([]);
      expect(sent.out).toEqual(["sent 0001 to the captain"]);
      expect(listInbox(repo, "big", OPTS)).toHaveLength(1);
      // The Captain agent reads its inbox and acknowledges.
      const acked = await captain([
        "ack",
        "big",
        "1",
        "--as",
        "captain",
        "--repo",
        repo,
      ]);
      expect(acked.err).toEqual([]);
      expect(acked.out).toEqual(["acknowledged 0001"]);
      const events = readLedger(
        join(repo, ".fleet", "ledger", "events.jsonl"),
      ).records;
      expect(
        events.filter((r) => r.kind === CAPTAIN_MESSAGE_EVENT),
      ).toHaveLength(1);
      expect(events.filter((r) => r.kind === CAPTAIN_ACK_EVENT)).toHaveLength(
        1,
      );

      // The stand-in Captain is a live agent that can be written to.
      await ops.send(info.address, "ping");
      await until("the Captain to answer", async () =>
        (await ops.read(info.address)).text.includes("GOT ping"),
      );
      expect((await listAgents(client)).map((a) => a.address)).toContain(
        info.address,
      );

      // Stop leaves nothing; a second stop changes nothing.
      const stopped = await captain(["stop", "big", "--repo", repo]);
      expect(stopped.err).toEqual([]);
      expect(stopped.code).toBe(0);
      expect(await captains(true)).toEqual([]);
      expect(readBridgeLog(repo, "big", OPTS)?.captain).toBeUndefined();
      const again = await captain(["stop", "big", "--repo", repo]);
      expect(again.code).toBe(0);
      expect(again.out.join("\n")).toContain("nothing changed");
      expect(
        (await client.call("terminal.list", { all: true })).terminals,
      ).toEqual([]);
    });
  },
);
