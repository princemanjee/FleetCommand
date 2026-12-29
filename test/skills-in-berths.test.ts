// Task P18.SS4.SH1.T1: Skills named on a Task or agent card are copied from the owner's skills
// library into the Berth's skills folder at dispatch, and checked by `fleetctl lint skills`.
import {
  afterAll,
  afterEach,
  beforeEach,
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
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findShipClass, type ShipClass } from "../src/adapters.ts";
import { allTemplateSkills, builtinTemplates } from "../src/agent-templates.ts";
import { isClean, listBerths, returnBerth } from "../src/berth.ts";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import {
  DISPATCH_EVENT,
  DispatchError,
  dispatchTask,
} from "../src/dispatch.ts";
import { runDispatchCommand } from "../src/dispatch-cli.ts";
import {
  defaultFleetSettings,
  FLEET_HOME_ENV,
  writeFleetSettings,
} from "../src/fleet-home.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { readLedger } from "../src/ledger.ts";
import { mergePlans } from "../src/plan-merge.ts";
import {
  importPlan,
  type Plan,
  readPlan,
  validatePlan,
} from "../src/plan-store.ts";
import { SKILLS_DIR_ENV, skillsLibraryDirs } from "../src/skills.ts";
import { lintSkillText, runSkillsLint } from "../src/skills-lint.ts";
import { allowCodexOnWindows } from "./codex-on-windows.ts";

allowCodexOnWindows();

setDefaultTimeout(60_000);

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-berth-skills-")));
// The tests below set FLEET_HOME and FLEET_SKILLS_DIR on the process; put them back so a test file run
// after this one in the same process does not see this file's deleted folders.
const SAVED_ENV = {
  FLEET_HOME: process.env.FLEET_HOME,
  FLEET_SKILLS_DIR: process.env.FLEET_SKILLS_DIR,
};
afterAll(() => {
  for (const [k, v] of Object.entries(SAVED_ENV)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(base, { recursive: true, force: true });
});

const PLAN = JSON.parse(
  readFileSync(join(import.meta.dir, "fixtures", "plan-sample.json"), "utf8"),
) as Plan;
const TASK = "P1.SS1.SH2.T1";
const SHIP = "P1.SS1.SH2";

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

let seq = 0;

/** Fresh commissioned repository with the sample plan loaded. */
async function freshRepo(fleetHome: string): Promise<string> {
  const dir = join(base, `repo-${seq++}`);
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q");
  git(dir, "config", "user.email", "t@example.invalid");
  git(dir, "config", "user.name", "t");
  writeFileSync(join(dir, "a.txt"), "a\n");
  writeFileSync(join(dir, ".gitignore"), ".fleet/\n");
  git(dir, "add", "a.txt", ".gitignore");
  git(dir, "commit", "-q", "-m", "init");
  commission(dir, { fleetHome });
  await importPlan(dir, JSON.stringify(PLAN), { home: base });
  return dir;
}

/** Write a skill folder `<lib>/<name>/SKILL.md` plus optional extra relative files. */
function writeSkill(
  lib: string,
  name: string,
  opts: {
    content?: string;
    skipSkillMd?: boolean;
    extraFiles?: Record<string, string>;
  } = {},
): string {
  const dir = join(lib, name);
  mkdirSync(dir, { recursive: true });
  if (!opts.skipSkillMd) {
    writeFileSync(
      join(dir, "SKILL.md"),
      opts.content ??
        `---\nname: ${name}\ndescription: Skill ${name} for testing.\n---\n\nUse \`fleetctl bearings --json\`.\n`,
    );
  }
  for (const [rel, body] of Object.entries(opts.extraFiles ?? {})) {
    const full = join(dir, rel);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, body);
  }
  return dir;
}

/**
 * A home folder holding every skill the built-in agent templates name: plain names in its skills
 * library, `plugin:skill` names in its plugin cache. `fleetctl lint skills` also checks the built-in
 * templates against the home it runs in, so with the real home these tests passed only on a machine
 * that has those plugins installed; the ROG has none (task P10.SS1.SH1.T161).
 */
