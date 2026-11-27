// Plan task P8.SS1.SH1.T29: every project lives at <projects folder>/<repo>. A registered copy
// elsewhere is moved to its home by `fleetctl consolidate`, which only adds and never deletes;
// a second copy is never commissioned; the REA project makes no `projects` folder. Throwaway
// repositories and a throwaway fleet home only.
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { homeElsewhere, strayLine } from "../src/clones.ts";
import { CommissionError, commission } from "../src/commission.ts";
import {
  applyOne,
  planConsolidation,
  runConsolidateCommand,
} from "../src/consolidate.ts";
import {
  defaultFleetSettings,
  readSpacedockRegistry,
  spacedockMirrorDir,
  writeFleetSettings,
} from "../src/fleet-home.ts";
import { planImport } from "../src/import-firstmate.ts";
import { reaProjectPath } from "../src/rea-project.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-consolidate-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.error || r.status !== 0)
    throw new Error(`git ${args.join(" ")}: ${r.stderr ?? r.error?.message}`);
  return r.stdout.trim();
}

function identity(dir: string): void {
  git(dir, "config", "user.email", "t@example.invalid");
  git(dir, "config", "user.name", "t");
}

function commit(dir: string, file: string): string {
  writeFileSync(join(dir, file), `${file}\n`);
  git(dir, "add", file);
  git(dir, "commit", "-q", "-m", file);
  return git(dir, "rev-parse", "HEAD");
}

let n = 0;
/** A fresh area: a fleet home whose projects folder is <area>/Github, an old copy under <area>/firstmate/projects. */
function area(name = "Proj"): {
  dir: string;
  fleetHome: string;
  root: string;
  old: string;
  home: string;
  url: string;
} {
  const dir = join(base, `a${n++}`);
  const fleetHome = join(dir, "fleet-home");
  const root = join(dir, "Github");
  mkdirSync(root, { recursive: true });
  writeFleetSettings(fleetHome, {
    ...defaultFleetSettings(),
    projects_root: root,
  });
  const url = `https://example.invalid/owner/${name}-${n}.git`;
  const old = join(dir, "firstmate", "projects", name);
  mkdirSync(old, { recursive: true });
  git(old, "init", "-q", "-b", "main");
  identity(old);
  commit(old, "a.txt");
  git(old, "remote", "add", "origin", url);
  return { dir, fleetHome, root, old, home: join(root, name), url };
}

/** Register `dir` the way an older build did (before the one-home rule). */
function registerOld(dir: string, fleetHome: string): void {
  const saved = process.env.FLEET_HOME;
  process.env.FLEET_HOME = fleetHome;
  try {
    commission(dir, { fleetHome });
  } finally {
    if (saved === undefined) delete process.env.FLEET_HOME;
    else process.env.FLEET_HOME = saved;
  }
}

/** Clone `from` to `to` with origin set to `url`, as the owner's own clone would be. */
function cloneHome(from: string, to: string, url: string): void {
  git(join(to, ".."), "clone", "-q", from, to);
  git(to, "remote", "set-url", "origin", url);
  identity(to);
}

