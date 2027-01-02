// `fleetctl window check --live`: what a page shows is held against what fleetctl says. Everything here is made up: a
// stand-in window and made-up facts, never the real fleet.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asker } from "../dev/window-check-live.ts";
// @ts-expect-error plain JS module of the FleetView mod
import { proofWindowRefusal } from "../mods/fleet-view/livestore.js";
import type { Part } from "../src/window-check.ts";
import {
  type Compare,
  comparesFor,
  factsFor,
  type LiveFacts,
  type LivePage,
  readAllowed,
  runLive,
  windowTree,
} from "../src/window-check-live.ts";
import { pagesFor } from "../src/window-check-pages.ts";

const view = (...words: string[]): Part[] => [
  { part: "view projects", words, drawing: false },
];

const COUNT: Compare = {
  what: "projects in the header",
  find: /^(\d+) projects$/,
  fact: "projects",
};

const page = (compares: Compare[], id = "projects"): LivePage => ({
  id,
  title: "Projects",
  compares,
});

/** `shows` and `says` are asked once per reading: the last of each stays. */
async function run(pages: LivePage[], shows: Part[][], says: LiveFacts[]) {
  const lines: string[] = [];
  let s = 0;
  let f = 0;
  const code = await runLive({
    pages,
    read: async () => shows[Math.min(s++, shows.length - 1)] as Part[],
    facts: async () => says[Math.min(f++, says.length - 1)] ?? {},
    out: (l) => lines.push(l),
  });
  return { code, text: lines.join("\n") };
}