function templateSkillsHome(): string {
  const home = join(base, "template-skills-home");
  for (const { name } of allTemplateSkills(builtinTemplates())) {
    const [plugin, skill] = name.includes(":")
      ? name.split(":")
      : [undefined, name];
    const dir =
      plugin === undefined
        ? join(home, ".claude", "skills", skill as string)
        : join(
            home,
            ".claude",
            "plugins",
            "cache",
            "market",
            plugin,
            "1.0.0",
            "skills",
            skill as string,
          );
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "SKILL.md"),
      `---\nname: ${skill}\ndescription: Stand-in for ${name}.\n---\n\nBody.\n`,
    );
  }
  return home;
}
const lintHome = templateSkillsHome();

async function runCli(...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  // `fleetctl lint skills` is what main() runs for "lint skills", with the stand-in home.
  const code =
    args[0] === "lint" && args[1] === "skills"
      ? runSkillsLint(args.slice(2), {
          out: (l) => out.push(l),
          err: (l) => err.push(l),
          home: lintHome,
        })
      : await main(
          args,
          (l) => out.push(l),
          (l) => err.push(l),
        );
  return { code, out: out.join("\n"), err: err.join("\n") };
}

function fakeCore() {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  let live: Terminal | undefined;
  let sentBrief = "";
  const client = {
    // biome-ignore lint/suspicious/noExplicitAny: test double for HcClient
    call: (async (method: string, params: any) => {
      calls.push({ method, params });
      switch (method) {
        case "terminal.list":
          return {
            terminals:
              live === undefined ||
              Object.entries(params?.labels ?? {}).some(
                ([k, v]) => live?.labels[k] !== v,
              )
                ? []
                : [live],
            hidden_finished: 0,
            machines: [],
          };
        case "terminal.run":
          live = {
            address: "t9",
            name: params.name,
            argv: params.argv ?? [],
            cols: 200,
            created_ms: 0,
            cwd: params.cwd,
            labels: params.labels ?? {},
            rows: 120,
            screen: "exact",
            state: "live",
            status: { state: "idle" } as Terminal["status"],
          };
          return live;
        case "terminal.get":
          return live as Terminal;
        case "terminal.read":
          return { text: "" };
        case "terminal.send":
          if (typeof params?.text === "string") sentBrief += params.text;
          return { started: true, turn: 0 };
        case "terminal.kill":
          if (live !== undefined) live = { ...live, state: "finished" };
          return live as Terminal;
        case "terminal.rm":
          live = undefined;
          return { removed: params.terminal };
        default:
          return {};
      }
    }) as never,
  };
  return {
    client,
    calls,
    get live() {
      return live;
    },
    get sentBrief() {
      return sentBrief;
    },
  };
}

/** A fake HcSession for driving `runDispatchCommand` through the CLI path. */
function fakeSession(): HcSession {
  const core = fakeCore();
  return {
    request: (method: string, params?: object) =>
      method === "hello"
        ? Promise.resolve({
            generation: 1,
            core: {},
            features: [],
            methods: [],
          })
        : (
            core.client.call as unknown as (
              m: string,
              p?: object,
            ) => Promise<unknown>
          )(method, params),
    close: () => {},
  } as unknown as HcSession;
}

const CLAUDE = findShipClass("claude-code") as ShipClass;
const CODEX = findShipClass("codex") as ShipClass;
const LEDGER = { home: base, mirrorDir: null };
const NO_SLEEP = { sleep: async () => {}, now: () => 0 };

let fleetHome: string;
beforeEach(() => {
  fleetHome = join(base, `fleet-home-${seq++}`);
  mkdirSync(fleetHome, { recursive: true });
  process.env[FLEET_HOME_ENV] = fleetHome;
  delete process.env[SKILLS_DIR_ENV];
});

