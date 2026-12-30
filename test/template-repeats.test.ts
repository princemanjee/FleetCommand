// Task P29.SS3.SH1.T1: work that repeats gets a specialized template proposed. Everything runs in made-up projects and
// fleet homes with a scripted core: nothing here starts an agent, and no test reaches the core in use.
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
import { suggestableTemplates } from "../src/agent-suggest.ts";
import { runTemplateCommand, trialTask } from "../src/agent-templates.ts";
import { captainLabels } from "../src/captain.ts";
import { commission } from "../src/commission.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { type Plan, planPath } from "../src/plan-store.ts";
import {
  deliverStanding,
  standingQueuePaths,
} from "../src/standing-orchestrators.ts";
import {
  kindOf,
  type RepeatPass,
  repeatPass,
  repeatsOf,
} from "../src/template-repeats.ts";
import { listPending, wakeQueuePaths } from "../src/wake-queue.ts";
import { runWatchCommand } from "../src/watch-cli.ts";
import { runWatcher } from "../src/watcher.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-repeats-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const SHIP = "P1.SS1.SH1";
const id = (n: number) => `${SHIP}.T${n}`;

interface Task {
  n: number;
  title: string;
  agent?: string;
  /** Accepted on this day of December. */
  accepted?: number;
  status?: string;
}

const tile = (n: number, what: string, o: Partial<Task> = {}): Task => ({
  n,
  title: `Add a FleetView tile for ${what}`,
  agent: "builder",
  accepted: n,
  ...o,
});
const THREE = [tile(1, "quota"), tile(2, "berths"), tile(3, "the watcher")];
const NEXT = tile(4, "landings", { accepted: undefined, status: "todo" });

function plan(tasks: Task[]): Plan {
  const above = (
    at: string,
    level: "epic" | "feature" | "sprint",
    parent: string | null,
  ) => ({
    id: at,
    level,
    parent,
    title: `${at} title`,
    status: "backlog",
    desc: "",
  });
  return {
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
      above("P1", "epic", null),
      above("P1.SS1", "feature", "P1"),
      above(SHIP, "sprint", "P1.SS1"),
      ...tasks.map((t) => ({
        id: id(t.n),
        level: "task",
        parent: SHIP,
        title: t.title,
        status:
          t.status ??
          (t.accepted === undefined ? "backlog" : ("done" as const)),
        desc: "",
        ref: t.n,
        after: [],
        priority: "normal",
        ...(t.agent === undefined ? {} : { agent: t.agent }),
        ...(t.accepted === undefined
          ? {}
          : {
              accepted: {
                words: "good",
                at: `2026-12-${String(t.accepted).padStart(2, "0")}T00:00:00Z`,
              },
            }),
      })),
    ],
  } as Plan;
}

let n = 0;
function setup(tasks: Task[]) {
  n++;
  const fleetHome = join(base, `home${n}`);
  const name = `proj${n}`;
  const root = join(base, name);
  mkdirSync(root);
  if (spawnSync("git", ["init", "-q", "-b", "main", root]).status !== 0)
    throw new Error("git init failed");
  commission(root, { fleetHome });
  const set = (t: Task[]) =>
    writeFileSync(planPath(root), `${JSON.stringify(plan(t), null, 1)}\n`);
  set(tasks);
  const captain = {
    address: "t3",
    state: "live",
    labels: captainLabels({ ship: SHIP, spacedock: name }),
    status: { state: "idle", app: "claude-code" },
  } as unknown as Terminal;
  const pass = (terminals: Terminal[] = []): Promise<RepeatPass> =>
    repeatPass({
      fleetHome,
      spacedocks: [{ name, path: root }],
      view: async () => ({ terminals, machines: [] }),
    });
  return {
    fleetHome,
    root,
    name,
    set,
    pass,
    captain,
    mate: () => listPending(wakeQueuePaths(fleetHome)).map((e) => e.line),
    orch: () => listPending(standingQueuePaths(fleetHome)).map((e) => e.line),
  };
}

const template = async (root: string, args: string[]) => {
  const out: string[] = [];
  const code = await runTemplateCommand([...args, "--root", root], {
    out: (l) => out.push(l),
    err: (l) => out.push(l),
    home: base,
  });
  return { code, out: out.join("\n") };
};

function saveTrial(root: string, trial: string): void {
  mkdirSync(join(root, ".fleet", "agents"), { recursive: true });
  writeFileSync(
    join(root, ".fleet", "agents", "tile-builder.toml"),
    `slug = "tile-builder"
title = "Tile builder"
rank = "commander"
role = "Builds the tile of {task}."
class = "claude-code"
model = "sonnet"
effort = "medium"
skills = ["mattpocock-skills:tdd"]
trial = "${trial}"

[tools]
allow = ["Read", "Edit"]
mcp = []

[done]
steps = "The Try it steps."
`,
  );
}

describe("kinds of work", () => {
  test("a kind is the first two title words that say something", () => {
    expect(kindOf("Add a FleetView tile for quota")).toBe("fleetview tile");
    expect(kindOf("Add a FleetView tile for the berths")).toBe(
      "fleetview tile",
    );
    expect(kindOf("Fix the tests")).toBeUndefined();
  });

  test("three accepted builder Tasks make a repeat; two, another template or no acceptance do not", () => {
    expect(repeatsOf(plan([...THREE, NEXT]))).toEqual([
      { kind: "fleetview tile", from: [id(1), id(2), id(3)], next: id(4) },
    ]);
    expect(repeatsOf(plan(THREE.slice(0, 2)))).toEqual([]);
    expect(
      repeatsOf(
        plan([...THREE.slice(0, 2), tile(3, "x", { agent: "front-end" })]),
      ),
    ).toEqual([]);
    expect(
      repeatsOf(
        plan([...THREE.slice(0, 2), tile(3, "x", { accepted: undefined })]),
      ),
    ).toEqual([]);
  });
});

