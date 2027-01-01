// A project run is recorded step by step and can go on (spec part 5.2). The commands are called as
// `fleetctl` calls them, against a throwaway fleet home and a throwaway project folder.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { main } from "../src/cli.ts";
import { defineWorkflow, type RunStep, startRun } from "../src/project-runs.ts";

const repo = join(import.meta.dir, "..");
let root: string;
let home: string;
let project: string;
let before: string | undefined;
/** How often each step of the sample run ran. */
let ran: Record<string, number>;
let secondStepPasses: boolean;

beforeEach(() => {
  before = process.env.FLEET_HOME;
  root = mkdtempSync(join(tmpdir(), "fleetctl-runs-"));
  home = join(root, "home");
  project = join(root, "demo");
  mkdirSync(project, { recursive: true });
  process.env.FLEET_HOME = home;
  ran = {};
  secondStepPasses = false;
  const count = (name: string) => {
    ran[name] = (ran[name] ?? 0) + 1;
  };
  defineWorkflow("sample", [
    {
      name: "folder",
      run: () => {
        count("folder");
        return "folder made";
      },
    },
    {
      name: "push",
      run: () => {
        count("push");
        if (!secondStepPasses) throw new Error("no network\nfor the push");
        return "pushed";
      },
    },
    {
      name: "register",
      run: () => {
        count("register");
        return "registered";
      },
    },
  ]);
});

afterEach(() => {
  process.env.FLEET_HOME = before;
  rmSync(root, { recursive: true, force: true });
});

const start = () =>
  startRun({ workflow: "sample", project: "demo", projectPath: project });

async function fleetctl(...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(
    ["project", ...args],
    (l) => out.push(l),
    (l) => err.push(l),
  );
  return { code, out: out.join("\n"), err: err.join("\n") };
}

/** The line of the plain listing for step `n`. */
const line = (listing: string, n: number) =>
  listing.split("\n").find((l) => l.startsWith(`  ${n}. `)) ?? "";

