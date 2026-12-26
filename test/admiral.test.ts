// Plan task P1.SS2.SH1.T7 (decision D18): the Admiral of a Planet. Runs against a scripted core
// and throwaway repositories (FLEET_HOME is a temporary folder for the whole run, test/preload.ts):
// the brief holds only the epic's brief, start gives a Planet exactly one Admiral with its labels,
// stop closes it, messages go through the inbox and the ledger, and the topology lists it under
// its spacedock. The same command on macOS and Windows: bun test test/admiral.test.ts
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
import {
  ADMIRAL_ACK_EVENT,
  ADMIRAL_MESSAGE_EVENT,
  ADMIRAL_START_EVENT,
  ADMIRAL_STOP_EVENT,
  AdmiralError,
  ackAdmiralMessage,
  admiralInboxOf,
  admiralLabels,
  admiralNameOf,
  renderAdmiralBrief,
  sendAdmiralMessage,
  startAdmiral,
  stopAdmiral,
} from "../src/admiral.ts";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { listInbox } from "../src/inbox.ts";
import { readLedger } from "../src/ledger.ts";
import { addItem, findItem, type Plan, readPlan } from "../src/plan-store.ts";
import { buildFleet } from "../src/topology.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-admiral-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const OPTS = { home: base };
const LEDGER = { home: base, mirrorDir: null };

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

let n = 0;
/** A commissioned repository: Planet P1 with one Space Station, one Ship and two Tasks; Planet P2. */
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
  await addItem(
    dir,
    { level: "epic", id: "P1", title: "Command", desc: "The epic in brief" },
    OPTS,
  );
  await addItem(
    dir,
    { level: "feature", id: "P1.SS1", parent: "P1", title: "Station" },
    OPTS,
  );
  await addItem(
    dir,
    { level: "sprint", id: "P1.SS1.SH1", parent: "P1.SS1", title: "Ship one" },
    OPTS,
  );
  for (const i of [1, 2])
    await addItem(
      dir,
      {
        level: "task",
        id: `P1.SS1.SH1.T${i}`,
        parent: "P1.SS1.SH1",
        title: `Task detail ${i}`,
        desc: `secret detail ${i}`,
      },
      OPTS,
    );
  await addItem(dir, { level: "epic", id: "P2", title: "Elsewhere" }, OPTS);
  return dir;
}

const kindsOf = (repo: string) =>
  readLedger(join(repo, ".fleet", "ledger", "events.jsonl")).records.map(
    (r) => r.kind,
  );

