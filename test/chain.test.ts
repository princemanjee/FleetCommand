// Plan task P1.SS2.SH1.T7 (decision D18): the chain of command. The pure parts run on a plan held
// in memory; `fleetctl chain` runs against a throwaway repository with its own FLEET_HOME. The
// FleetView topology rows show each fleet's First Mate, so a First Mate on both machines shows twice.
// The same command on macOS and Windows: bun test test/chain.test.ts
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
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
import { pathToFileURL } from "node:url";
import {
  CHAIN_RANKS,
  chainOf,
  RANKS,
  rankForLevel,
  renderChain,
  scopedContext,
  superiorOf,
} from "../src/chain.ts";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import type { Plan, PlanItem } from "../src/plan-store.ts";
import { resetSharedStore } from "./herdr-mod-mock.ts";

const item = (
  id: string,
  level: PlanItem["level"],
  parent: string | null,
  title: string,
  extra: Partial<PlanItem> = {},
): PlanItem => ({
  id,
  level,
  parent,
  title,
  status: "todo",
  desc: "",
  ...extra,
});

const PLAN: Plan = {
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
    item("P1", "epic", null, "Command", { desc: "The epic's brief" }),
    item("P1.SS1", "feature", "P1", "Station one"),
    item("P1.SS1.SH1", "sprint", "P1.SS1", "Ship one"),
    item("P1.SS1.SH1.T1", "task", "P1.SS1.SH1", "First task", {
      desc: "Do the first thing in detail",
      ref: 1,
      priority: "normal",
      after: [],
    }),
    item("P1.SS1.SH1.T2", "task", "P1.SS1.SH1", "Second task", {
      ref: 2,
      priority: "normal",
      after: ["P1.SS1.SH1.T1"],
    }),
    item("P1.SS1.SH1.T1.TG1", "item", "P1.SS1.SH1.T1", "One work item"),
    item("P2", "epic", null, "Another Planet"),
  ],
} as unknown as Plan;

describe("the ranks", () => {
  test("the eight ranks under the Fleet Admiral are D31's, in order", () => {
    expect([...CHAIN_RANKS]).toEqual([
      "orchestrator",
      "director",
      "machine",
      "admiral",
      "commodore",
      "captain",
      "commander",
      "fighter",
    ]);
  });

  test("each rank reports one link up, the Orchestrator to the Fleet Admiral", () => {
    expect(CHAIN_RANKS.map((r) => superiorOf(r))).toEqual([
      null,
      "orchestrator",
      "director",
      "machine",
      "admiral",
      "commodore",
      "captain",
      "commander",
    ]);
    expect(RANKS.admiral.one).toContain("each Planet");
    expect(RANKS.commodore.one).toContain("each Space Station");
    expect(RANKS.captain.one).toContain("each Ship");
    expect(RANKS.machine.one).toContain("each fleet");
  });

  test("a level is held by its rank; a Space Station by its Commodore", () => {
    expect(rankForLevel("epic")).toBe("admiral");
    expect(rankForLevel("feature")).toBe("commodore");
    expect(rankForLevel("sprint")).toBe("captain");
    expect(rankForLevel("task")).toBe("commander");
    expect(rankForLevel("item")).toBe("fighter");
  });
});

describe("chainOf", () => {
  test("a Target's chain names every rank, the Commodore of its Space Station too", () => {
    const c = chainOf(PLAN, "P1.SS1.SH1.T1.TG1");
    expect(c.map((l) => [l.rank, l.item])).toEqual([
      ["orchestrator", null],
      ["director", null],
      ["machine", null],
      ["admiral", "P1"],
      ["commodore", "P1.SS1"],
      ["captain", "P1.SS1.SH1"],
      ["commander", "P1.SS1.SH1.T1"],
      ["fighter", "P1.SS1.SH1.T1.TG1"],
    ]);
  });

  test("a Planet's chain ends at its Admiral", () => {
    expect(chainOf(PLAN, "P2").map((l) => l.rank)).toEqual([
      "orchestrator",
      "director",
      "machine",
      "admiral",
    ]);
  });

  test("a Space Station's chain ends at its Commodore", () => {
    const c = chainOf(PLAN, "P1.SS1");
    expect(c.at(-1)?.rank).toBe("commodore");
    expect(c.at(-1)?.reportsTo).toBe("admiral");
  });

  test("an unknown item is refused", () => {
    expect(() => chainOf(PLAN, "P9")).toThrow();
  });
});

describe("scopedContext keeps each rank to its own scope", () => {
  test("the Admiral gets the epic's brief and its Ships, no Task", () => {
    const t = scopedContext(PLAN, "P1");
    expect(t).toContain("The epic's brief");
    expect(t).toContain("Ship P1.SS1.SH1  Ship one");
    expect(t).not.toContain("First task");
    expect(t).not.toContain("Another Planet");
  });

  test("the Commodore gets its Space Station and its Ships, no Task", () => {
    const plan: Plan = {
      ...PLAN,
      items: [
        ...PLAN.items.map((i) =>
          i.id === "P1.SS1" ? { ...i, desc: "What the station is for" } : i,
        ),
        item("P1.SS2", "feature", "P1", "Station two"),
        item("P1.SS2.SH1", "sprint", "P1.SS2", "Other ship"),
      ],
    };
    expect(scopedContext(plan, "P1.SS1")).toBe(
      "Space Station P1.SS1  Station one  [todo]\n  What the station is for\n  Ship P1.SS1.SH1  Ship one  [todo]\n",
    );
  });

  test("the Captain gets its Ship's Tasks and what they wait on, not their detail", () => {
    const t = scopedContext(PLAN, "P1.SS1.SH1");
    expect(t).toContain("Task P1.SS1.SH1.T1  First task");
    expect(t).toContain("after P1.SS1.SH1.T1");
    expect(t).not.toContain("Do the first thing in detail");
    expect(t).not.toContain("The epic's brief");
  });

  test("the Commander gets its one Task and its Targets", () => {
    const t = scopedContext(PLAN, "P1.SS1.SH1.T1");
    expect(t).toContain("Do the first thing in detail");
    expect(t).toContain("Target P1.SS1.SH1.T1.TG1");
    expect(t).not.toContain("Second task");
  });

  test("the Fighter gets its one Target alone", () => {
    const t = scopedContext(PLAN, "P1.SS1.SH1.T1.TG1");
    expect(t.trim()).toBe("Target P1.SS1.SH1.T1.TG1  One work item  [todo]");
  });

  test("the text is the same on every system", () => {
    expect(renderChain(PLAN, "P1.SS1.SH1.T2")).toBe(
      renderChain(PLAN, "P1.SS1.SH1.T2"),
    );
    expect(renderChain(PLAN, "P1.SS1.SH1.T2")).not.toContain("\r");
  });
});