describe("the live window check", () => {
  test("a page that shows 3 where fleetctl says 15 ends red and names the page and both values", async () => {
    const r = await run(
      [page([COUNT])],
      [view("3 projects")],
      [{ projects: 15 }],
    );
    expect(r.code).toBe(1);
    expect(r.text).toContain("RED  projects (Projects)");
    expect(r.text).toContain(
      "differs: projects in the header: the page shows 3, fleetctl says 15",
    );
  });

  test("equal values end green", async () => {
    const r = await run(
      [page([COUNT])],
      [view("15 projects")],
      [{ projects: 15 }],
    );
    expect(r.code).toBe(0);
    expect(r.text).toContain("GREEN  projects (Projects)");
    expect(r.text).toContain(
      "same: projects in the header: the page shows 15, fleetctl says 15",
    );
  });

  test("a page with nothing compared is not proven, never passed", async () => {
    const r = await run([page([], "topology")], [view("x")], [{}]);
    expect(r.code).toBe(1);
    expect(r.text).toContain("NOT PROVEN  topology");
    expect(r.text).toContain("nothing was compared");
  });

  test("a number the page does not show, or fleetctl does not say, is not proven", async () => {
    const unshown = await run(
      [page([COUNT])],
      [view("loading")],
      [{ projects: 15 }],
    );
    expect(unshown.code).toBe(1);
    expect(unshown.text).toContain("NOT PROVEN  projects");
    expect(unshown.text).toContain("the page shows no such value");
    const unsaid = await run([page([COUNT])], [view("15 projects")], [{}]);
    expect(unsaid.code).toBe(1);
    expect(unsaid.text).toContain("fleetctl gave no answer");
  });

  test("a value that changed while it was read is read again before it counts", async () => {
    const r = await run(
      [page([COUNT])],
      [view("3 projects"), view("4 projects")],
      [{ projects: 4 }],
    );
    expect(r.code).toBe(0);
    expect(r.text).toContain("the page shows 4, fleetctl says 4");
  });

  test("a number under a tile's label is the one compared", async () => {
    const tile: Compare = {
      what: "Machines",
      under: "Machines",
      find: /^(\d+)$/,
      fact: "machines",
    };
    const r = await run(
      [page([tile])],
      [view("9", "Machines", "2")],
      [{ machines: 9 }],
    );
    expect(r.code).toBe(1);
    expect(r.text).toContain("the page shows 2, fleetctl says 9");
  });

  test("a name fleetctl lists and the page does not show is a difference", async () => {
    const names: Compare = {
      what: "spacedock names",
      fact: "spacedocks",
      names: true,
    };
    const r = await run(
      [page([names])],
      [view("alpha", "Beta · 2 tasks")],
      [{ spacedocks: ["alpha", "beta", "gamma"] }],
    );
    expect(r.code).toBe(1);
    expect(r.text).toContain(
      "the page shows 2 of 3, fleetctl says 3; not on the page: gamma",
    );
  });

  test("a name not found on a long page is not proven, never a difference", async () => {
    const long: Compare = {
      what: "spacedock names",
      fact: "spacedocks",
      names: true,
      long: true,
    };
    const r = await run(
      [page([long])],
      [view("alpha")],
      [{ spacedocks: ["alpha", "beta"] }],
    );
    expect(r.code).toBe(1);
    expect(r.text).toContain("NOT PROVEN  projects");
    expect(r.text).not.toContain("differs");
  });

  test("a name inside a longer name does not count as shown", async () => {
    const names: Compare = { what: "machines", fact: "machines", names: true };
    const r = await run(
      [page([names])],
      [view("pc-link")],
      [{ machines: ["pc"] }],
    );
    expect(r.code).toBe(1);
  });

  test('"nothing here" is right only when fleetctl lists nothing', async () => {
    const none: Compare = { what: "pull requests", fact: "prs", none: /^No / };
    const ok = await run([page([none])], [view("No open ones")], [{ prs: 0 }]);
    expect(ok.code).toBe(0);
    const bad = await run([page([none])], [view("No open ones")], [{ prs: 2 }]);
    expect(bad.code).toBe(1);
    expect(bad.text).toContain("says there are none, fleetctl says 2");
  });

  test("the plan's line is read with today's word for a Task and the old one", async () => {
    for (const word of ["Missions", "Tasks"]) {
      const r = await run(
        [page(comparesFor("project-epics"))],
        [view(`1 Planets · 2 Space Stations · 3 Ships · 4 ${word}`)],
        [{ planets: 1, stations: 2, ships: 3, tasks: 4 }],
      );
      expect(r.code).toBe(0);
    }
  });

  test("the machines header is read with a degraded machine said after it", async () => {
    const working = comparesFor("machines").filter((c) => c.fact === "working");
    const r = await run(
      [page(working)],
      [view("9 machines · 8 online · 1 agent working · 1 degraded")],
      [{ working: 1 }],
    );
    expect(r.code).toBe(0);
  });

  // Task P32.SS1.SH2.T51: one wrong number of the line, and one wrong or missing model, are each red.
  test("a wrong number in the line of agents, and a model the page does not show, are red", async () => {
    const compares = comparesFor("project-agents");
    const shown = (waiting: number, model: string[]) => [
      view(
        `3 working · ${waiting} waiting for orders · 10 finished · 8 asleep`,
        "cmd-a",
        "Mac",
        "Claude Code",
        ...model,
      ),
    ];
    const says = [
      {
        shopWorking: 3,
        shopWaiting: 2,
        shopFinished: 10,
        shopAsleep: 8,
        shopModels: ["cmd-a\tclaude-opus-5-5"],
      },
    ];
    const heading = page(
      compares.filter((c) => c.in === undefined),
      "project-agents",
    );
    const right = await run([heading], shown(2, ["Opus 5.5"]), says);
    expect(right.code).toBe(0);
    const wrong = await run([heading], shown(1, []), says);
    expect(wrong.text).toContain(
      "differs: waiting agents in the heading: the page shows 1, fleetctl says 2",
    );
    expect(wrong.text).toContain("differs: models of the agents");
  });

  test("asleep is every machine's, without those whose Task is done", async () => {
    const row = (name: string, task_status: string) => ({
      name,
      state: "asleep",
      task_status,
    });
    const ask = async (a: string[]) => {
      const said = a.join(" ");
      if (said === "sector ls")
        return { machines: [{ name: "pc", state: "connected" }] };
      if (said === "agent ls") return [row("a", "doing")];
      if (said === "agent ls --fleet pc")
        return [row("b", "doing"), row("c", "done")];
      return undefined;
    };
    expect(await factsFor(["asleep"], ask, {})).toEqual({ asleep: 2 });
  });

  test("no page at all is not a pass", async () => {
    expect((await run([], [view()], [{}])).code).toBe(1);
  });
});