describe("consolidate", () => {
  test("moves a registered copy to its home: branches, plan, ledger, mirror and registry; deletes nothing", () => {
    const a = area();
    registerOld(a.old, a.fleetHome);
    cloneHome(a.old, a.home, a.url); // the home is the owner's older clone
    const ahead = commit(a.old, "b.txt"); // the old copy moved on
    git(a.old, "branch", "-q", "fleet/cmd/T1");
    git(a.old, "checkout", "-q", "fleet/cmd/T1");
    const work = commit(a.old, "c.txt");
    git(a.old, "checkout", "-q", "main");
    mkdirSync(join(a.old, ".fleet", "ledger"), { recursive: true });
    writeFileSync(join(a.old, ".fleet", "ledger", "plan.json"), '{"plan":1}\n');
    writeFileSync(join(a.old, ".fleet", "ledger", "events.jsonl"), "{}\n");
    const mirror = spacedockMirrorDir(a.old, { fleetHome: a.fleetHome });
    writeFileSync(join(mirror, "events.jsonl"), "{}\n");

    const o = { fleetHome: a.fleetHome };
    const plan = planConsolidation(o);
    expect(plan.root).toBe(a.root);
    const c = plan.spacedocks.find((s) => s.name === "Proj");
    expect(c?.state).toBe("move");
    expect(c?.branches).toEqual(
      expect.arrayContaining([
        { branch: "main", kind: "fast-forward" },
        { branch: "fleet/cmd/T1", kind: "create" },
      ]),
    );
    // planning changed nothing
    expect(git(a.home, "rev-parse", "main")).not.toBe(ahead);

    const lines: string[] = [];
    expect(
      runConsolidateCommand(
        ["--apply"],
        { out: (l) => lines.push(l), err: (l) => lines.push(l) },
        o,
      ),
    ).toBe(0);
    expect(git(a.home, "rev-parse", "main")).toBe(ahead);
    expect(git(a.home, "rev-parse", "fleet/cmd/T1")).toBe(work);
    expect(git(a.home, "status", "--porcelain")).toBe("");
    expect(git(a.home, "for-each-ref", "refs/fleet-consolidate")).toBe("");
    expect(
      readFileSync(join(a.home, ".fleet", "ledger", "plan.json"), "utf8"),
    ).toBe('{"plan":1}\n');
    expect(
      existsSync(
        join(
          spacedockMirrorDir(a.home, { fleetHome: a.fleetHome }),
          "events.jsonl",
        ),
      ),
    ).toBe(true);
    const reg = readSpacedockRegistry(a.fleetHome);
    expect(reg.map((e) => e.path.toLowerCase())).toEqual([
      a.home.toLowerCase(),
    ]);
    // the old copy is left as it was
    expect(existsSync(join(a.old, ".fleet", "ledger", "plan.json"))).toBe(true);
    expect(git(a.old, "rev-parse", "fleet/cmd/T1")).toBe(work);
    expect(lines.join("\n")).toContain("needs the owner's word");
    // a second run finds it at home
    expect(planConsolidation(o).spacedocks[0]?.state).toBe("home");
  }, 60000);

  test("clones the old copy into the home when there is none, with the real origin", () => {
    const a = area("Fresh");
    registerOld(a.old, a.fleetHome);
    git(a.old, "branch", "-q", "side");
    const c = planConsolidation({ fleetHome: a.fleetHome }).spacedocks[0];
    expect(c?.clone).toBe(true);
    applyOne(c as NonNullable<typeof c>, { fleetHome: a.fleetHome });
    expect(git(a.home, "config", "--get", "remote.origin.url")).toBe(a.url);
    expect(git(a.home, "rev-parse", "side")).toBe(
      git(a.old, "rev-parse", "side"),
    );
  }, 60000);

  test("is blocked, and changes nothing, for a dirty home, an open berth or a branch that moved on in both", () => {
    const a = area("Blocked");
    registerOld(a.old, a.fleetHome);
    cloneHome(a.old, a.home, a.url);
    writeFileSync(join(a.home, "dirty.txt"), "x\n");
    git(a.old, "worktree", "add", "-q", join(a.dir, "berth"), "-b", "b1");
    commit(a.old, "old.txt");
    git(a.home, "checkout", "-q", "main");
    commit(a.home, "home.txt");
    const before = readFileSync(join(a.fleetHome, "spacedocks.json"), "utf8");
    const c = planConsolidation({ fleetHome: a.fleetHome }).spacedocks[0];
    expect(c?.state).toBe("blocked");
    const text = c?.blockers.join("\n") ?? "";
    expect(text).toContain("uncommitted changes");
    expect(text).toContain("linked worktree");
    expect(text).toContain("main");
    const lines: string[] = [];
    expect(
      runConsolidateCommand(
        ["--apply"],
        { out: (l) => lines.push(l), err: (l) => lines.push(l) },
        {
          fleetHome: a.fleetHome,
        },
      ),
    ).toBe(2);
    expect(readFileSync(join(a.fleetHome, "spacedocks.json"), "utf8")).toBe(
      before,
    );
    expect(() =>
      applyOne(c as NonNullable<typeof c>, { fleetHome: a.fleetHome }),
    ).toThrow();
  }, 60000);

  test("asks for a projects folder when none is set", () => {
    const fleetHome = join(base, "noroot");
    writeFleetSettings(fleetHome, defaultFleetSettings());
    const err: string[] = [];
    expect(
      runConsolidateCommand(
        [],
        { out: () => {}, err: (l) => err.push(l) },
        { fleetHome },
      ),
    ).toBe(1);
    expect(err.join("")).toContain("fleetctl fleet root");
  });
});

