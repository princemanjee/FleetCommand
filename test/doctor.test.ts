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
import { getBerth } from "../src/berth.ts";
import { EXCLUDE_ENTRY, commission } from "../src/commission.ts";
import {
  checkGitVersion,
  findDoctorFindings,
  parseGitVersion,
  runDoctor,
} from "../src/doctor.ts";
import { spacedockMirrorDir } from "../src/fleet-home.ts";
import { LEDGER_FILE, appendEvent, ledgerPath } from "../src/ledger.ts";
import { main } from "../src/cli.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-doctor-")));
process.env.FLEET_HOME = join(base, "fleet-home");
afterAll(() => rmSync(base, { recursive: true, force: true }));

const gitEnv: Record<string, string | undefined> = {
  ...process.env,
  GIT_CONFIG_COUNT: "0",
};
delete gitEnv.GIT_CONFIG_KEY_0;
delete gitEnv.GIT_CONFIG_VALUE_0;

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: gitEnv });
  if (r.error || r.status !== 0)
    throw new Error(`git ${args.join(" ")}: ${r.stderr ?? r.error?.message}`);
  return r.stdout;
}

let n = 0;
function sampleRepo(): string {
  const dir = join(base, `repo${n++}`);
  mkdirSync(dir);
  git(dir, "init", "-q");
  git(dir, "config", "user.email", "t@example.invalid");
  git(dir, "config", "user.name", "t");
  writeFileSync(join(dir, "a.txt"), "a\n");
  git(dir, "add", "a.txt");
  git(dir, "commit", "-q", "-m", "init");
  return dir;
}

function excludeFile(repo: string): string {
  return join(repo, ".git", "info", "exclude");
}

/** Drop the Fleet Command entry from the exclude file, as a hand or a cleanup would. */
function dropExcludeEntry(repo: string): void {
  const lines = readFileSync(excludeFile(repo), "utf8").split("\n");
  writeFileSync(
    excludeFile(repo),
    lines.filter((l) => l.trim() !== EXCLUDE_ENTRY).join("\n"),
  );
}

function kinds(repo: string): string[] {
  return findDoctorFindings(repo).map((f) => f.kind);
}