describe("what fleetctl is asked", () => {
  const ask = async (a: string[]) => {
    const said = a.join(" ");
    if (said === "spacedock ls")
      return [
        { name: "one", path: "/x/one" },
        { name: "two", path: "/x/two" },
      ];
    if (said === "hold list --root /x/one") return [{}, {}];
    if (said === "hold list --root /x/two") return [{}, {}, {}];
    if (said === "sector ls")
      return {
        machines: [{ name: "pc", state: "connected" }],
        members: [{ name: "pc" }, { name: "mac" }],
      };
    if (said === "plan list --root /x/one")
      return [
        { id: "P1.T1", level: "task", status: "backlog" },
        { id: "P1.T1.D1", level: "task", status: "backlog" },
      ];
    if (said === "plan list --root /x/two") return [];
    if (said === "spacedock ls --fleet pc") return [];
    return undefined;
  };

  test("decisions are every spacedock's, and this machine is counted", async () => {
    expect(await factsFor(["decisions", "machines"], ask, {})).toEqual({
      decisions: 5,
      machines: 2,
    });
  });

  test("a decision's row is no Task", async () => {
    expect((await factsFor(["backlog"], ask, {})).backlog).toBe(1);
  });

  // Task P32.SS1.SH2.T51: the Dashboard counts every machine's projects, so the facts do too.
  test("open Tasks are every machine's, each once, done where a copy is done", async () => {
    const task = (id: string, status: string) => ({
      id,
      title: id,
      level: "task",
      status,
    });
    const said = new Map<string, unknown>([
      ["sector ls", { machines: [{ name: "pc", state: "connected" }] }],
      ["spacedock ls", [{ name: "one", path: "/x/one" }]],
      [
        "spacedock ls --fleet pc",
        [
          { name: "one", path: "W:/one" },
          { name: "far", path: "W:/far" },
        ],
      ],
      ["plan list --root /x/one", [task("T1", "todo"), task("T2", "todo")]],
      [
        "plan list --root W:/one --fleet pc",
        [task("T1", "blocked"), task("T2", "done")],
      ],
      ["plan list --root W:/far --fleet pc", [task("T1", "blocked")]],
    ]);
    const ask = async (a: string[]) => said.get(a.join(" "));
    expect(await factsFor(["open", "blocked", "copies"], ask, {})).toEqual({
      open: 2,
      blocked: 1,
      copies: 3,
    });
  });

  test("another machine's plan too big to send is left out only where the project was read", async () => {
    const cut = (name: string) => async (a: string[]) => {
      const said = a.join(" ");
      if (said === "sector ls")
        return { machines: [{ name: "pc", state: "connected" }] };
      if (said === "spacedock ls") return [{ name: "one", path: "/x/one" }];
      if (said === "spacedock ls --fleet pc") return [{ name, path: "W:/p" }];
      if (said === "plan list --root /x/one")
        return [{ id: "T1", level: "task", status: "todo" }];
      throw new Error("the answer was cut off at the size limit");
    };
    expect(await factsFor(["open"], cut("one"), {})).toEqual({ open: 1 });
    expect(await factsFor(["open"], cut("far"), {})).toEqual({
      open: { noAnswer: "far: the answer was cut off at the size limit" },
    });
  });

  test("the shop's Done leaves duplicates out, and its agents hold the fleet's own", async () => {
    const ask = async (a: string[]) => {
      const said = a.join(" ");
      if (said === "agent ls")
        return [{ name: "first-mate", state: "idle", status: "done" }];
      return [
        { id: "T1", level: "task", status: "done" },
        {
          id: "T2",
          level: "task",
          status: "done",
          accepted: { words: "Closed as a word-for-word duplicate of T1" },
        },
      ];
    };
    const shop = { name: "FleetCommand", path: "/x/fc" };
    expect(await factsFor(["shopDone", "shopWaiting"], ask, { shop })).toEqual({
      shopDone: 1,
      shopWaiting: 1,
    });
  });

  // A window kept in a temporary folder never signs in to the live store: its pages are not the owner's.
  test("the check's window may sign in to the live store, and its socket's path is short enough", () => {
    const real = { host: "100.64.0.1" };
    const tree = windowTree("/Users/someone", 123456);
    expect(proofWindowRefusal(join(tree, "app"), real)).toBeNull();
    expect(Buffer.byteLength(join(tree, "app", "herdr-app.sock"))).toBeLessThan(
      104,
    );
  });

  // The side list's numbers, and a status bar that also says how many machines are degraded.
  test("the side list is compared, and machines online are read before '2 degraded'", async () => {
    const status = comparesFor("dashboard").filter(
      (c) => c.what === "machines online in the status bar",
    );
    const r = await run(
      [page(status)],
      [
        [
          {
            part: "status",
            words: ["9/11 online · 2 degraded"],
            drawing: false,
          },
        ],
      ],
      [{ online: 9 }],
    );
    expect(r.code).toBe(0);
    const side = comparesFor("project-agents").filter((c) =>
      /side list|crew list/.test(c.what),
    );
    const wrong = await run(
      [page(side)],
      [
        [
          { part: "sidebar", words: ["Agents", "4"], drawing: false },
          { part: "lcars-side", words: ["CREW 05 WORKING"], drawing: false },
        ],
      ],
      [{ shopWorking: 3, working: 5 }],
    );
    expect(wrong.text).toContain(
      "differs: working agents in the side list: the page shows 4, fleetctl says 3",
    );
    expect(wrong.text).toContain(
      "same: working agents in the crew list: the page shows 05, fleetctl says 5",
    );
  });

  test("a command that does not answer leaves its value out", async () => {
    expect((await factsFor(["secrets"], ask, {})).secrets).toBeUndefined();
  });

  test("every page's comparison names a value that can be asked", async () => {
    for (const p of pagesFor({ shop: "s", here: "h" }))
      for (const c of comparesFor(p.id)) {
        const facts = await factsFor([c.fact], async () => [], {});
        expect(Object.keys(facts)).toEqual([c.fact]);
      }
  });
});