describe("project runs", () => {
  test("a run whose second step fails shows done, stopped with its reason, and waiting", async () => {
    const run = await start();

    const r = await fleetctl("runs");

    expect(r.code).toBe(0);
    expect(r.out).toContain(`${run.id}  sample  demo  stopped`);
    expect(line(r.out, 1)).toMatch(/folder +done .*folder made/);
    expect(line(r.out, 2)).toMatch(/push +stopped .*no network for the push/);
    expect(line(r.out, 3)).toMatch(/register +waiting$/);
    expect(ran).toEqual({ folder: 1, push: 1 });
  });

  test("go-on starts at the first step not done and runs no finished step again", async () => {
    const run = await start();
    secondStepPasses = true;

    const r = await fleetctl("go-on", run.id);

    expect(r.code).toBe(0);
    expect(ran).toEqual({ folder: 1, push: 2, register: 1 });
    expect(line(r.out, 2)).toMatch(/push +done .*pushed/);
    expect(line(r.out, 3)).toMatch(/register +done .*registered/);

    // Going on with a finished run does nothing.
    expect((await fleetctl("go-on", run.id)).code).toBe(0);
    expect(ran).toEqual({ folder: 1, push: 2, register: 1 });
  });

  test("go-on that stops again says why and fails", async () => {
    const run = await start();

    const r = await fleetctl("go-on", run.id);

    expect(r.code).toBe(1);
    expect(line(r.out, 2)).toContain("no network for the push");
    expect(ran).toEqual({ folder: 1, push: 2 });
  });

  test("who asked is not known unless an agent or the caller says", async () => {
    const agent = process.env.FLEET_AGENT;
    try {
      delete process.env.FLEET_AGENT;
      expect((await start()).askedBy).toBe("not known");
      const named = await startRun({
        workflow: "sample",
        project: "demo",
        projectPath: project,
        askedBy: "owner",
      });
      expect(named.askedBy).toBe("owner");
      process.env.FLEET_AGENT = "cmd-demo";
      expect((await start()).askedBy).toBe("cmd-demo");
    } finally {
      if (agent === undefined) delete process.env.FLEET_AGENT;
      else process.env.FLEET_AGENT = agent;
    }
  });

  test("--json gives the same facts as the plain listing", async () => {
    await start();

    const plain = (await fleetctl("runs")).out;
    const [run] = JSON.parse((await fleetctl("runs", "--json")).out).runs;

    for (const fact of [
      run.id,
      run.workflow,
      run.project,
      run.projectPath,
      run.state,
      run.askedBy,
      run.createdAt,
    ])
      expect(plain).toContain(fact);
    expect(run.steps.map((s: { state: string }) => s.state)).toEqual([
      "done",
      "stopped",
      "waiting",
    ]);
    run.steps.forEach((s: RunStep, i: number) => {
      for (const fact of [s.name, s.state, s.startedAt, s.endedAt, s.result])
        if (fact !== null) expect(line(plain, i + 1)).toContain(fact);
    });
  });

  test("the real fleetctl lists the runs of its fleet home", async () => {
    const run = await start();

    const r = Bun.spawnSync(
      [process.execPath, join(repo, "src", "cli.ts"), "project", "runs"],
      { env: { ...process.env, FLEET_HOME: home }, cwd: root },
    );

    expect(r.exitCode).toBe(0);
    expect(r.stdout.toString()).toContain(run.id);
    expect(r.stdout.toString()).toContain("no network for the push");
  });

  test("the record is kept in the fleet home and in the project, out of its git", async () => {
    Bun.spawnSync(["git", "init", "-q", project]);

    const run = await start();

    const kept = (dir: string) =>
      JSON.parse(readFileSync(join(dir, `${run.id}.json`), "utf8"));
    expect(kept(join(project, ".fleet", "runs"))).toEqual(
      kept(join(home, "project-runs")),
    );
    const status = Bun.spawnSync([
      "git",
      "-C",
      project,
      "status",
      "--porcelain",
      "--untracked-files=all",
    ]);
    expect(status.stdout.toString()).toBe("");
  });

  test("a project folder that does not exist yet is not made by the record", async () => {
    const absent = join(root, "later");

    await startRun({
      workflow: "sample",
      project: "later",
      projectPath: absent,
    });

    expect(existsSync(absent)).toBe(false);
  });

  test("a run whose process died in a step shows it stopped, and go-on runs it", async () => {
    const child = Bun.spawnSync(
      [
        process.execPath,
        "-e",
        `const runs = await import(${JSON.stringify(pathToFileURL(join(repo, "src", "project-runs.ts")).href)});
         runs.defineWorkflow("sample", [
           { name: "folder", run: () => "folder made" },
           { name: "push", run: () => process.exit(7) },
           { name: "register", run: () => "registered" },
         ]);
         await runs.startRun({ workflow: "sample", project: "demo", projectPath: null });`,
      ],
      { env: { ...process.env, FLEET_HOME: home } },
    );
    expect(child.exitCode).toBe(7);
    secondStepPasses = true;

    const [run] = JSON.parse((await fleetctl("runs", "--json")).out).runs;
    expect(run.state).toBe("stopped");
    expect(run.steps[1].result).toContain("ended before the step did");

    expect((await fleetctl("go-on", run.id)).code).toBe(0);
    expect(ran).toEqual({ push: 1, register: 1 });
  });

  test("a run that is going is not run a second time beside itself", async () => {
    let release = () => {};
    const held = new Promise<void>((done) => {
      release = done;
    });
    let times = 0;
    defineWorkflow("slow", [
      {
        name: "wait",
        run: async () => {
          times++;
          await held;
        },
      },
    ]);
    const going = startRun({
      workflow: "slow",
      project: "demo",
      projectPath: null,
    });
    const [run] = JSON.parse((await fleetctl("runs", "--json")).out).runs;
    expect(run.state).toBe("running");

    const r = await fleetctl("go-on", run.id);

    expect(r.code).toBe(1);
    expect(r.err).toContain("is going already");
    release();
    await going;
    expect(times).toBe(1);
  });

  test("a run record that cannot be read is named with why, by runs and go-on", async () => {
    const good = await start();
    const bad = join(home, "project-runs", "broken.json");
    writeFileSync(bad, "{ not json");

    const plain = await fleetctl("runs");
    const json = JSON.parse((await fleetctl("runs", "--json")).out);
    const on = await fleetctl("go-on", "broken");

    expect(plain.out).toContain(good.id);
    expect(plain.out).toContain(`cannot read ${bad}: `);
    expect(json.runs.map((r: { id: string }) => r.id)).toEqual([good.id]);
    expect(json.unreadable).toEqual([
      { file: bad, why: expect.stringContaining("JSON") },
    ]);
    expect(on.code).toBe(1);
    expect(on.err).toContain(`cannot read ${bad}: `);
  });

  test("a runs folder that cannot be read is named with why, not called empty", async () => {
    const folder = join(home, "project-runs");
    mkdirSync(home, { recursive: true });
    writeFileSync(folder, "a file where the folder belongs");

    const plain = await fleetctl("runs");
    const json = JSON.parse((await fleetctl("runs", "--json")).out);

    expect(plain.out).toStartWith(`cannot read ${folder}: `);
    expect(plain.out).not.toContain("no project runs");
    expect(json).toEqual({
      runs: [],
      unreadable: [{ file: folder, why: expect.stringContaining("ENOTDIR") }],
    });
  });

  test("no runs, a run that is not there, and arguments nothing takes are said", async () => {
    expect((await fleetctl("runs")).out).toBe("no project runs");
    expect(JSON.parse((await fleetctl("runs", "--json")).out)).toEqual({
      runs: [],
      unreadable: [],
    });
    for (const args of [
      ["go-on", "nothing"],
      ["go-on", "../x"],
      ["go-on"],
      ["runs", "--nope"],
    ]) {
      const r = await fleetctl(...args);
      expect(r.code).toBe(1);
      expect(r.err).toStartWith("fleetctl project ");
    }
  });
});