describe("doctor checks", () => {
  // Each `fleetctl doctor` run asks this machine's real REA (`rea --version`, `rea mcp doctor`): about 5 s on
  // the PC (P8.SS1.SH1.T65 measured 0.9 s + 4.1 s), so a test with two runs took 12.7 s alone and passed 15 s
  // under the full suite's load. Every test here that runs doctor through the CLI gets 30 s.
  test("a healthy commissioned repository has no findings", () => {
    const repo = sampleRepo();
    commission(repo);
    expect(kinds(repo)).toEqual([]);
    const out: string[] = [];
    expect(main(["doctor", repo], (l) => out.push(l))).toBe(0);
    // The REA section prints only with --rea or an Assimilation in the plan; it has its own tests.
    const repoLines = out.filter((l) => !l.startsWith("REA"));
    expect(repoLines).toHaveLength(2);
    expect(repoLines[0]).toContain("doctor ok");
    // P10.SS1.SH1.T8: doctor shows the base branch and where it comes from.
    expect(repoLines[1]).toMatch(/^base branch: /);
    expect(out.some((l) => l.startsWith("REA"))).toBe(false);
  }, 30000);

  test("a missing exclude entry is reported and --fix re-adds it", () => {
    const repo = sampleRepo();
    commission(repo);
    dropExcludeEntry(repo);
    const f = findDoctorFindings(repo);
    expect(f.map((x) => x.kind)).toEqual(["exclude"]);
    expect(f[0]?.line).toContain("missing exclude entry");
    expect(f[0]?.fixable).toBe(true);

    expect(main(["doctor", repo], () => {})).toBe(1);
    const out: string[] = [];
    expect(main(["doctor", repo, "--fix"], (l) => out.push(l))).toBe(0);
    expect(out.join("\n")).toContain("re-added the exclude entry");
    expect(readFileSync(excludeFile(repo), "utf8")).toContain(EXCLUDE_ENTRY);
    expect(kinds(repo)).toEqual([]);
    expect(git(repo, "status", "--porcelain")).toBe("");
  }, 30000);

  test("a missing ledger with an empty mirror is not a finding", () => {
    // Right after commission the ledger has no records yet, so there is nothing to lose.
    const repo = sampleRepo();
    commission(repo);
    rmSync(ledgerPath(repo), { force: true });
    expect(kinds(repo)).toEqual([]);
  }, 15000);

  test("a .fleet/ removed by git clean is reported in full and --fix repairs it", async () => {
    const repo = sampleRepo();
    commission(repo);
    const r = await appendEvent(repo, { kind: "ship.report", data: { i: 1 } });
    expect(r.mirrored).toBe(true);
    const mirrorLedger = join(spacedockMirrorDir(repo), LEDGER_FILE);
    const mirrorBytes = readFileSync(mirrorLedger);
    const opsBytes = readFileSync(join(repo, ".fleet", "ops.toml"));

    // `git clean -fdx` takes the whole silo; without a live berth there is no nested
    // repository for git to skip, so `.fleet/` is gone.
    git(repo, "clean", "-fdx");
    expect(existsSync(join(repo, ".fleet"))).toBe(false);

    const f = findDoctorFindings(repo);
    expect(f.map((x) => x.kind as string).sort()).toEqual([
      "charter",
      "ledger",
    ]);
    expect(f.find((x) => x.kind === "charter")?.line).toContain(
      "missing charter .fleet/ops.toml",
    );
    expect(f.find((x) => x.kind === "ledger")?.line).toContain(
      `missing ledger .fleet/ledger/${LEDGER_FILE}`,
    );

    expect(main(["doctor", repo], () => {})).toBe(1);
    const out: string[] = [];
    expect(main(["doctor", repo, "--fix"], (l) => out.push(l))).toBe(0);
    expect(out.join("\n")).toContain("restored the charter .fleet/ops.toml");
    expect(out.join("\n")).toContain("re-created the .fleet silo");
    expect(out.join("\n")).toContain(
      `restored the ledger .fleet/ledger/${LEDGER_FILE}`,
    );

    expect(
      readFileSync(join(repo, ".fleet", "ops.toml")).equals(opsBytes),
    ).toBe(true);
    expect(readFileSync(ledgerPath(repo)).equals(mirrorBytes)).toBe(true);
    expect(readFileSync(excludeFile(repo), "utf8")).toContain(EXCLUDE_ENTRY);
    expect(kinds(repo)).toEqual([]);
    expect(git(repo, "status", "--porcelain")).toBe("");
  }, 30000);

  test("a git clean with a live berth reports the missing parts and spares the berth", async () => {
    // git clean skips the berth (a nested repository), so the silo is only partly gone.
    const repo = sampleRepo();
    commission(repo);
    getBerth(repo, "t37");
    const r = await appendEvent(repo, { kind: "ship.report", data: { i: 1 } });
    expect(r.mirrored).toBe(true);
    git(repo, "clean", "-fdx");
    expect(existsSync(join(repo, ".fleet", "ops.toml"))).toBe(false);
    expect(existsSync(join(repo, ".fleet", "spacedock", "cmd-t37"))).toBe(true);

    const f = findDoctorFindings(repo);
    expect(f.map((x) => x.kind as string).sort()).toEqual([
      "charter",
      "ledger",
    ]);
    expect(main(["doctor", repo, "--fix"], () => {})).toBe(0);
    expect(existsSync(join(repo, ".fleet", "ops.toml"))).toBe(true);
    expect(existsSync(ledgerPath(repo))).toBe(true);
    expect(kinds(repo)).toEqual([]);
    expect(git(repo, "status", "--porcelain")).toBe("");
  }, 30000);

  test("orphan berths are reported and --fix prunes their records", () => {
    const repo = sampleRepo();
    commission(repo);
    const b = getBerth(repo, "t37").berth;
    rmSync(b.path, { recursive: true, force: true });
    const f = findDoctorFindings(repo);
    expect(f.map((x) => x.kind)).toEqual(["orphan-berths"]);
    expect(f[0]?.line).toContain("t37");
    const out: string[] = [];
    expect(main(["doctor", repo, "--fix"], (l) => out.push(l))).toBe(0);
    expect(out.join("\n")).toContain("pruned the orphan worktree records");
    expect(kinds(repo)).toEqual([]);
    expect(git(repo, "worktree", "list", "--porcelain")).not.toContain(
      "cmd-t37",
    );
  }, 30000);

  test("an invalid charter is reported and --fix restores the mirrored one", () => {
    const repo = sampleRepo();
    commission(repo);
    writeFileSync(
      join(repo, ".fleet", "ops.toml"),
      "schema_version = 1\nbogus = 1\n",
    );
    const f = findDoctorFindings(repo);
    expect(f.map((x) => x.kind)).toEqual(["charter"]);
    expect(f[0]?.line).toContain("invalid charter");
    const out: string[] = [];
    expect(main(["doctor", repo, "--fix"], (l) => out.push(l))).toBe(0);
    expect(out.join("\n")).toContain("restored the charter .fleet/ops.toml");
    expect(kinds(repo)).toEqual([]);
  }, 30000);

  test("an unset core.hooksPath is reported when .githooks exists and --fix sets it", () => {
    const repo = sampleRepo();
    commission(repo);
    mkdirSync(join(repo, ".githooks"));
    writeFileSync(join(repo, ".githooks", "pre-commit"), "#!/bin/sh\n");

    const f = findDoctorFindings(repo);
    expect(f.map((x) => x.kind)).toEqual(["hooks-path"]);
    expect(f[0]?.line).toContain("unset core.hooksPath");
    expect(f[0]?.fixable).toBe(true);

    expect(main(["doctor", repo], () => {})).toBe(1);
    const out: string[] = [];
    expect(main(["doctor", repo, "--fix"], (l) => out.push(l))).toBe(0);
    expect(out.join("\n")).toContain("set core.hooksPath to .githooks");
    expect(git(repo, "config", "--get", "core.hooksPath").trim()).toBe(
      ".githooks",
    );
    expect(kinds(repo)).toEqual([]);
  }, 30000);
});