describe("a project that has no plan, and one that fails", () => {
  /** The real fleetctl, asked as the check asks it, in a folder that holds a git repository and no plan. */
  const real = async () => {
    const tree = mkdtempSync(join(tmpdir(), "wcl-noplan-"));
    spawnSync("git", ["init", "-q", tree]);
    return {
      tree,
      ask: asker({ ...process.env, FLEET_HOME: join(tree, "fleet") }),
    };
  };
  const two =
    (other: () => Promise<unknown>, noPlan: () => Promise<unknown>) =>
    async (a: string[]) => {
      const said = a.join(" ");
      if (said === "spacedock ls")
        return [
          { name: "bare", path: "/x/bare" },
          { name: "other", path: "/x/other" },
        ];
      if (said === "sector ls") return { machines: [] };
      return said.endsWith("/x/bare") ? noPlan() : other();
    };
  const planned = async () => [{ id: "P1.T1", level: "task", status: "todo" }];

  test("a project without a plan counts as no tasks", async () => {
    const { tree, ask } = await real();
    try {
      const noPlan = () => ask(["plan", "list", "--root", tree]);
      await expect(noPlan()).rejects.toThrow("no plan in this repository yet");
      expect(await factsFor(["open"], two(planned, noPlan), {})).toEqual({
        open: 1,
      });
    } finally {
      rmSync(tree, { recursive: true, force: true });
    }
  });

  test("any other failure is no answer, and names the project and why", async () => {
    const broken = async () => {
      throw new Error("fleetctl plan: plan.json is not JSON");
    };
    const r = await run(
      [page([{ what: "Open tasks", fact: "open", find: /^(\d+)$/ }])],
      [view("1")],
      [await factsFor(["open"], two(broken, planned), {})],
    );
    expect(r.code).toBe(1);
    expect(r.text).toContain(
      "unproven: Open tasks: fleetctl gave no answer: other: fleetctl plan: plan.json is not JSON",
    );
  });
});

describe("what the hidden window may run", () => {
  test("reads go through, on this machine or another", () => {
    for (const a of [
      ["agent", "ls", "--json"],
      ["--fleet", "pc", "plan", "list"],
      ["screen", "fleet", "--json"],
      ["secret", "get", "livestore-window"],
      ["usage", "--json"],
    ])
      expect(readAllowed(a)).toBe(true);
  });

  test("everything that writes, and every other secret, is refused", () => {
    for (const a of [
      ["plan", "set", "P1", "--status", "done"],
      ["hold", "answer", "h1"],
      ["secret", "get", "github"],
      ["screen", "live-save", "a", "b"],
      ["agent", "set", "x"],
      ["limits", "set", "claude"],
      ["mailbox", "mark", "--read", "all"],
      ["agent", "template", "new", "x"],
      ["--fleet", "pc", "say", "all", "hi"],
      [],
    ])
      expect(readAllowed(a)).toBe(false);
  });

  // A command named by one word has writes among its further words and options.
  test("the writes of a one-word command are refused", () => {
    for (const a of [
      ["sandbox", "off"],
      ["sandbox", "on"],
      ["sandbox", "setup", "--apply"],
      ["sandbox", "exec"],
      ["sandbox", "--json", "off"],
      ["shipslog", "send", "first-mate", "hi"],
      ["shipslog", "--root", "/x", "send", "first-mate", "hi"],
      ["status", "--write"],
      ["status", "--json", "--write"],
      ["spend", "--period", "history", "--refresh"],
      ["usage", "--json", "backfill"],
      ["waste", "add"],
      ["shipslog", "--fleet", "pc", "send", "first-mate", "hi"],
      ["sandbox", "--fleet", "pc", "on"],
      ["project", "proposal", "approve", "/x"],
    ])
      expect({ a, allowed: readAllowed(a) }).toEqual({ a, allowed: false });
  });

  test("the reads of a one-word command go through", () => {
    for (const a of [
      ["sandbox"],
      ["sandbox", "--json"],
      ["shipslog", "--json", "--all"],
      ["shipslog", "--root", "/x", "--json"],
      ["status", "--json"],
      ["bearings", "--json"],
      ["board", "--root", "/x", "--json"],
      ["topology", "--json", "--local"],
      ["spend", "panel", "--json"],
      ["spend", "--period", "history", "--json"],
      ["--fleet", "pc", "bearings", "--json"],
      ["stats", "--fleet", "pc"],
      ["project", "proposal", "show", "/x", "--json"],
    ])
      expect({ a, allowed: readAllowed(a) }).toEqual({ a, allowed: true });
  });
});