describe("skills field on Tasks and agent cards", () => {
  test("task add, set, show and clear manage skills and refuse non-tasks or bad names", async () => {
    const repo = await freshRepo(fleetHome);

    const added = await runCli(
      "task",
      "add",
      "--root",
      repo,
      "--parent",
      SHIP,
      "--title",
      "Build with skills",
      "--skills",
      "tdd, code-review, tdd",
    );
    expect(added.code).toBe(0);
    // The last line is `added <id>`; a suggested agent template comes before it (P23.SS1.SH1.T7).
    const tid = (added.out.trim().split("\n").at(-1) ?? "")
      .replace("added ", "")
      .trim();
    expect(readPlan(repo)?.items.find((i) => i.id === tid)?.skills).toEqual([
      "tdd",
      "code-review",
    ]);

    const shown = await runCli("task", "show", "--root", repo, tid);
    expect(shown.code).toBe(0);
    expect(shown.out).toContain("skills: tdd, code-review");

    const updated = await runCli(
      "task",
      "set",
      "--root",
      repo,
      tid,
      "--skills",
      "grilling",
    );
    expect(updated.code).toBe(0);
    expect(updated.out).toContain(`updated ${tid}: skills`);
    expect(readPlan(repo)?.items.find((i) => i.id === tid)?.skills).toEqual([
      "grilling",
    ]);

    const cleared = await runCli(
      "task",
      "set",
      "--root",
      repo,
      tid,
      "--skills",
      "none",
    );
    expect(cleared.code).toBe(0);
    expect(
      readPlan(repo)?.items.find((i) => i.id === tid)?.skills,
    ).toBeUndefined();

    // Non-task levels cannot hold skills.
    const epicSet = await runCli(
      "plan",
      "set",
      "--root",
      repo,
      "P1",
      "--skills",
      "tdd",
    );
    expect(epicSet.code).toBe(1);
    expect(epicSet.err).toContain("tasks only");

    // Path traversal or slashes are rejected on Tasks and agent cards.
    const badTask = await runCli(
      "task",
      "set",
      "--root",
      repo,
      tid,
      "--skills",
      "../secret",
    );
    expect(badTask.code).toBe(1);
    expect(badTask.err).toContain("invalid skill name");

    await runCli("agent", "join", "builder");
    const badCard = await runCli("agent", "card", "builder", "--skills", "a/b");
    expect(badCard.code).toBe(1);
    expect(badCard.err).toContain("invalid skill name");

    const goodCard = await runCli(
      "agent",
      "card",
      "builder",
      "--skills",
      "tdd, grilling, tdd",
    );
    expect(goodCard.code).toBe(0);
    expect(goodCard.out).toContain("skills tdd, grilling");
  });

  test("validatePlan checks Task skills and rejects skills on non-tasks", () => {
    const badPlan = structuredClone(PLAN);
    const task = badPlan.items.find((i) => i.id === TASK);
    if (task) task.skills = ["../escape"];
    expect(validatePlan(badPlan).join("\n")).toContain("invalid skill name");

    const onEpic = structuredClone(PLAN);
    const epic = onEpic.items.find((i) => i.level === "epic");
    if (epic) epic.skills = ["tdd"];
    expect(validatePlan(onEpic).join("\n")).toContain("only a task");
  });

  test("plan merge unions skills added on two machines", () => {
    const basePlan = structuredClone(PLAN);
    const tBase = basePlan.items.find((i) => i.id === TASK);
    if (tBase) tBase.skills = ["shared"];
    const ours = structuredClone(basePlan);
    const theirs = structuredClone(basePlan);
    const tOurs = ours.items.find((i) => i.id === TASK);
    const tTheirs = theirs.items.find((i) => i.id === TASK);
    if (tOurs) tOurs.skills = ["shared", "from-mac"];
    if (tTheirs) tTheirs.skills = ["shared", "from-pc"];

    const merged = mergePlans(basePlan, ours, theirs, { machine: "mac" });
    expect(merged.added).toEqual([]);
    expect(merged.plan.items.find((i) => i.id === TASK)?.skills).toEqual([
      "shared",
      "from-mac",
      "from-pc",
    ]);
  });
});