describe("doctor --fix restores from the fleet home mirror", () => {
  test("the restored charter is the mirror's content, not the commission default", () => {
    const repo = sampleRepo();
    commission(repo);
    // The Fleet Admiral edits the charter; the next commission keeps the mirror current.
    writeFileSync(
      join(repo, ".fleet", "ops.toml"),
      'schema_version = 1\nname = "edited"\n',
    );
    expect(commission(repo).changes.join("\n")).toContain(
      "mirrored the charter to the fleet home",
    );
    // A hand deletes the charter; doctor --fix must bring back the edited one.
    rmSync(join(repo, ".fleet", "ops.toml"));
    expect(findDoctorFindings(repo).map((x) => x.kind)).toEqual(["charter"]);
    const res = runDoctor(repo, { fix: true });
    expect(res.remaining).toEqual([]);
    expect(readFileSync(join(repo, ".fleet", "ops.toml"), "utf8")).toBe(
      'schema_version = 1\nname = "edited"\n',
    );
  }, 30000);

  test("without a mirror in the fleet home the missing charter is not fixable", () => {
    const repo = sampleRepo();
    commission(repo);
    rmSync(join(repo, ".fleet", "ops.toml"));
    rmSync(join(spacedockMirrorDir(repo), "ops.toml"));
    const f = findDoctorFindings(repo);
    expect(f).toHaveLength(1);
    expect(f[0]?.kind).toBe("charter");
    expect(f[0]?.fixable).toBe(false);
    expect(f[0]?.line).toContain("no mirror in the fleet home");
    expect(main(["doctor", repo, "--fix"], () => {})).toBe(1);
  }, 30000);
});

describe("git version check", () => {
  test("parseGitVersion reads a git --version line", () => {
    expect(parseGitVersion("git version 2.50.1 (Apple Git-155)")).toEqual({
      major: 2,
      minor: 50,
    });
    expect(parseGitVersion("git version 1.8.5")).toEqual({
      major: 1,
      minor: 8,
    });
    expect(parseGitVersion("nope")).toBeNull();
    expect(parseGitVersion("")).toBeNull();
  });

  test("checkGitVersion refuses old and unparseable versions", () => {
    expect(checkGitVersion("git version 1.8.5")).toBeString();
    expect(checkGitVersion("git version 2.19.2")).toBeString();
    expect(checkGitVersion("git version 2.20.0")).toBeNull();
    expect(checkGitVersion("git version 2.50.1 (Apple Git-155)")).toBeNull();
    expect(checkGitVersion("garbage")).toBeString();
    expect(checkGitVersion("")).toBeString();
  });

  test("the real git passes the check, so a healthy report has no version finding", () => {
    const repo = sampleRepo();
    commission(repo);
    expect(kinds(repo)).not.toContain("git-version");
  }, 15000);
});

describe("doctor command", () => {
  test("reports each problem on its own line and exits non-zero", () => {
    const repo = sampleRepo();
    commission(repo);
    dropExcludeEntry(repo);
    rmSync(join(repo, ".fleet", "ops.toml"));
    const out: string[] = [];
    expect(main(["doctor", repo], (l) => out.push(l))).toBe(1);
    expect(
      out.filter((l) => !l.startsWith("REA") && !l.startsWith("base branch:")),
    ).toHaveLength(2);
    expect(out.join("\n")).toContain("missing exclude entry");
    expect(out.join("\n")).toContain("missing charter .fleet/ops.toml");
  }, 30000);

  test("refuses a folder outside any git repository", () => {
    const dir = join(base, `plain${n++}`);
    mkdirSync(dir);
    const errs: string[] = [];
    expect(
      main(
        ["doctor", dir],
        () => {},
        (l) => errs.push(l),
      ),
    ).toBe(1);
    expect(errs.join("\n")).toContain("not inside a git repository");
  }, 15000);

  test("unknown options are a usage error", () => {
    const repo = sampleRepo();
    const errs: string[] = [];
    expect(
      main(
        ["doctor", repo, "--nope"],
        () => {},
        (l) => errs.push(l),
      ),
    ).toBe(1);
    expect(errs.join("\n")).toContain("Usage: fleetctl doctor");
  });
});
