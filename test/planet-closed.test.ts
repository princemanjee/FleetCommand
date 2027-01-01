// Task P32.SS1.SH2.T6: a Planet can be closed for new Tasks, and its page says how much it has grown.
// The same command on macOS and Windows: bun test test/planet-closed.test.ts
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
import { pathToFileURL } from "node:url";
import { commission } from "../src/commission.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import { foldPlan } from "../src/plan-fold.ts";
import { findItem, requirePlan, updatePlan } from "../src/plan-store.ts";
import { runRetroCommand } from "../src/retro-cli.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-closed-")));
process.env.FLEET_HOME = join(base, "home");
afterAll(() => rmSync(base, { recursive: true, force: true }));

async function run(repo: string, group: "plan" | "task", ...args: string[]) {
  return runAs(undefined, repo, group, ...args);
}

/** As {@link run}, from a terminal with the role `role`; undefined is the owner's own. */
async function runAs(
  role: string | undefined,
  repo: string,
  group: "plan" | "task",
  ...args: string[]
) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runPlanCommand(group, [...args, "--root", repo], {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    callerRole: async () => role,
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

async function ok(repo: string, group: "plan" | "task", ...args: string[]) {
  const r = await run(repo, group, ...args);
  if (r.code !== 0) throw new Error(`${args.join(" ")}: ${r.err}`);
  return r.out;
}

let n = 0;
/** Three Planets P1, P2, P3, each with a Space Station and a Ship. */
async function project() {
  const repo = join(base, `repo${n++}`);
  mkdirSync(repo);
  spawnSync("git", ["init", "-q"], { cwd: repo });
  commission(repo);
  await ok(repo, "plan", "init");
  for (const p of ["P1", "P2", "P3"]) {
    const add = (level: string, title: string, ...more: string[]) =>
      ok(repo, "plan", "add", "--level", level, "--title", title, ...more);
    await add("epic", `Planet ${p}`);
    await add("feature", "Station", "--parent", p);
    await add("sprint", "Ship", "--parent", `${p}.SS1`);
  }
  return repo;
}

const addTask = (repo: string, ship: string, ...more: string[]) =>
  run(repo, "task", "add", "--title", "A find", "--parent", ship, ...more);

describe("a closed Planet", () => {
  test("task add under it is refused and names the next Planet", async () => {
    const repo = await project();
    await ok(repo, "plan", "set", "P1", "--closed", "P2");
    const r = await addTask(repo, "P1.SS1.SH1");
    expect(r.code).not.toBe(0);
    expect(r.err).toContain("P1 is closed for new Tasks");
    expect(r.err).toContain("P2 (Planet P2)");
    expect(requirePlan(repo).items.some((i) => i.level === "task")).toBe(false);
    // `plan add --level task` is held to it too, and the next Planet takes the find.
    const p = await run(
      repo,
      "plan",
      "add",
      "--level",
      "task",
      "--title",
      "x",
      "--parent",
      "P1.SS1.SH1",
    );
    expect(p.err).toContain("P1 is closed for new Tasks");
    expect((await addTask(repo, "P2.SS1.SH1")).code).toBe(0);
  });

  test("a crash, a lost message and an approval in the owner's name still go in", async () => {
    const repo = await project();
    await ok(repo, "plan", "set", "P1", "--closed", "P2");
    for (const why of ["crash", "lost-message", "owner-approval"]) {
      const r = await addTask(repo, "P1.SS1.SH1", "--exception", why);
      expect(r.err).toBe("");
      const id = /added (\S+)/.exec(r.out)?.[1] as string;
      expect(findItem(requirePlan(repo), id).detail?.closed_exception).toBe(
        why,
      );
    }
    const bad = await addTask(repo, "P1.SS1.SH1", "--exception", "typo");
    expect(bad.code).not.toBe(0);
  });

  test("only the owner and the supervisor put a Task in with --exception", async () => {
    const repo = await project();
    await ok(repo, "plan", "set", "P1", "--closed", "P2");
    const args = ["--title", "A find", "--parent", "P1.SS1.SH1"];
    for (const role of ["commander", "fighter", "captain"]) {
      const r = await runAs(
        role,
        repo,
        "task",
        "add",
        ...args,
        "--exception",
        "crash",
      );
      expect(r.code).not.toBe(0);
      expect(r.err).toContain("only the owner or the supervisor");
    }
    const p = await runAs(
      "commander",
      repo,
      "plan",
      "add",
      "--level",
      "task",
      ...args,
      "--exception",
      "crash",
    );
    expect(p.err).toContain("only the owner or the supervisor");
    expect(requirePlan(repo).items.some((i) => i.level === "task")).toBe(false);
    for (const role of [undefined, "first-mate", "orchestrator"]) {
      const r = await runAs(
        role,
        repo,
        "task",
        "add",
        ...args,
        "--exception",
        "crash",
      );
      expect(r.err).toBe("");
    }
  });

  test("a Task from another machine comes in, and its notes say it is an exception", async () => {
    const repo = await project();
    await ok(repo, "plan", "set", "P1", "--closed", "P2");
    const home = requirePlan(repo);
    const task = (id: string, parent: string, title: string, ref: number) => ({
      ref,
      after: [],
      id,
      level: "task" as const,
      parent,
      title,
      status: "backlog" as const,
      desc: "",
    });
    const other = {
      ...home,
      items: [
        ...home.items,
        task("P1.SS1.SH1.T1", "P1.SS1.SH1", "Found over there", 1),
        task("P2.SS1.SH1.T1", "P2.SS1.SH1", "In an open Planet", 2),
      ],
    };
    const o = { from: "pc", machine: "mac", now: "2026-12-31T12:00:00.000Z" };
    const r = foldPlan(home, other, o);
    const got = findItem(r.plan, "P1.SS1.SH1.T1");
    expect(got.detail?.closed_exception).toBe("other-machine");
    expect(got.notes).toHaveLength(1);
    expect(got.notes?.[0]?.text).toContain("Exception: pc put this Task");
    expect(got.notes?.[0]?.text).toContain("P1 is closed for new Tasks");
    expect(findItem(r.plan, "P2.SS1.SH1.T1").notes).toBeUndefined();
    // Folded again, it is not said twice.
    const again = foldPlan(r.plan, other, o);
    expect(findItem(again.plan, "P1.SS1.SH1.T1").notes).toHaveLength(1);
    // Through the command, where the folded plan is checked and saved.
    const file = join(base, "other.json");
    writeFileSync(file, JSON.stringify(other));
    await ok(repo, "plan", "fold", file, "--from", "pc");
    expect(await ok(repo, "plan", "show", "P1.SS1.SH1.T1")).toContain(
      "Exception: pc put this Task",
    );
  });

  test("a retro's proposal under it goes to the next Planet, and says so", async () => {
    const repo = await project();
    await addTask(repo, "P1.SS1.SH1");
    await updatePlan(repo, {}, (current) => {
      const plan = current as NonNullable<typeof current>;
      const retro = {
        state: "written",
        proposals: {
          last: 2,
          list: [
            { n: 1, text: "Check the lock first" },
            { n: 2, text: "Name the file in the error" },
          ],
        },
      };
      const items = plan.items.map((i) =>
        i.id === "P1.SS1.SH1.T1"
          ? {
              ...i,
              detail: { ...i.detail, retro: JSON.stringify(retro) },
              detail_sources: {
                ...i.detail_sources,
                retro: "recorded" as const,
              },
            }
          : i,
      );
      return { plan: { ...plan, items }, result: undefined };
    });
    await ok(repo, "plan", "set", "P1", "--closed", "P2");
    const make = async (number: string) => {
      const out: string[] = [];
      const err: string[] = [];
      const code = await runRetroCommand(
        ["make", "P1.SS1.SH1.T1", number, "--root", repo],
        {
          out: (l) => out.push(l),
          err: (l) => err.push(l),
          callerRole: async () => "first-mate",
        },
      );
      return { code, out: out.join("\n"), err: err.join("\n") };
    };
    const r = await make("1");
    expect(r.err).toBe("");
    expect(r.out).toContain("is Task P2.SS1.SH1.T1 now");
    expect(r.out).toContain("P1 is closed for new Tasks, so it went to P2");
    expect(findItem(requirePlan(repo), "P2.SS1.SH1.T1").title).toBe(
      "Check the lock first",
    );
    // With no open Ship in the next Planet there is nowhere to put it: said, and nothing is made.
    await ok(repo, "plan", "set", "P2.SS1.SH1", "--status", "done");
    const none = await make("2");
    expect(none.code).not.toBe(0);
    expect(none.err).toContain("P2 has no open Ship");
    expect(
      requirePlan(repo).items.filter((i) => i.level === "task"),
    ).toHaveLength(2);
  });

  test("another write that makes a Task under it is refused; an edit and a decision are not", async () => {
    const repo = await project();
    await addTask(repo, "P1.SS1.SH1");
    await ok(repo, "plan", "set", "P1", "--closed", "P2");
    const put = (id: string, more: object) =>
      updatePlan(repo, {}, (current) => {
        const plan = current as NonNullable<typeof current>;
        const like = findItem(plan, "P1.SS1.SH1.T1");
        return {
          plan: { ...plan, items: [...plan.items, { ...like, id, ...more }] },
          result: undefined,
        };
      });
    await expect(put("P1.SS1.SH1.T2", { ref: 2 })).rejects.toThrow(
      "P1 is closed for new Tasks",
    );
    await put("P1.SS1.SH1.T1.D1", {
      ref: 3,
      hold: {
        origin: "P1.SS1.SH1.T1",
        prompt: "Which?",
        options: ["a", "b"],
        reasons: "a",
        state: "open",
      },
    });
    await ok(repo, "task", "set", "P1.SS1.SH1.T1", "--title", "Still editable");
  });

  test("the switch turns off again, and names only an open Planet", async () => {
    const repo = await project();
    const bad = async (id: string, next: string) =>
      (await run(repo, "plan", "set", id, "--closed", next)).err;
    expect(await bad("P1", "P1")).toContain("another Planet");
    expect(await bad("P1", "P9")).toContain("P9");
    expect(await bad("P1", "P2.SS1")).toContain("not a Planet");
    expect(await bad("P1.SS1", "P2")).toContain("only a Planet");
    await ok(repo, "plan", "set", "P1", "--closed", "P2");
    expect(await bad("P3", "P1")).toContain("closed itself");
    expect(await ok(repo, "plan", "show", "P1")).toContain(
      "closed for new Tasks: they go to P2",
    );
    // The next one closed later: the refusal names the open one after it.
    await ok(repo, "plan", "set", "P2", "--closed", "P3");
    expect((await addTask(repo, "P1.SS1.SH1")).err).toContain("P3 (Planet P3)");
    await ok(repo, "plan", "set", "P1", "--closed", "none");
    expect((await addTask(repo, "P1.SS1.SH1")).code).toBe(0);
  });

  test("a finished Planet that gets a new Task is not closed by itself", async () => {
    const repo = await project();
    await ok(repo, "plan", "set", "P1", "--status", "done");
    expect(await ok(repo, "plan", "show", "P1")).toContain("status: done");
    expect((await addTask(repo, "P1.SS1.SH1")).code).toBe(0);
    const planet = findItem(requirePlan(repo), "P1");
    expect(planet.detail?.closed_next).toBeUndefined();
  });
});

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;

describe("the Planet's page", () => {
  const words = (el: Any): string =>
    typeof el === "string"
      ? el
      : Array.isArray(el)
        ? el.map(words).join("\n")
        : (el?.__ops ?? [])
            .filter(([n]: Any) => n === "child" || n === "children")
            .map(([, a]: Any) => words(a[0]))
            .join("\n");

  test("shows the tasks it started with and has now, and that it is closed", async () => {
    const mock: Any = await import("./herdr-mod-mock.ts");
    const view: Any = await import(
      pathToFileURL(
        join(import.meta.dir, "..", "mods", "fleet-view", "planview.js"),
      ).href
    );
    const task = (n: number, created: string, started?: string) => ({
      id: `T${n}`,
      level: "task",
      parent: "S1",
      title: `Task ${n}`,
      status: started ? "doing" : "todo",
      created,
      started,
    });
    const items = [
      {
        id: "P1",
        level: "epic",
        title: "Planet",
        detail: { closed_next: "P2" },
      },
      { id: "F1", level: "feature", parent: "P1", title: "Station" },
      { id: "S1", level: "sprint", parent: "F1", title: "Ship" },
      task(1, "2026-12-01T00:00:00Z", "2026-12-02T00:00:00Z"),
      task(2, "2026-12-01T00:00:00Z"),
      task(3, "2026-12-03T00:00:00Z"),
    ];
    const cx: Any = {
      notify() {},
      timer: { after() {} },
      spawn: (f: Any) => f(cx),
    };
    const t = new Proxy({}, { get: () => "#000000" });
    const p = { slug: "local:G", name: "G", path: "/g", planItems: items };
    const host: Any = {};
    mock.setExecHandler(async () => ({ code: 0, stdout: "[]", stderr: "" }));
    view.planTab(host, t, p, cx);
    await new Promise((r) => setTimeout(r, 60));
    host.planStates["local:G"].sel = "P1";
    mock.setRecordElements(true);
    try {
      const page = words(view.planTab(host, t, p, cx));
      expect(page).toContain("Started with 2 tasks, now 3");
      expect(page).toContain("Closed for new tasks: they go to P2");
    } finally {
      mock.setRecordElements(false);
    }
  });
});