describe("dispatch copies skills into the Berth", () => {
  test("a Task naming a skill gets it in its Berth at dispatch and keeps git status clean", async () => {
    const repo = await freshRepo(fleetHome);
    const lib = join(base, `lib-${seq++}`);
    writeSkill(lib, "tdd", {
      extraFiles: { "references/checklist.md": "# TDD checklist\n" },
    });
    // Also place a symlinked skill in the library to verify dereferenced copy.
    const external = join(base, `ext-skill-${seq++}`);
    writeSkill(external, "linked-skill");
    symlinkSync(
      join(external, "linked-skill"),
      join(lib, "linked-skill"),
      "junction",
    );

    const set = await runCli(
      "task",
      "set",
      "--root",
      repo,
      TASK,
      "--skills",
      "tdd, linked-skill",
    );
    expect(set.code).toBe(0);

    const core = fakeCore();
    const res = await dispatchTask(
      core.client,
      { task: TASK, repo, kind: "build", shipClass: CLAUDE },
      {
        home: base,
        fleetHome,
        skillsDir: lib,
        ledger: LEDGER,
        ...NO_SLEEP,
      },
    );

    expect(res.skills).toEqual(["tdd", "linked-skill"]);
    expect(res.skillsDir).toBe(join(res.berth.path, ".claude", "skills"));
    expect(
      existsSync(join(res.berth.path, ".claude", "skills", "tdd", "SKILL.md")),
    ).toBe(true);
    expect(
      readFileSync(
        join(
          res.berth.path,
          ".claude",
          "skills",
          "tdd",
          "references",
          "checklist.md",
        ),
        "utf8",
      ),
    ).toBe("# TDD checklist\n");
    expect(
      existsSync(
        join(res.berth.path, ".claude", "skills", "linked-skill", "SKILL.md"),
      ),
    ).toBe(true);

    // Copied skills never dirty the Berth's git status.
    expect(isClean(res.berth.path)).toBe(true);
    expect(git(res.berth.path, "status", "--porcelain")).toBe("");

    // Brief and ledger record the skills.
    expect(core.sentBrief).toContain("skills: tdd, linked-skill");
    const rec = readLedger(
      join(repo, ".fleet", "ledger", "events.jsonl"),
    ).records.find((r) => r.kind === DISPATCH_EVENT);
    expect(rec?.data?.skills).toEqual(["tdd", "linked-skill"]);
  });

  test("Codex copies skills into .agents/skills and merges Task + agent card skills", async () => {
    const repo = await freshRepo(fleetHome);
    const lib = join(base, `lib-${seq++}`);
    writeSkill(lib, "task-skill");
    writeSkill(lib, "card-skill");
    writeSkill(lib, "shared-skill");

    // Configure library through settings.json `skills_dir`.
    writeFleetSettings(fleetHome, {
      ...defaultFleetSettings(),
      skills_dir: lib,
    });

    await runCli("agent", "join", "specialist");
    await runCli(
      "agent",
      "card",
      "specialist",
      "--skills",
      "shared-skill, card-skill",
    );
    await runCli(
      "task",
      "set",
      "--root",
      repo,
      TASK,
      "--assignee",
      "specialist",
      "--skills",
      "task-skill, shared-skill",
    );

    const core = fakeCore();
    const res = await dispatchTask(
      core.client,
      { task: TASK, repo, kind: "build", shipClass: CODEX },
      { home: base, fleetHome, ledger: LEDGER, ...NO_SLEEP },
    );

    expect(res.skills).toEqual(["task-skill", "shared-skill", "card-skill"]);
    expect(res.skillsDir).toBe(join(res.berth.path, ".agents", "skills"));
    for (const s of ["task-skill", "shared-skill", "card-skill"]) {
      expect(
        existsSync(join(res.berth.path, ".agents", "skills", s, "SKILL.md")),
      ).toBe(true);
    }
    expect(isClean(res.berth.path)).toBe(true);
  });

  test("re-dispatching into a reused Berth refreshes skills from the library", async () => {
    const repo = await freshRepo(fleetHome);
    const lib = join(base, `lib-${seq++}`);
    writeSkill(lib, "evolving", {
      content:
        "---\nname: evolving\ndescription: v1\n---\n\nVersion one body.\n",
    });
    await runCli("task", "set", "--root", repo, TASK, "--skills", "evolving");

    const first = await dispatchTask(
      fakeCore().client,
      { task: TASK, repo, kind: "build", shipClass: CLAUDE },
      { home: base, fleetHome, skillsDir: lib, ledger: LEDGER, ...NO_SLEEP },
    );
    expect(
      readFileSync(
        join(first.berth.path, ".claude", "skills", "evolving", "SKILL.md"),
        "utf8",
      ),
    ).toContain("Version one body.");

    // Return the berth for reuse, update the skill in the library, dispatch again.
    returnBerth(repo, TASK, { home: base });
    writeSkill(lib, "evolving", {
      content:
        "---\nname: evolving\ndescription: v2\n---\n\nVersion two body.\n",
    });

    const second = await dispatchTask(
      fakeCore().client,
      { task: TASK, repo, kind: "build", shipClass: CLAUDE },
      { home: base, fleetHome, skillsDir: lib, ledger: LEDGER, ...NO_SLEEP },
    );
    expect(second.berth.action).toBe("reused");
    expect(
      readFileSync(
        join(second.berth.path, ".claude", "skills", "evolving", "SKILL.md"),
        "utf8",
      ),
    ).toContain("Version two body.");
  });

  test("a missing skill fails dispatch with a clear reason and creates no Berth", async () => {
    const repo = await freshRepo(fleetHome);
    const lib = join(base, `lib-${seq++}`);
    mkdirSync(lib, { recursive: true });
    await runCli("task", "set", "--root", repo, TASK, "--skills", "ghost");

    const core = fakeCore();
    let caught: unknown;
    try {
      await dispatchTask(
        core.client,
        { task: TASK, repo, kind: "build", shipClass: CLAUDE },
        { home: base, fleetHome, skillsDir: lib, ledger: LEDGER, ...NO_SLEEP },
      );
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(DispatchError);
    expect((caught as DispatchError).kind).toBe("missing_skill");
    expect((caught as DispatchError).message).toContain('skill "ghost"');
    expect((caught as DispatchError).message).toContain(`task ${TASK}`);
    expect((caught as DispatchError).message).toContain(lib);
    expect(listBerths(repo, { home: base })).toEqual([]);
    expect(core.live).toBeUndefined();
  });

  test("a missing skill on an assigned agent card or a folder missing SKILL.md fails dispatch via CLI", async () => {
    const repo = await freshRepo(fleetHome);
    const lib = join(base, `lib-${seq++}`);
    writeSkill(lib, "incomplete", { skipSkillMd: true });

    await runCli("agent", "join", "reviewer");
    await runCli(
      "agent",
      "card",
      "reviewer",
      "--skills",
      "incomplete, missing-one",
    );
    await runCli("task", "set", "--root", repo, TASK, "--assignee", "reviewer");

    const out: string[] = [];
    const err: string[] = [];
    const code = await runDispatchCommand(
      [TASK, "--root", repo, "--no-window"],
      {
        out: (l) => out.push(l),
        err: (l) => err.push(l),
        home: base,
        skillsDir: lib,
        connect: async () => fakeSession(),
        homePull: async () => ({ state: "skipped", line: "" }),
      },
    );

    expect(code).toBe(1);
    const msg = err.join("\n");
    expect(msg).toContain("missing_skill");
    expect(msg).toContain('skill "incomplete"');
    expect(msg).toContain("missing SKILL.md");
    expect(msg).toContain('skill "missing-one"');
    expect(msg).toContain("agent card reviewer");
    expect(listBerths(repo, { home: base })).toEqual([]);
  });

  test("fleetctl dispatch CLI copies named skills via FLEET_SKILLS_DIR and reports them in --json", async () => {
    const repo = await freshRepo(fleetHome);
    const lib = join(base, `lib-${seq++}`);
    writeSkill(lib, "cli-skill");
    await runCli("task", "set", "--root", repo, TASK, "--skills", "cli-skill");

    process.env[SKILLS_DIR_ENV] = lib;
    const out: string[] = [];
    const err: string[] = [];
    const code = await runDispatchCommand(
      [TASK, "--root", repo, "--no-window", "--json"],
      {
        out: (l) => out.push(l),
        err: (l) => err.push(l),
        home: base,
        connect: async () => fakeSession(),
        homePull: async () => ({ state: "skipped", line: "" }),
      },
    );

    expect(code).toBe(0);
    const parsed = JSON.parse(out.join("\n")) as {
      berth: { path: string };
      skills?: string[];
      skillsDir?: string;
    };
    expect(parsed.skills).toEqual(["cli-skill"]);
    expect(parsed.skillsDir).toBe(join(parsed.berth.path, ".claude", "skills"));
    expect(
      existsSync(
        join(parsed.berth.path, ".claude", "skills", "cli-skill", "SKILL.md"),
      ),
    ).toBe(true);
    expect(isClean(parsed.berth.path)).toBe(true);
  });

  test("skillsLibraryDirs respects explicit dir, FLEET_SKILLS_DIR, settings.skills_dir and default user dirs", () => {
    const fakeHome = join(base, `user-home-${seq++}`);
    const fakeFleet = join(base, `user-fleet-${seq++}`);
    mkdirSync(fakeFleet, { recursive: true });

    // Default user folders when nothing is configured.
    const defaults = skillsLibraryDirs({
      builtinDir: null,
      platform: "darwin",
      home: fakeHome,
      fleetHome: fakeFleet,
      env: {},
    });
    expect(defaults.map((d) => d.replaceAll("\\", "/"))).toEqual(
      [
        join(fakeHome, ".agents", "skills"),
        join(fakeHome, ".claude", "skills"),
        join(fakeFleet, "skills"),
      ].map((d) => d.replaceAll("\\", "/")),
    );

    // settings.skills_dir overrides defaults and expands ~.
    writeFleetSettings(fakeFleet, {
      ...defaultFleetSettings("darwin"),
      skills_dir: "~/my-skills",
    });
    expect(
      skillsLibraryDirs({
        builtinDir: null,
        platform: "darwin",
        home: fakeHome,
        fleetHome: fakeFleet,
        env: {},
      }).map((d) => d.replaceAll("\\", "/")),
    ).toEqual([join(fakeHome, "my-skills").replaceAll("\\", "/")]);

    // FLEET_SKILLS_DIR overrides settings.skills_dir.
    expect(
      skillsLibraryDirs({
        builtinDir: null,
        platform: "darwin",
        home: fakeHome,
        fleetHome: fakeFleet,
        env: { [SKILLS_DIR_ENV]: "/lib/one:/lib/two" },
      }),
    ).toEqual(["/lib/one", "/lib/two"]);

    // The built-in folder is searched last, after every other place.
    expect(
      skillsLibraryDirs({
        builtinDir: "/builtin",
        platform: "darwin",
        home: fakeHome,
        fleetHome: fakeFleet,
        env: { [SKILLS_DIR_ENV]: "/lib/one" },
      }),
    ).toEqual(["/lib/one", "/builtin"]);
  });

  test("a built-in skill is copied into the Berth, and the owner's library copy wins over it", async () => {
    const repo = await freshRepo(fleetHome);
    const lib = join(base, `lib-${seq++}`);
    mkdirSync(lib, { recursive: true });
    const builtin = join(base, `builtin-${seq++}`);
    const body = (who: string) =>
      `---\nname: decisions\ndescription: ${who}.\n---\n\n${who} copy\n`;
    writeSkill(builtin, "decisions", { content: body("builtin") });
    const set = await runCli(
      "task",
      "set",
      "--root",
      repo,
      TASK,
      "--skills",
      "decisions",
    );
    expect(set.code).toBe(0);

    const dispatchOnce = async (): Promise<string> => {
      const res = await dispatchTask(
        fakeCore().client,
        { task: TASK, repo, kind: "build", shipClass: CLAUDE },
        {
          home: base,
          fleetHome,
          skillsDir: lib,
          builtinSkillsDir: builtin,
          ledger: LEDGER,
          ...NO_SLEEP,
        },
      );
      return readFileSync(
        join(res.berth.path, ".claude", "skills", "decisions", "SKILL.md"),
        "utf8",
      );
    };
    expect(await dispatchOnce()).toContain("builtin copy");

    writeSkill(lib, "decisions", { content: body("owner") });
    const second = await dispatchOnce();
    expect(second).toContain("owner copy");
    expect(second).not.toContain("builtin copy");
  });
});

// The built-in machine template names the owner's three plain skills, and lint looks plain names up in the library.
function writeMachineSkills(lib: string): void {
  for (const name of ["prm-rules", "decide-as-prm", "write-as-prm"])
    writeSkill(lib, name);
}

describe("fleetctl lint skills checks named skills", () => {
  // The built-in agent templates name plugin skills (builder: mattpocock-skills:tdd); `lint skills` looks
  // them up under the home folder's plugin cache. A fixture home holds one, so these tests do not depend
  // on which plugins this machine has, and the real home is put back after each test.
  const HOME_VARS = ["HOME", "USERPROFILE"] as const;
  let savedHome: Array<string | undefined> = [];
  beforeEach(() => {
    const fixture = join(base, `plugin-home-${seq++}`);
    const skill = join(
      fixture,
      ".claude/plugins/cache/market/mattpocock-skills/1.0.0/skills/tdd",
    );
    mkdirSync(skill, { recursive: true });
    writeFileSync(
      join(skill, "SKILL.md"),
      "---\nname: tdd\ndescription: fixture\n---\nbody\n",
    );
    savedHome = HOME_VARS.map((k) => process.env[k]);
    for (const k of HOME_VARS) process.env[k] = fixture;
  });
  afterEach(() => {
    HOME_VARS.forEach((k, i) => {
      const was = savedHome[i];
      if (was === undefined) delete process.env[k];
      else process.env[k] = was;
    });
  });

  test("passes when every skill named on Tasks and agent cards exists and is valid", async () => {
    const repo = await freshRepo(fleetHome);
    const lib = join(base, `lib-${seq++}`);
    writeMachineSkills(lib);
    writeSkill(lib, "tdd");
    writeSkill(lib, "code-review");

    await runCli("task", "set", "--root", repo, TASK, "--skills", "tdd");
    await runCli("agent", "join", "builder");
    await runCli("agent", "card", "builder", "--skills", "code-review");

    const r = await runCli(
      "lint",
      "skills",
      "--root",
      repo,
      "--skills-dir",
      lib,
    );
    expect(r.code).toBe(0);
    expect(r.err).toBe("");
    expect(r.out).toContain("skill ok: tdd");
    expect(r.out).toContain("skill ok: code-review");
  });

  test("fails when a Task or agent card names a missing or invalid skill", async () => {
    const repo = await freshRepo(fleetHome);
    const lib = join(base, `lib-${seq++}`);
    writeSkill(lib, "broken", {
      content:
        "---\nname: broken\ndescription: bad command\n---\n\nRun `fleetctl warp-drive`.\n",
    });

    await runCli(
      "task",
      "set",
      "--root",
      repo,
      TASK,
      "--skills",
      "broken, absent-task-skill",
    );
    await runCli("agent", "join", "builder");
    await runCli("agent", "card", "builder", "--skills", "absent-card-skill");

    const r = await runCli(
      "lint",
      "skills",
      "--root",
      repo,
      "--skills-dir",
      lib,
    );
    expect(r.code).toBe(1);
    expect(r.err).toContain("fleetctl warp-drive: no such command");
    expect(r.err).toContain(`task ${TASK}`);
    expect(r.err).toContain('skill "absent-task-skill"');
    expect(r.err).toContain('skill "absent-card-skill"');
    expect(r.err).toContain("agent card builder");
  });

  test("supports --task, --agent, FLEET_SKILLS_DIR, empty named set and multi-line front matter", async () => {
    const repo = await freshRepo(fleetHome);
    const lib = join(base, `lib-${seq++}`);
    writeMachineSkills(lib);
    writeSkill(lib, "good-skill", {
      content:
        "---\nname: good-skill\ndescription: >\n  A multi-line description\n  that still passes lint.\n---\n\nBody text.\n",
    });
    expect(
      lintSkillText(
        readFileSync(join(lib, "good-skill", "SKILL.md"), "utf8"),
        "good-skill",
      ),
    ).toEqual([]);

    // No skills named yet: exits 0 cleanly.
    const empty = await runCli(
      "lint",
      "skills",
      "--root",
      repo,
      "--skills-dir",
      lib,
    );
    expect(empty.code).toBe(0);
    expect(empty.out).toContain("no skills named");

    // Scope to a single Task (including its assigned agent card's skills) while another card is broken.
    await runCli("agent", "join", "good-agent");
    await runCli("agent", "card", "good-agent", "--skills", "good-skill");
    await runCli("agent", "join", "bad-agent");
    await runCli("agent", "card", "bad-agent", "--skills", "missing-skill");
    await runCli(
      "task",
      "set",
      "--root",
      repo,
      TASK,
      "--assignee",
      "good-agent",
    );

    process.env[SKILLS_DIR_ENV] = lib;
    const onlyTask = await runCli(
      "lint",
      "skills",
      "--root",
      repo,
      "--task",
      TASK,
    );
    expect(onlyTask.code).toBe(0);
    expect(onlyTask.out).toContain("skill ok: good-skill");

    const onlyBadAgent = await runCli("lint", "skills", "--agent", "bad-agent");
    expect(onlyBadAgent.code).toBe(1);
    expect(onlyBadAgent.err).toContain('skill "missing-skill"');
    expect(onlyBadAgent.err).toContain("agent card bad-agent");
  });
});