describe("fleetctl chain", () => {
  let base: string;
  let repo: string;
  beforeAll(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-chain-")));
    repo = join(base, "repo");
    mkdirSync(repo);
    const git = (...a: string[]) => {
      const r = spawnSync("git", a, { cwd: repo, encoding: "utf8" });
      if (r.status !== 0) throw new Error(r.stderr);
    };
    git("init", "-q", "-b", "main");
    git("config", "user.email", "t@example.invalid");
    git("config", "user.name", "t");
    writeFileSync(join(repo, "a.txt"), "a\n");
    git("add", "a.txt");
    git("commit", "-q", "-m", "init");
    commission(repo);
    writeFileSync(
      join(repo, ".fleet", "ledger", "plan.json"),
      `${JSON.stringify(PLAN)}\n`,
    );
  });
  afterAll(() => rmSync(base, { recursive: true, force: true }));

  const run = async (args: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await main(
      ["chain", ...args],
      (l) => out.push(l),
      (l) => err.push(l),
    );
    return { code, out: out.join("\n"), err: err.join("\n") };
  };

  test("with no item it lists the ranks top to bottom", async () => {
    const r = await run([]);
    expect(r.code).toBe(0);
    const order = [
      "Fleet Admiral",
      "Orchestrator",
      "Director",
      "First Mate",
      "Admiral",
      "Commodore",
      "Captain",
      "Commander",
      "Fighter",
    ];
    const lines = r.out.split("\n");
    expect(lines.map((l) => l.trim().split(/[:(]/)[0]?.trim())).toEqual(order);
  });

  test("with a Task it names each link and the Commander's context", async () => {
    const r = await run(["P1.SS1.SH1.T1", "--repo", repo]);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.out).toContain("Admiral: P1  Command");
    expect(r.out).toContain("Commodore: P1.SS1  Station one");
    expect(r.out).toContain("Captain: P1.SS1.SH1  Ship one");
    expect(r.out).toContain("Commander: P1.SS1.SH1.T1  First task");
    expect(r.out).toContain("Do the first thing in detail");
  });

  test("--json gives the chain and the context", async () => {
    const r = await run(["P1.SS1.SH1", "--repo", repo, "--json"]);
    expect(r.code).toBe(0);
    const j = JSON.parse(r.out) as {
      chain: { rank: string }[];
      context: string;
    };
    expect(j.chain.at(-1)?.rank).toBe("captain");
    expect(j.context).toContain("Task P1.SS1.SH1.T2");
  });

  test("an unknown item fails with a reason", async () => {
    const r = await run(["P9", "--repo", repo]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("fleetctl chain:");
  });
});

describe("FleetView topology rows", () => {
  test("a First Mate on both machines shows under each fleet", async () => {
    resetSharedStore();
    // biome-ignore lint/suspicious/noExplicitAny: mod files are plain JavaScript
    const topo: any = await import(
      pathToFileURL(
        join(import.meta.dir, "..", "mods", "fleet-view", "topologyview.js"),
      ).href
    );
    const fleet = (name: string, local: boolean, mate: string | null) => ({
      name,
      local,
      reachable: true,
      first_mate:
        mate === null
          ? null
          : {
              address: mate,
              name: "first-mate",
              rank: "first-mate",
              state: "working",
              status: null,
            },
      spacedocks: [],
      counts: {
        spacedocks: 0,
        ships: 0,
        captains: 0,
        commanders: 0,
        fighters: 0,
      },
    });
    const rows = topo.topologyRows([
      fleet("local", true, "t1"),
      fleet("macstudio", false, "t9"),
      fleet("spare", false, null),
      { ...fleet("older", false, null), first_mate: undefined },
    ]) as { kind: string; text: string; fleet?: string; note?: string }[];
    const mates = rows.filter((r) => r.text.startsWith("First Mate"));
    // The Orchestrator heads the fleet it runs in, above that fleet's First Mate.
    const withTop = topo.topologyRows([
      {
        ...fleet("local", true, "t1"),
        orchestrator: {
          address: "t2",
          name: "orchestrator",
          rank: "orchestrator",
          state: "idle",
          status: null,
        },
      },
    ]) as { text: string }[];
    expect(withTop.map((r) => r.text).slice(0, 3)).toEqual([
      "This fleet",
      "Orchestrator orchestrator",
      "First Mate first-mate",
    ]);
    expect(mates.map((r) => [r.kind, r.fleet ?? null, r.note])).toEqual([
      ["agent", "local", "working"],
      ["agent", "macstudio", "working"],
      ["mate", null, "none running"],
      ["mate", null, "not reported (that fleet's fleetctl is older)"],
    ]);
  });
});
