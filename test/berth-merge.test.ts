// Plan task P1.SS2.SH1.T5: `fleetctl berth merge <task>` merges a Task's berth branch into the
// repository's default branch with the same checks as `ship merge` into the default branch.
// Throwaway repositories and a throwaway FLEET_HOME in a temporary folder.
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
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { getBerth, returnBerth } from "../src/berth.ts";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import {
  acceptItem,
  addItem,
  findItem,
  requirePlan,
} from "../src/plan-store.ts";
import { launchShip } from "../src/ship.ts";
import { resetSharedStore, setExecHandler } from "./herdr-mod-mock.ts";

setDefaultTimeout(120_000);
const prevFleetHome = process.env.FLEET_HOME;
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-berth-merge-")));
process.env.FLEET_HOME = join(base, "home");
afterAll(() => {
  if (prevFleetHome === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = prevFleetHome;
  rmSync(base, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

async function cli(args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(
    args,
    (l) => out.push(l),
    (l) => err.push(l),
  );
  return { code, out, err };
}

/** What a merge says, without the note on an accept that names no commit (task P29.SS2.SH1.T1). */
const merged = (out: string[]) =>
  out.filter((l) => !l.startsWith("note: the accept of t1 on "));

function lf(file: string): string {
  return readFileSync(file, "utf8").replace(/\r\n/g, "\n");
}

function onMain(repo: string, file: string, text: string): void {
  writeFileSync(join(repo, file), text);
  git(repo, "add", file);
  git(repo, "commit", "-q", "-m", `main ${file}`);
}

function work(
  repo: string,
  task: string,
  files: Record<string, string>,
  ship?: string,
): string {
  const { berth } = getBerth(repo, task, ship ? { ship } : {});
  for (const [f, text] of Object.entries(files))
    writeFileSync(join(berth.path, f), text);
  git(berth.path, "add", ...Object.keys(files));
  git(berth.path, "commit", "-q", "-m", `work ${task}`);
  return berth.path;
}

let seq = 0;
async function repoWithTask(
  opts: { policy?: string; accepted?: boolean; launched?: boolean } = {},
): Promise<string> {
  const { policy, accepted = true, launched = false } = opts;
  const repo = join(base, `repo${seq++}`);
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.invalid");
  git(repo, "config", "user.name", "t");
  writeFileSync(join(repo, "a.txt"), "a\n");
  git(repo, "add", "a.txt");
  git(repo, "commit", "-q", "-m", "init");
  commission(repo);
  if (policy !== undefined)
    writeFileSync(
      join(repo, ".fleet", "ops.toml"),
      `${readFileSync(join(repo, ".fleet", "ops.toml"), "utf8")}\n[merge]\npolicy = "${policy}"\n`,
    );
  writeFileSync(
    join(repo, ".fleet", "ledger", "plan.json"),
    `${JSON.stringify({ title: "t", project: "p", labels: { epic: "Planet", feature: "Space Station", sprint: "Ship", task: "Task", item: "Target" }, items: [] })}\n`,
  );
  await addItem(repo, { level: "epic", id: "P1", title: "Planet" });
  await addItem(repo, {
    level: "feature",
    id: "SS1",
    parent: "P1",
    title: "S",
  });
  await addItem(repo, {
    level: "sprint",
    id: "s1",
    parent: "SS1",
    title: "Ship",
  });
  await addItem(repo, {
    level: "task",
    id: "t1",
    parent: "s1",
    title: "Add the one file",
  });
  if (launched) await launchShip(repo, "s1");
  // No branch is here yet, so this accept names no commit, like one from an older fleetctl: a merge says so in a note.
  if (accepted) await acceptItem(repo, "t1", "accepted for the test");
  return repo;
}

describe("fleetctl berth merge", () => {
  test("fast-forwards default branch, keeps task branch, marks task done, and records ship.merge", async () => {
    const repo = await repoWithTask();
    work(repo, "t1", { "one.txt": "1\n" });
    const r = await cli(["berth", "merge", "t1", "--repo", repo]);
    expect(r.err).toEqual([]);
    expect(r.code).toBe(0);
    const tip = git(repo, "rev-parse", "fleet/cmd/t1");
    expect(merged(r.out)).toEqual([`merged fleet/cmd/t1 into main (${tip})`]);
    expect(git(repo, "rev-parse", "main")).toBe(tip);
    expect(lf(join(repo, "one.txt"))).toBe("1\n");
    expect(git(repo, "status", "--porcelain")).toBe("");
    expect(findItem(requirePlan(repo), "t1").status).toBe("done");
    expect(readLedger(ledgerPath(repo)).records.map((x) => x.kind)).toContain(
      "ship.merge",
    );
    // Second run is a no-op.
    const again = await cli(["berth", "merge", "t1", "--repo", repo]);
    expect(again.code).toBe(0);
    expect(again.out).toEqual(["fleet/cmd/t1 is already part of main"]);
  });

  test("refuses an unaccepted task, names fleetctl task accept, and moves nothing", async () => {
    const repo = await repoWithTask({ accepted: false });
    work(repo, "t1", { "one.txt": "1\n" });
    const before = git(repo, "rev-parse", "main");
    const r = await cli(["berth", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("fleetctl task accept t1");
    expect(git(repo, "rev-parse", "main")).toBe(before);
    expect(findItem(requirePlan(repo), "t1").status).not.toBe("done");
  });

  test("refuses a berth with uncommitted changes and moves nothing", async () => {
    const repo = await repoWithTask();
    const berthPath = work(repo, "t1", { "one.txt": "1\n" });
    writeFileSync(join(berthPath, "dirty.txt"), "not committed\n");
    const before = git(repo, "rev-parse", "main");
    const r = await cli(["berth", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("uncommitted changes");
    expect(git(repo, "rev-parse", "main")).toBe(before);
    expect(findItem(requirePlan(repo), "t1").status).not.toBe("done");
  });

  test("respects merge.policy: fast-forward refuses moved main, merge-commit and squash merge, pull-request refuses", async () => {
    // fast-forward when main moved on
    const ffRepo = await repoWithTask({ policy: "fast-forward" });
    work(ffRepo, "t1", { "one.txt": "1\n" });
    onMain(ffRepo, "other.txt", "o\n");
    const beforeFf = git(ffRepo, "rev-parse", "main");
    const rFf = await cli(["berth", "merge", "t1", "--repo", ffRepo]);
    expect(rFf.code).toBe(1);
    expect(rFf.err.join("\n")).toContain("moved on");
    expect(git(ffRepo, "rev-parse", "main")).toBe(beforeFf);

    // merge-commit
    const mcRepo = await repoWithTask({ policy: "merge-commit" });
    work(mcRepo, "t1", { "one.txt": "1\n" });
    onMain(mcRepo, "other.txt", "o\n");
    const rMc = await cli(["berth", "merge", "t1", "--repo", mcRepo]);
    expect(rMc.code).toBe(0);
    expect(
      git(mcRepo, "rev-list", "--parents", "-n", "1", "main").split(" "),
    ).toHaveLength(3);
    expect(lf(join(mcRepo, "one.txt"))).toBe("1\n");
    expect(lf(join(mcRepo, "other.txt"))).toBe("o\n");

    // squash
    const sqRepo = await repoWithTask({ policy: "squash" });
    work(sqRepo, "t1", { "one.txt": "1\n" });
    onMain(sqRepo, "other.txt", "o\n");
    const rSq = await cli(["berth", "merge", "t1", "--repo", sqRepo]);
    expect(rSq.code).toBe(0);
    expect(
      git(sqRepo, "rev-list", "--parents", "-n", "1", "main").split(" "),
    ).toHaveLength(2);
    expect(git(sqRepo, "log", "-1", "--format=%s", "main")).toBe(
      "t1: Add the one file",
    );

    // pull-request
    const prRepo = await repoWithTask({ policy: "pull-request" });
    work(prRepo, "t1", { "one.txt": "1\n" });
    const rPr = await cli(["berth", "merge", "t1", "--repo", prRepo]);
    expect(rPr.code).toBe(1);
    expect(rPr.err.join("\n")).toContain("pull-request");
  });

  test("refuses on conflict, names the file, records ship.merge-refused, and supports --json errors", async () => {
    const repo = await repoWithTask({ policy: "merge-commit" });
    work(repo, "t1", { "a.txt": "theirs\n" });
    onMain(repo, "a.txt", "mine\n");
    const before = git(repo, "rev-parse", "main");
    const r = await cli(["berth", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("a.txt");
    expect(git(repo, "rev-parse", "main")).toBe(before);
    expect(findItem(requirePlan(repo), "t1").status).not.toBe("done");
    expect(readLedger(ledgerPath(repo)).records.map((x) => x.kind)).toContain(
      "ship.merge-refused",
    );

    const rj = await cli(["berth", "merge", "t1", "--repo", repo, "--json"]);
    expect(rj.code).toBe(1);
    const parsed = JSON.parse(rj.err[0] as string) as {
      error: { kind: string; files: string[] };
    };
    expect(parsed.error.kind).toBe("conflict");
    expect(parsed.error.files).toEqual(["a.txt"]);
  });

  test("guards the default branch copy: refuses uncommitted tracked edits and mid-rebase; allows non-colliding untracked file", async () => {
    const repo = await repoWithTask();
    work(repo, "t1", { "one.txt": "1\n" });
    writeFileSync(join(repo, "a.txt"), "edited\n");
    const before = git(repo, "rev-parse", "main");
    const dirty = await cli(["berth", "merge", "t1", "--repo", repo]);
    expect(dirty.code).toBe(1);
    expect(dirty.err.join("\n")).toContain("not committed");
    expect(git(repo, "rev-parse", "main")).toBe(before);
    git(repo, "checkout", "--", "a.txt");

    writeFileSync(join(repo, "notes.txt"), "mine\n");
    const ok = await cli(["berth", "merge", "t1", "--repo", repo, "--json"]);
    expect(ok.code).toBe(0);
    const body = JSON.parse(ok.out[0] as string) as {
      outcome: string;
      branch: string;
    };
    expect(body.outcome).toBe("merged");
    expect(body.branch).toBe("main");
    expect(lf(join(repo, "notes.txt"))).toBe("mine\n");
    expect(lf(join(repo, "one.txt"))).toBe("1\n");
  });

  test("works on a pruned berth (branch kept) and on a task whose Ship is launched (still merges into default branch)", async () => {
    const prunedRepo = await repoWithTask();
    work(prunedRepo, "t1", { "one.txt": "1\n" });
    returnBerth(prunedRepo, "t1", { discard: true });
    const rp = await cli(["berth", "merge", "t1", "--repo", prunedRepo]);
    expect(rp.code).toBe(0);
    expect(lf(join(prunedRepo, "one.txt"))).toBe("1\n");

    const launchedRepo = await repoWithTask({ launched: true });
    work(launchedRepo, "t1", { "one.txt": "1\n" }, "s1");
    const rl = await cli(["berth", "merge", "t1", "--repo", launchedRepo]);
    expect(rl.code).toBe(0);
    expect(merged(rl.out)[0]).toContain("into main");
    expect(lf(join(launchedRepo, "one.txt"))).toBe("1\n");
  });

  test("hp worktree merge routes to berth merge", async () => {
    const repo = await repoWithTask();
    work(repo, "t1", { "one.txt": "1\n" });
    const r = await cli(["hp", "worktree", "merge", "t1", "--repo", repo]);
    expect(r.code).toBe(0);
    expect(merged(r.out)[0]).toContain("merged fleet/cmd/t1 into main");
    expect(lf(join(repo, "one.txt"))).toBe("1\n");
  });
});

describe("the screen's Merge control", () => {
  const modDir = join(import.meta.dir, "..", "mods", "fleet-view");
  const cliPath = join(import.meta.dir, "..", "src", "cli.ts");
  const verbs = (
    JSON.parse(
      readFileSync(
        join(import.meta.dir, "..", "docs", "verb-map.json"),
        "utf8",
      ),
    ) as { commands: { hp: string; status: string }[] }
  ).commands;
  let lib: {
    engineHas: (...p: string[]) => boolean;
    formAvailable: (kind: string) => boolean;
    isReadCall: (p: string[]) => boolean;
    toFleetctlCalls: (
      p: unknown[],
      o: Record<string, unknown>,
      resolve?: (slug: string) => unknown,
    ) => { positional: string[]; options: Record<string, unknown> }[];
    hp: (
      p: unknown[],
      o?: Record<string, unknown>,
    ) => Promise<{ ok: boolean; out: string; err: string }>;
    listProjects: () => Promise<{ slug: string; name: string; path: string }[]>;
    clearSpacedockCache: () => void;
  };
  beforeAll(async () => {
    lib = (await import(pathToFileURL(join(modDir, "lib.js")).href)) as never;
  });

  test("the verb map marks `worktree merge` implemented and the control is shown, while password controls stay hidden", () => {
    expect(verbs.find((r) => r.hp === "worktree merge")?.status).toBe(
      "implemented",
    );
    expect(lib.engineHas("worktree", "merge")).toBe(true);
    expect(lib.isReadCall(["berth", "merge", "t1"])).toBe(false);
    for (const b of ["add", "set", "sudo", "password", "trust"]) {
      expect(lib.engineHas("vm", b)).toBe(false);
      expect(verbs.find((r) => r.hp === `vm ${b}`)?.status).toBe("planned");
    }
    for (const f of [
      "vm-add",
      "vm-import",
      "vm-edit",
      "vm-sudo",
      "vm-password",
    ])
      expect(lib.formAvailable(f)).toBe(false);
  });

  test("toFleetctlCalls translates `worktree merge` to `berth merge --repo`, routing remote fleets with --fleet", () => {
    const localSd = { name: "app", path: "/work/app", fleet: "local" };
    expect(
      lib.toFleetctlCalls(
        ["worktree", "merge", "t1"],
        { p: "local:app", as: "ty" },
        () => localSd,
      ),
    ).toEqual([
      { positional: ["berth", "merge", "t1"], options: { repo: "/work/app" } },
    ]);

    const remoteSd = { name: "app", path: "W:/work/app", fleet: "pc-main" };
    expect(
      lib.toFleetctlCalls(
        ["worktree", "merge", "t1"],
        { p: "pc-main:app", as: "ty" },
        () => remoteSd,
      ),
    ).toEqual([
      {
        positional: ["--fleet", "pc-main", "berth", "merge", "t1"],
        options: { repo: "W:/work/app" },
      },
    ]);
  });

  test("the screen's `hp(['worktree', 'merge', id])` enforces acceptance and merges through the real CLI", async () => {
    const repo = await repoWithTask({ accepted: false });
    work(repo, "t1", { "screen.txt": "merged from screen\n" });
    resetSharedStore();
    lib.clearSpacedockCache();
    setExecHandler(async (_cmd, args = []) => {
      if (args[0] === "fleet" && args[1] === "ls")
        return { code: 1, stdout: "", stderr: "no core" };
      const r = spawnSync(process.execPath, [cliPath, ...args], {
        encoding: "utf8",
        env: {
          ...process.env,
          FLEET_HOME: process.env.FLEET_HOME,
          FLEET_AGENT: "",
        },
        stdio: ["ignore", "pipe", "pipe"],
        cwd: repo,
      });
      return {
        code: r.status ?? 1,
        stdout: r.stdout ?? "",
        stderr: r.stderr ?? "",
      };
    });
    const proj = (await lib.listProjects()).find((x) => x.path === repo);
    expect(proj).toBeDefined();
    const slug = proj?.slug as string;

    const refused = await lib.hp(["worktree", "merge", "t1"], {
      p: slug,
      as: "ty",
    });
    expect(refused.ok).toBe(false);
    expect(refused.err).toContain("fleetctl task accept t1");

    await acceptItem(repo, "t1", "approved for screen merge");
    const merged = await lib.hp(["worktree", "merge", "t1"], {
      p: slug,
      as: "ty",
    });
    expect(merged.ok).toBe(true);
    expect(merged.out).toContain("merged fleet/cmd/t1 into main");
    expect(lf(join(repo, "screen.txt"))).toBe("merged from screen\n");
    expect(findItem(requirePlan(repo), "t1").status).toBe("done");
  });

  test("taskpanel confirms merge with a second click and actions marks Merge as danger", () => {
    const tp = readFileSync(join(modDir, "taskpanel.js"), "utf8");
    expect(tp).toContain("mp-tp-merge");
    expect(tp).toContain("Confirm merge");
    expect(tp).not.toMatch(/\balert\(|\bconfirm\(/);
    // The notice is cut to one line, so the panel keeps the whole refusal (P30.SS2.SH1.T5).
    expect(tp).toContain('host.tpRefused = { key, text: String(r.err ?? "") }');
    expect(tp).toMatch(
      /"mp-tp-refused"[\s\S]{0,300}whitespace_normal\(\)\.child\(`Refused: \$\{host\.tpRefused\.text\}`\)/,
    );
    // The Overview shows the whole-app check's newest note in full, its parts on lines of their own.
    expect(tp).toMatch(
      /section\("Whole-app check"\)\)\s*\.children\(checkLines\(checked\?\.text\)/,
    );
    const body = tp.match(/export const checkLines = (.+);\n/)?.[1] as string;
    const checkLines = new Function(`return ${body}`)() as (
      t: string,
    ) => string[];
    expect(
      checkLines(
        "Whole-app check: commit abc on mac: 6 rows. Result: /a/b.json. Pictures: /a/b",
      ),
    ).toEqual([
      "commit abc on mac: 6 rows",
      "Result: /a/b.json",
      "Pictures: /a/b",
    ]);
    const acts = readFileSync(join(modDir, "actions.js"), "utf8");
    expect(acts).toContain('engineHas("worktree", "merge")');
    expect(acts).toContain('id: "merge", title: "Merge"');
  });
});