const ADM: ShipClass = {
  name: "claude-code",
  description: "stand-in Admiral",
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

describe("the Admiral's brief", () => {
  test("holds the epic's brief and its Ships, no Task, no other Planet, no machine path", async () => {
    const repo = await sampleRepo();
    const plan = readPlan(repo, OPTS) as Plan;
    const brief = renderAdmiralBrief({ plan, planet: findItem(plan, "P1") });
    expect(brief).toContain("Admiral's brief: P1");
    expect(brief).toContain("The epic in brief");
    expect(brief).toContain("Ship P1.SS1.SH1  Ship one");
    expect(brief).toContain(
      "fleetctl captain send P1.SS1.SH1 '<order>' --to captain",
    );
    expect(brief).toContain(
      "fleetctl admiral send P1 '<line>' --to first-mate",
    );
    expect(brief).toContain("fleetctl inbox list adm-P1");
    expect(brief).not.toContain("Task detail");
    expect(brief).not.toContain("secret detail");
    expect(brief).not.toContain("Elsewhere");
    expect(brief).not.toContain(repo);
    expect(brief).not.toMatch(/\r/);
  });
});

describe("start, stop and messages against a scripted core", () => {
  test("a Planet gets exactly one Admiral with its labels; stop closes it", async () => {
    const repo = await sampleRepo();
    const core = fakeCore();
    const r = await startAdmiral(
      core.client,
      { planet: "P1", repo, shipClass: ADM },
      deps,
    );
    expect(r.name).toBe(admiralNameOf("P1"));
    expect(r.name).toBe("adm-p1");
    expect(r.labels).toMatchObject(
      admiralLabels({ planet: "P1", spacedock: r.spacedock }),
    );
    expect(r.labels["fleet.role"]).toBe("admiral");
    // Headless (task P10.SS1.SH1.T171).
    expect(r.labels["fleet.space"]).toBe(r.spacedock);
    expect(r.labels["herdr.space"]).toBeUndefined();
    expect(
      admiralLabels({ planet: "P1", spacedock: "d", show: true })[
        "herdr.space"
      ],
    ).toBe("d");
    const sent = core.calls.find((c) => c.method === "terminal.send")?.params
      .text as string;
    expect(sent).toContain("Admiral's brief: P1");
    expect(kindsOf(repo)).toContain(ADMIRAL_START_EVENT);

    await expect(
      startAdmiral(core.client, { planet: "P1", repo, shipClass: ADM }, deps),
    ).rejects.toMatchObject({ kind: "already_started" });

    const s = await stopAdmiral(core.client, { planet: "P1", repo }, deps);
    expect(s.stopped).toBe(true);
    expect(s.closed).toEqual([r.address]);
    expect(core.terminals.size).toBe(0);
    expect(kindsOf(repo)).toContain(ADMIRAL_STOP_EVENT);
    const again = await stopAdmiral(core.client, { planet: "P1", repo }, deps);
    expect(again.stopped).toBe(false);
  });

  test("an item that is not a Planet is refused before anything starts", async () => {
    const repo = await sampleRepo();
    const core = fakeCore();
    const e = await startAdmiral(
      core.client,
      { planet: "P1.SS1.SH1", repo, shipClass: ADM },
      deps,
    ).catch((x) => x);
    expect(e).toBeInstanceOf(AdmiralError);
    expect((e as AdmiralError).kind).toBe("usage");
    expect(core.calls.some((c) => c.method === "terminal.run")).toBe(false);
  });

  test("messages both ways go through the inbox and the ledger; a second ack is a no-op", async () => {
    const repo = await sampleRepo();
    const down = await sendAdmiralMessage(
      { planet: "P1", repo, to: "admiral", line: "Fly Ship one first" },
      deps,
    );
    expect(down.inbox).toBe(admiralInboxOf("P1", "admiral"));
    const up = await sendAdmiralMessage(
      { planet: "P1", repo, to: "first-mate", line: "Ship one is done" },
      deps,
    );
    expect(up.inbox).toBe("mate-adm-P1");
    expect(listInbox(repo, "adm-P1", OPTS)).toHaveLength(1);
    const a = await ackAdmiralMessage(
      { planet: "P1", repo, reader: "admiral", num: down.num },
      deps,
    );
    expect(a.moved).toBe(true);
    const b = await ackAdmiralMessage(
      { planet: "P1", repo, reader: "admiral", num: down.num },
      deps,
    );
    expect(b.moved).toBe(false);
    const kinds = kindsOf(repo);
    expect(kinds.filter((k) => k === ADMIRAL_MESSAGE_EVENT)).toHaveLength(2);
    expect(kinds.filter((k) => k === ADMIRAL_ACK_EVENT)).toHaveLength(1);
  });
});

describe("fleetctl admiral", () => {
  test("brief prints the Admiral's brief; a bad verb prints the usage", async () => {
    const repo = await sampleRepo();
    const out: string[] = [];
    const err: string[] = [];
    expect(
      await main(
        ["admiral", "brief", "P1", "--repo", repo],
        (l) => out.push(l),
        (l) => err.push(l),
      ),
    ).toBe(0);
    expect(out.join("\n")).toContain("Admiral's brief: P1");
    expect(
      await main(
        ["admiral", "fly"],
        () => {},
        (l) => err.push(l),
      ),
    ).toBe(1);
    expect(err.join("\n")).toContain("Usage: fleetctl admiral start");
  });
});

describe("the topology", () => {
  test("lists a running Admiral under its spacedock, not as a loose Commander", () => {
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
      () => [],
      [
        {
          address: "t5",
          name: "adm-p1",
          labels: {
            "fleet.class": "claude-code",
            ...admiralLabels({ planet: "P1", spacedock: "alpha" }),
          },
          state: "live",
          status: { state: "working" },
        },
      ],
    );
    const d = f.spacedocks[0];
    expect(d?.admirals).toEqual([
      expect.objectContaining({ rank: "admiral", planet: "P1", address: "t5" }),
    ]);
    expect(d?.loose).toEqual([]);
    expect(f.counts.commanders).toBe(0);
  });
});