describe("the proposal", () => {
  test("one wake to the Captain of the next such Task, naming the three; a fourth does not wake again", async () => {
    const f = setup([...THREE, NEXT]);
    const first = await f.pass([f.captain]);
    expect(first.wakes.map((w) => [w.to.level, w.from])).toEqual([
      ["captain", [id(1), id(2), id(3)]],
    ]);
    expect(f.orch()).toHaveLength(1);
    expect(f.orch()[0]).toContain(`draft --from ${id(1)},${id(2)},${id(3)}`);
    expect(f.orch()[0]).toContain(`--scope project --trial ${id(4)}`);
    expect(f.mate()).toEqual([]);
    f.set([...THREE, tile(4, "landings")]);
    expect((await f.pass([f.captain])).wakes).toEqual([]);
    expect(f.orch()).toHaveLength(1);
  });

  test("the wake is typed into the Captain's terminal", async () => {
    const f = setup([...THREE, NEXT]);
    await f.pass([f.captain]);
    const sent: string[] = [];
    await deliverStanding(
      {
        call: async (method: string, params: { text?: string }) => {
          // What a real idle agent shows: its empty prompt.
          if (method === "terminal.read")
            return {
              text: "──────────────────────\n❯ \n──────────────────────",
            };
          if (method === "terminal.send") sent.push(params.text ?? "");
          return { terminals: [f.captain], machines: [] };
        },
      } as never,
      f.fleetHome,
    );
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('one kind ("fleetview tile")');
  });

  test("with no Captain it goes to the First Mate, also when the Captain ends before reading it", async () => {
    const none = setup(THREE);
    expect((await none.pass()).wakes.map((w) => w.to.level)).toEqual([
      "orchestrator",
    ]);
    expect(none.mate()).toHaveLength(1);

    const gone = setup([...THREE, NEXT]);
    await gone.pass([gone.captain]);
    expect((await gone.pass()).wakes.map((w) => w.to.level)).toEqual([
      "orchestrator",
    ]);
    expect(gone.orch()).toEqual([]);
    expect(gone.mate()).toHaveLength(1);
  });

  test("a kind that has a template on trial or proven is not proposed", async () => {
    const f = setup([...THREE, NEXT]);
    saveTrial(f.root, id(4));
    expect((await f.pass()).wakes).toEqual([]);
  });

  test("watch pass --once prints the proposal", async () => {
    const f = setup([...THREE, NEXT]);
    const saved = process.env.FLEET_HOME;
    process.env.FLEET_HOME = f.fleetHome;
    const out: string[] = [];
    try {
      const code = await runWatchCommand(["pass", "--once"], {
        out: (l) => out.push(l),
        err: (l) => out.push(l),
        standingCore: async () => ({ terminals: [], machines: [] }),
      });
      expect(code).toBe(0);
    } finally {
      if (saved === undefined) delete process.env.FLEET_HOME;
      else process.env.FLEET_HOME = saved;
    }
    expect(out.join("\n")).toContain(
      `${f.name}: propose a template for "fleetview tile" (${id(1)}, ${id(2)}, ${id(3)}): wakes the Orchestrator`,
    );
    expect(out).not.toContain("no wake queued");
  });

  test("the running watcher proposes by itself", async () => {
    const f = setup(THREE);
    const stop = new AbortController();
    const end = setTimeout(() => stop.abort(), 20_000);
    await runWatcher({
      fleetHome: f.fleetHome,
      connect: null,
      pollMs: 20,
      repeatMs: 50,
      standingCore: async () => ({ terminals: [], machines: [] }),
      signal: stop.signal,
      onPass: () => {
        if (f.mate().length === 1) stop.abort();
      },
    });
    clearTimeout(end);
    expect(f.mate()).toHaveLength(1);
  });
});

describe("a trial template", () => {
  test("is normal only once its proving Task is accepted with it", () => {
    const at = (t: Task) => trialTask("tile-builder", id(4), plan([t]));
    expect(trialTask("tile-builder", undefined, undefined)).toBeUndefined();
    expect(trialTask("tile-builder", id(4), undefined)).toBe(id(4));
    expect(at({ ...NEXT, agent: "tile-builder" })).toBe(id(4));
    expect(at(tile(4, "landings"))).toBe(id(4));
    expect(at(tile(4, "landings", { agent: "tile-builder" }))).toBeUndefined();
  });

  test("shows in template list and is never suggested until then", async () => {
    const f = setup([...THREE, NEXT]);
    saveTrial(f.root, id(4));
    const suggested = () =>
      suggestableTemplates({ repoRoot: f.root, home: base }).map((t) => t.slug);
    const listed = async () =>
      (await template(f.root, ["list"])).out
        .split("\n")
        .find((l) => l.startsWith("tile-builder"));
    expect(await listed()).toContain(`TRIAL, proving on ${id(4)}`);
    const json = await template(f.root, ["list", "--json"]);
    expect(json.out).toContain(`"trial": "${id(4)}"`);
    expect(suggested()).not.toContain("tile-builder");

    f.set([...THREE, tile(4, "landings", { agent: "tile-builder" })]);
    expect(await listed()).not.toContain("TRIAL");
    expect(suggested()).toContain("tile-builder");
  });
});
