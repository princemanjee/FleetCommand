// Task P32.SS1.SH2.T3: a branch's new and changed test files run once on every machine of the fleet before a long
// check. The machines here are clones of one origin on this machine; "the PC" is the one whose programs get
// PRETEND_WINDOWS, so a test file can fail there alone. The files really run, by the program the fleet is handed.
// The same command on macOS and Windows: bun test test/new-tests-everywhere.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getBerth } from "../src/berth.ts";
import { commission } from "../src/commission.ts";
import {
  changedTestFiles,
  keep,
  longCheckRefusal,
  newTestsEverywhere,
  resultsOf,
} from "../src/new-tests-everywhere.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import { readPlan } from "../src/plan-store.ts";
import { save } from "../src/project-runs.ts";
import { ReportError, report } from "../src/report.ts";
import type {
  FleetMachine,
  Ran,
  ServicesFleet,
} from "../src/services-fleet.ts";
import { runWindowCheckEntry } from "../src/window-check-entry.ts";
import { refuseWindowStart } from "../src/window-check-whole.ts";
import { proveBerth } from "./berth-work.ts";

setDefaultTimeout(180_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-everywhere-")));
process.env.FLEET_HOME = join(base, "home");
afterAll(() => rmSync(base, { recursive: true, force: true, maxRetries: 5 }));

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync(
    "git",
    [
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.invalid",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd, encoding: "utf8" },
  );
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

const quiet = { out: () => {}, err: () => {} };
const GOOD =
  'import { expect, test } from "bun:test";\ntest("adds", () => expect(1 + 1).toBe(2));\n';
const WINDOWS_ONLY =
  'import { expect, test } from "bun:test";\ntest("paths", () => expect(process.env.PRETEND_WINDOWS).toBeUndefined());\n';

let n = 0;
/** A project with an origin, this machine's repository with a Task's isolated copy, and the PC's own clone. */
async function world() {
  const dir = join(base, `w${n++}`);
  const origin = join(dir, "origin.git");
  const mac = join(dir, "mac", "Shop");
  const pc = join(dir, "pc", "Shop");
  mkdirSync(mac, { recursive: true });
  git(mac, "init", "-q", "-b", "main");
  writeFileSync(
    join(mac, "package.json"),
    '{"name":"shop","scripts":{"test":"bun scripts/test-all.ts"}}\n',
  );
  writeFileSync(join(mac, ".gitignore"), "/.fleet/\n");
  mkdirSync(join(mac, "test"));
  writeFileSync(join(mac, "test", "old.test.ts"), GOOD);
  git(mac, "add", ".");
  git(mac, "commit", "-q", "-m", "init");
  git(dir, "clone", "-q", "--bare", mac, origin);
  git(mac, "remote", "add", "origin", origin);
  git(mac, "fetch", "-q", "origin");
  git(dir, "clone", "-q", origin, pc);
  commission(mac);
  await runPlanCommand("plan", ["init", "--root", mac], quiet);
  await runPlanCommand(
    "task",
    [
      "add",
      "--root",
      mac,
      "--title",
      "T",
      "--desc",
      "Try it: 1. `git cat-file -e HEAD`",
    ],
    quiet,
  );
  const id = readPlan(mac)?.items.find((i) => i.level === "task")?.id as string;
  const berth = getBerth(mac, id).berth.path;
  return { mac, pc, id, berth };
}

function commit(berth: string, files: Record<string, string>): string {
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(join(berth, f, ".."), { recursive: true });
    writeFileSync(join(berth, f), text);
    git(berth, "add", f);
  }
  git(berth, "commit", "-q", "-m", "work");
  return git(berth, "rev-parse", "HEAD");
}

/** A fleet of this machine, the PC (a clone here) and the ROG, which is off. Keeps where test files were run. */
function fleetOf(
  pcRoot: string | undefined,
  o: {
    pc?: Partial<FleetMachine>;
    run?: (m: string, argv: string[]) => Ran | undefined;
    /** What the PC's programs get besides. */
    env?: Record<string, string>;
    ls?: () => Ran | undefined;
  } = {},
) {
  const calls: string[] = [];
  const fleet: ServicesFleet = {
    here: "mac",
    machines: [
      { name: "mac", here: true },
      { name: "pc", here: false, ...o.pc },
      { name: "rog", here: false, away: "it is away (unreachable)" },
    ],
    run: async (m, argv, ro) => {
      if (ro?.input?.includes('"step":"test"')) calls.push(m);
      const said = o.run?.(m, argv);
      if (said !== undefined) return said;
      const r = spawnSync(argv[0] as string, argv.slice(1), {
        input: ro?.input ?? "",
        encoding: "utf8",
        cwd: base,
        env: {
          ...process.env,
          ...(m === "pc" ? { PRETEND_WINDOWS: "1", ...o.env } : {}),
        },
      });
      return { code: r.status ?? 124, out: r.stdout, err: r.stderr };
    },
    fleetctl: async () =>
      o.ls?.() ?? {
        code: 0,
        out: JSON.stringify(
          pcRoot === undefined
            ? []
            : [{ name: "Shop", path: pcRoot, exists: true }],
        ),
        err: "",
      },
    close: () => {},
  };
  return { calls, open: async () => fleet };
}

const done = async (
  berth: string,
  open: () => Promise<ServicesFleet>,
): Promise<Awaited<ReturnType<typeof report>>> =>
  report(
    { state: "done", line: "finished", proof: await proveBerth(berth) },
    {
      cwd: berth,
      mirrorDir: null,
      transcripts: null,
      heredocScan: null,
      pane: null,
      fleetHome: join(base, "home"),
      fleet: open,
    },
  );

const copiesLeft = (root: string): string[] => {
  const dir = join(root, ".fleet", "new-tests");
  return existsSync(dir) ? readdirSync(dir).filter((d) => d !== "results") : [];
};

describe("which files", () => {
  test("new and changed test files of the branch, not removed ones, not other files", async () => {
    const w = await world();
    git(w.berth, "rm", "-q", "test/old.test.ts");
    commit(w.berth, { "test/new.test.ts": GOOD, "src/a.ts": "export {};\n" });
    expect(changedTestFiles(w.berth)).toEqual(["test/new.test.ts"]);
    expect(changedTestFiles(w.mac)).toEqual([]);
  });
});

describe("two checks of one commit at once", () => {
  test("two processes keep one commit's result: neither fails, and it is whole", async () => {
    const root = join(base, "twice");
    const go = join(base, "twice.go");
    const result = {
      at: new Date().toISOString(),
      commit: "c".repeat(40),
      machine: "mac",
      platform: "darwin",
      state: "passed" as const,
      files: Array.from({ length: 200 }, (_, i) => `test/f${i}.test.ts`),
      failed: [],
    };
    const src = join(import.meta.dir, "..", "src", "new-tests-everywhere.ts");
    // Each waits for the other, then writes over and over, so that their writes overlap.
    const program = `
      const { existsSync } = require("node:fs");
      const { keep } = require(${JSON.stringify(src)});
      console.log("ready");
      while (!existsSync(${JSON.stringify(go)})) Bun.sleepSync(1);
      for (let i = 0; i < 500; i++) keep(${JSON.stringify(root)}, ${JSON.stringify(result)});
    `;
    const writers = [0, 1].map(() => {
      const p = spawn(process.execPath, ["-e", program]);
      let err = "";
      p.stderr.on("data", (d) => {
        err += d;
      });
      const ended = new Promise<[number | null, string]>((res) =>
        p.on("close", (code) => res([code, err])),
      );
      const ready = new Promise((res) => p.stdout.once("data", res));
      return { ended, ready: Promise.race([ready, ended]) };
    });
    await Promise.all(writers.map((w) => w.ready));
    writeFileSync(go, "");
    expect(await Promise.all(writers.map((w) => w.ended))).toEqual([
      [0, ""],
      [0, ""],
    ]);
    expect(resultsOf(root, result.commit)).toEqual([result]);
  });
});

describe("a done report", () => {
  test("a file that fails on the PC only: refused, naming the file and the PC, and no long check starts", async () => {
    const w = await world();
    const sha = commit(w.berth, {
      "test/good.test.ts": GOOD,
      "test/paths.test.ts": WINDOWS_ONLY,
    });
    const f = fleetOf(w.pc);
    let said = "";
    try {
      await done(w.berth, f.open);
    } catch (e) {
      if (!(e instanceof ReportError)) throw e;
      said = e.message;
    }
    expect(said).toContain("test/paths.test.ts fails on pc");
    expect(said).toContain("(fail) paths");
    expect(said).not.toContain("good.test.ts");
    expect(said).not.toContain("on mac");
    expect(said).toContain("rog: not reached, skipped");
    expect(resultsOf(w.mac, sha).map((r) => [r.machine, r.state])).toEqual([
      ["mac", "passed"],
      ["pc", "failed"],
    ]);

    // Both long checks refuse on what is kept, and run nothing again.
    const before = f.calls.length;
    for (const gate of [longCheckRefusal, refuseWindowStart]) {
      const no = await gate(w.berth, { open: f.open });
      expect(no).toContain("test/paths.test.ts fails on pc");
      expect(no).toContain("does not start");
    }
    // The window check's own command: refused before the driver runs or a result is recorded.
    const lines: string[] = [];
    let recorded = 0;
    const code = await runWindowCheckEntry(
      [],
      { out: (l) => lines.push(l), err: (l) => lines.push(l) },
      undefined,
      async () => {
        recorded++;
        return { code: 0, lines: [] };
      },
      () => refuseWindowStart(w.berth, { open: f.open }),
    );
    expect([code, recorded]).toEqual([1, 0]);
    expect(lines.join("\n")).toContain("test/paths.test.ts fails on pc");
    // The whole test itself, started as an agent starts it: it stops before any test runs.
    const whole = spawnSync(
      process.execPath,
      [join(import.meta.dir, "..", "scripts", "test-all.ts")],
      { cwd: w.berth, encoding: "utf8", env: { ...process.env } },
    );
    expect(whole.status).toBe(1);
    expect(whole.stderr).toContain("test/paths.test.ts fails on pc");
    expect(whole.stdout).not.toContain("groups");
    expect(f.calls.length).toBe(before);
    expect([...copiesLeft(w.mac), ...copiesLeft(w.pc)]).toEqual([]);
    expect(git(w.pc, "worktree", "list").split("\n")).toHaveLength(1);
  });

  test("passing on every machine that is on: goes through, says who was skipped, and the long checks start", async () => {
    const w = await world();
    commit(w.berth, { "test/good.test.ts": GOOD });
    const f = fleetOf(w.pc);
    const r = await done(w.berth, f.open);
    expect(r.record.data?.new_tests).toMatchObject({
      files: 1,
      passed: ["mac", "pc"],
    });
    expect((r.tryItWarnings ?? []).join("\n")).toContain(
      "rog: not reached, skipped",
    );
    const before = f.calls.length;
    expect(await longCheckRefusal(w.berth, { open: f.open })).toBeUndefined();
    expect(await refuseWindowStart(w.berth, { open: f.open })).toBeUndefined();
    expect(f.calls.length).toBe(before);
  });

  test("a branch with no new test file asks no machine", async () => {
    const w = await world();
    commit(w.berth, { "src/a.ts": "export {};\n" });
    const r = await done(w.berth, () => {
      throw new Error("asked the fleet");
    });
    expect(r.record.data?.new_tests).toBeUndefined();
  });
});

describe("the machines", () => {
  // The installed fleetctl is a build: a Mac's one has "darwin" written where the source reads `process.platform`,
  // also in the text of the program it sends to another machine.
  test("a Windows machine asked for by a built Mac fleetctl is recorded as win32", async () => {
    const w = await world();
    const sha = commit(w.berth, { "test/paths.test.ts": WINDOWS_ONLY });
    const built = await Bun.build({
      entrypoints: [
        join(import.meta.dir, "..", "src", "new-tests-everywhere.ts"),
      ],
      // A folder of its own: the guard takes the folder above a module for its checkout, which no test writes.
      outdir: join(base, "built-on-a-mac", "dist"),
      target: "bun",
      define: { "process.platform": '"darwin"' },
    });
    const mac = (await import(
      built.outputs[0]?.path as string
    )) as typeof import("../src/new-tests-everywhere.ts");
    const f = fleetOf(w.pc);
    const fleet = await f.open();
    const run = fleet.run;
    // The PC's programs find themselves on Windows.
    const windows =
      'Object.defineProperty(process, "platform", { value: "win32" });\nprocess.getBuiltinModule("node:os").platform = () => "win32";\n';
    fleet.run = (m, argv, ro) =>
      run(
        m,
        argv,
        m === "pc" ? { ...ro, input: windows + (ro?.input ?? "") } : ro,
      );
    const r = await mac.newTestsEverywhere(w.berth, { open: f.open });
    expect(
      resultsOf(w.mac, sha).find((k) => k.machine === "pc")?.platform,
    ).toBe("win32");
    expect(r?.refusal).toContain("test/paths.test.ts fails on pc (Windows)");
  });

  test("a branch a de-register run holds back is not pushed to a public origin for the PC", async () => {
    const w = await world();
    commit(w.berth, { "test/good.test.ts": GOOD });
    save({
      id: "deregister-held",
      workflow: "deregister",
      project: "Shop",
      projectPath: w.mac,
      askedBy: "owner",
      createdAt: new Date().toISOString(),
      input: { heldBack: [`fleet/cmd/${w.id}`] },
      steps: [],
    });
    const was = process.env.FLEETCTL_REPO_VISIBILITY;
    process.env.FLEETCTL_REPO_VISIBILITY = "public";
    try {
      const r = await newTestsEverywhere(w.berth, fleetOf(w.pc));
      expect(r?.lines.join("\n")).toContain(
        "pc: not reached, skipped (the branch could not be pushed: unfinished work nobody looked at",
      );
      expect(git(w.mac, "ls-remote", "--heads", "origin")).not.toContain(w.id);
    } finally {
      if (was === undefined) delete process.env.FLEETCTL_REPO_VISIBILITY;
      else process.env.FLEETCTL_REPO_VISIBILITY = was;
    }
  });

  test("the PC turned off is named and does not refuse", async () => {
    const w = await world();
    commit(w.berth, { "test/paths.test.ts": WINDOWS_ONLY });
    const f = fleetOf(w.pc, { pc: { away: "it is away (unreachable)" } });
    const r = await newTestsEverywhere(w.berth, { open: f.open });
    expect(r?.refusal).toBeUndefined();
    expect(r?.lines.join("\n")).toContain("pc: not reached, skipped");
  });

  test("the PC going away during the run is named and does not refuse", async () => {
    const w = await world();
    commit(w.berth, { "test/good.test.ts": GOOD });
    const lost: Ran = { code: 126, out: "", err: "connection lost" };
    let asked = 0;
    const f = fleetOf(w.pc, {
      run: (m) => (m === "pc" ? lost : undefined),
      ls: () => (asked++ === 0 ? undefined : lost),
    });
    const r = await newTestsEverywhere(w.berth, { open: f.open });
    expect(r?.refusal).toBeUndefined();
    expect(r?.lines.join("\n")).toContain(
      "pc: not reached, skipped (connection lost)",
    );
  });

  test("the PC on but not able to run them refuses: that is no pass", async () => {
    const w = await world();
    commit(w.berth, { "test/good.test.ts": GOOD });
    const f = fleetOf(w.pc, {
      run: (m) =>
        m === "pc" ? { code: 126, out: "", err: "no bun here" } : undefined,
    });
    const r = await newTestsEverywhere(w.berth, { open: f.open });
    expect(r?.refusal).toContain("pc could not run them: no bun here");
  });

  // What a machine's core says of a program that is not in its PATH.
  const NO_BUN: Ran = {
    code: 126,
    out: "",
    err: "spawn_failed: JSON-RPC error -32000 (spawn_failed): cannot start bun: No such file or directory (os error 2)",
  };

  test("a PC whose PATH has no bun runs them with the one its installer put there", async () => {
    const w = await world();
    // A test file may start bun by its name too.
    const sha = commit(w.berth, {
      "test/good.test.ts": GOOD,
      "test/bun.test.ts":
        'import { expect, test } from "bun:test";\ntest("bun", () => expect(Bun.which("bun")).not.toBeNull());\n',
    });
    const home = join(w.pc, "..", "home");
    const bin = join(home, ".bun", "bin");
    mkdirSync(bin, { recursive: true });
    const windows = process.platform === "win32";
    if (windows) copyFileSync(process.execPath, join(bin, "bun.exe"));
    else symlinkSync(process.execPath, join(bin, "bun"));
    const f = fleetOf(w.pc, {
      run: (m, argv) => (m === "pc" && argv[0] === "bun" ? NO_BUN : undefined),
      env: windows
        ? { USERPROFILE: home }
        : { HOME: home, PATH: "/usr/bin:/bin" },
    });
    const r = await newTestsEverywhere(w.berth, { open: f.open });
    expect(r?.refusal).toBeUndefined();
    expect(r?.passed).toEqual(["mac", "pc"]);
    expect(f.calls.filter((m) => m === "pc")).toHaveLength(2);
    expect(resultsOf(w.pc, sha).map((k) => [k.machine, k.state])).toEqual([
      ["pc", "passed"],
    ]);
    expect(copiesLeft(w.pc)).toEqual([]);
  });

  test("a PC with no bun anywhere is named with what it said", async () => {
    const w = await world();
    commit(w.berth, { "test/good.test.ts": GOOD });
    const f = fleetOf(w.pc, {
      run: (m, argv) =>
        m !== "pc"
          ? undefined
          : argv[0] === "bun"
            ? NO_BUN
            : { code: 1, out: "", err: "" },
    });
    const r = await newTestsEverywhere(w.berth, { open: f.open });
    expect(r?.refusal).toContain(`pc could not run them: ${NO_BUN.err}`);
  });

  test("a pass the PC has on record is taken, whichever machine asks; one only the asker holds is none", async () => {
    const w = await world();
    const sha = commit(w.berth, { "test/good.test.ts": GOOD });
    const onPc = (f: { calls: string[] }) =>
      f.calls.filter((m) => m === "pc").length;
    const claim = {
      at: new Date().toISOString(),
      commit: sha,
      machine: "pc",
      platform: process.platform,
      state: "passed" as const,
      files: ["test/good.test.ts"],
      failed: [],
    };
    // Only this machine's folder says the PC passed: it is run there.
    keep(w.mac, claim);
    const first = fleetOf(w.pc);
    expect(
      (await newTestsEverywhere(w.berth, { open: first.open }))?.passed,
    ).toEqual(["mac", "pc"]);
    expect(onPc(first)).toBe(1);

    // Another machine with a clone of its own and nothing on record asks: the PC's own record stands.
    const other = join(w.mac, "..", "..", "other", "Shop");
    git(base, "clone", "-q", join(w.mac, "..", "..", "origin.git"), other);
    git(other, "checkout", "-q", "--detach", sha);
    const second = fleetOf(w.pc);
    expect(
      (await newTestsEverywhere(other, { open: second.open }))?.passed,
    ).toEqual(["mac", "pc"]);
    expect(second.calls).toEqual(["mac"]);

    // A record there that leaves out one of the files is no pass of them all.
    keep(w.pc, { ...claim, files: ["test/else.test.ts"] });
    const third = fleetOf(w.pc);
    await newTestsEverywhere(other, { open: third.open });
    expect(onPc(third)).toBe(1);
  });

  test("a PC without the project is named and does not refuse", async () => {
    const w = await world();
    commit(w.berth, { "test/good.test.ts": GOOD });
    const r = await newTestsEverywhere(w.berth, {
      open: fleetOf(undefined).open,
    });
    expect(r?.refusal).toBeUndefined();
    expect(r?.lines.join("\n")).toContain("pc: has no copy of this project");
  });

  test("a detached checkout: a PC that was off at the done report takes the commit from origin's branches", async () => {
    const w = await world();
    const sha = commit(w.berth, { "test/good.test.ts": GOOD });
    await done(
      w.berth,
      fleetOf(w.pc, { pc: { away: "it is away (unreachable)" } }).open,
    );
    const loose = join(w.mac, "..", "loose");
    git(w.mac, "worktree", "add", "-q", "--detach", loose, sha);
    const f = fleetOf(w.pc);
    expect(await longCheckRefusal(loose, { open: f.open })).toBeUndefined();
    expect(resultsOf(w.mac, sha).map((r) => [r.machine, r.state])).toEqual([
      ["mac", "passed"],
      ["pc", "passed"],
    ]);
    // A commit that is on no branch of origin still refuses.
    commit(loose, { "test/more.test.ts": GOOD });
    expect(await longCheckRefusal(loose, { open: f.open })).toContain(
      "pc could not run them: the commit is not on origin",
    );
  });

  test("a new commit is run again; a long check runs what has not run yet", async () => {
    const w = await world();
    commit(w.berth, { "test/good.test.ts": GOOD });
    const f = fleetOf(w.pc);
    expect(await longCheckRefusal(w.berth, { open: f.open })).toBeUndefined();
    expect(f.calls).toContain("pc");
    commit(w.berth, { "test/paths.test.ts": WINDOWS_ONLY });
    expect(await longCheckRefusal(w.berth, { open: f.open })).toContain(
      "test/paths.test.ts fails on pc",
    );
  });
});