describe("one home per project", () => {
  test("a copy is never commissioned when the home holds a clone; the home is", () => {
    const a = area("Guard");
    cloneHome(a.old, a.home, a.url);
    expect(homeElsewhere(a.old, "Guard", { fleetHome: a.fleetHome })).toBe(
      a.home,
    );
    expect(
      homeElsewhere(a.home, "Guard", { fleetHome: a.fleetHome }),
    ).toBeNull();
    expect(() => commission(a.old, { fleetHome: a.fleetHome })).toThrow(
      CommissionError,
    );
    expect(existsSync(join(a.old, ".fleet"))).toBe(false);
    expect(
      commission(a.home, { fleetHome: a.fleetHome }).root.toLowerCase(),
    ).toBe(a.home.toLowerCase());
  }, 30000);

  test("a copy registered before the rule still commissions (doctor --fix repairs it)", () => {
    const a = area("Legacy");
    registerOld(a.old, a.fleetHome);
    cloneHome(a.old, a.home, a.url);
    expect(() => commission(a.old, { fleetHome: a.fleetHome })).not.toThrow();
  }, 30000);

  test("a clone at the home is reported as the home, not a stray", () => {
    const home = join("W:", "Code", "Github", "P");
    expect(strayLine("P", home, "W:\\x\\projects\\P", home)).toContain(
      "is the home of P",
    );
    expect(
      strayLine("P", "W:\\other\\P", "W:\\x\\projects\\P", home),
    ).toContain("stray clone");
  });

  test("the REA project lives in the fleet home, not in a projects folder", () => {
    const home = join(base, "reahome");
    const saved = process.env.FLEET_HOME;
    process.env.FLEET_HOME = join(home, "fh");
    try {
      expect(reaProjectPath()).toBe(join(home, "fh", "REA"));
      // one an older build made is used where it is
      mkdirSync(join(home, "fh", "projects", "REA", ".git"), {
        recursive: true,
      });
      expect(reaProjectPath()).toBe(join(home, "fh", "projects", "REA"));
    } finally {
      if (saved === undefined) delete process.env.FLEET_HOME;
      else process.env.FLEET_HOME = saved;
    }
  });

  test("the firstmate import plans each project at its home when a projects folder is set", () => {
    const root = join(base, "fm-root");
    mkdirSync(join(root, "Alpha"), { recursive: true });
    const line = (s: string): string => `- ${s} - a project (added 2026-11-01)`;
    const plan = planImport(join(base, "fm"), line("Alpha"), "", { root });
    expect(plan.projects[0]?.folder).toBe(join(root, "Alpha"));
    expect(plan.projects[0]?.action).toBe("commission");
    const none = planImport(join(base, "fm"), line("Beta"), "", { root });
    expect(none.projects[0]?.action).toBe("skip");
    expect(none.projects[0]?.reason).toContain("home");
  });
});
