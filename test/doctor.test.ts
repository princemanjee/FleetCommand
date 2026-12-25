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
import { SHIP_CLASSES } from "../src/adapters.ts";
import { getBerth } from "../src/berth.ts";
import { main } from "../src/cli.ts";
import { commission, EXCLUDE_ENTRY } from "../src/commission.ts";
import {
  checkGitVersion,
  type EssentialsProbe,
  findDoctorFindings,
  notSpacedockLine,
  parseGitVersion,
  runDoctor,
  runDoctorCommand,
} from "../src/doctor.ts";
import { coreLifetimeLine } from "../src/doctor-essentials.ts";
import { spacedockMirrorDir } from "../src/fleet-home.ts";
import { appendEvent, LEDGER_FILE, ledgerPath } from "../src/ledger.ts";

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
    expect(repoLines).toHaveLength(3);
    expect(repoLines[0]).toContain("doctor ok");
    // P10.SS1.SH1.T8: doctor shows the base branch and where it comes from.
    expect(repoLines.some((l) => /^base branch: /.test(l))).toBe(true);
    // P30.SS1.SH1.T40: and what a new project's plan lacks, which is no finding.
    expect(
      repoLines.some((l) => /^plan: no spec the owner approved; /.test(l)),
    ).toBe(true);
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
      out.filter((l) => !/^(REA|base branch:|plan:)/.test(l)),
    ).toHaveLength(2);
    expect(out.join("\n")).toContain("missing exclude entry");
    expect(out.join("\n")).toContain("missing charter .fleet/ops.toml");
  }, 30000);

  test("outside a git repository says it is not a Spacedock, with the commission hint", () => {
    const dir = join(base, `plain${n++}`);
    mkdirSync(dir);
    const out: string[] = [];
    expect(main(["doctor", dir], (l) => out.push(l))).toBe(0);
    expect(out.filter((l) => l.startsWith("not a Spacedock"))).toHaveLength(1);
    expect(out.join("\n")).toContain("fleetctl commission");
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

describe("doctor essentials", () => {
  // Stand-ins for every machine probe: no test looks at the real PATH, core, app or watcher.
  function probe(over: Partial<EssentialsProbe> = {}): {
    probe: EssentialsProbe;
    ran: string[];
  } {
    const ran: string[] = [];
    const found = new Set(["claude", "codex", "agy", "opencode", "gemini"]);
    return {
      ran,
      probe: {
        core: async () => ({
          running: true,
          line: "herdr-core 1.2.3 (core): 0 live, 0 finished",
        }),
        hcProgram: () => "/bin/hc",
        herdrApp: () => "/apps/herdr-app",
        which: (p) =>
          found.has(p) || p === "fleetctl" ? `/bin/${p}` : undefined,
        version: (p) => {
          ran.push(p);
          return p === "git" ? "git version 2.47.1" : "0.1.0 (test build)";
        },
        watcher: () => ({ pid: 42, started: "2026-12-01T00:00:00Z" }),
        ...over,
      },
    };
  }

  async function doctor(
    args: string[],
    p: EssentialsProbe,
  ): Promise<{ code: number; out: string[]; err: string[] }> {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runDoctorCommand(args, {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      rea: () => null,
      essentials: p,
    });
    return { code, out, err };
  }

  test("with the core stopped the first lines say so and how to start it, exit 1", async () => {
    const repo = sampleRepo();
    commission(repo);
    const { probe: p } = probe({
      core: async () => ({ running: false, line: "no herdr-core is running" }),
    });
    const r = await doctor([repo], p);
    expect(r.code).toBe(1);
    expect(r.out[0]).toContain("herdr-core");
    expect(r.out[0]).toContain("not running");
    expect(r.out[0]).toContain("hc server start");
  }, 30000);

  test("Pi is listed with its version; a class that does not ask for it is not run", async () => {
    const repo = sampleRepo();
    commission(repo);
    const { probe: p, ran } = probe({
      which: (x) => (x === "pi" || x === "claude" ? `/bin/${x}` : undefined),
      version: (x) => (x === "/bin/pi" ? "0.73.1" : "0.1.0 (test build)"),
    });
    const r = await doctor([repo], p);
    expect(r.out.join("\n")).toContain(
      "ship class pi: ok, pi at /bin/pi 0.73.1; sign-in: not checked",
    );
    expect(r.out.join("\n")).toContain(
      "ship class claude-code: ok, claude at /bin/claude; sign-in: not checked",
    );
    expect(ran).not.toContain("/bin/claude");
  }, 30000);

  test("one line per Ship Class program, found or missing, and sign-in not checked", async () => {
    const repo = sampleRepo();
    commission(repo);
    const { probe: p } = probe({
      which: (x) =>
        x === "claude" || x === "fleetctl" ? `/bin/${x}` : undefined,
    });
    const r = await doctor([repo], p);
    for (const cls of SHIP_CLASSES)
      expect(
        r.out.filter((l) => l.startsWith(`ship class ${cls.name}:`)),
      ).toHaveLength(1);
    expect(r.out.join("\n")).toContain(
      "ship class claude-code: ok, claude at /bin/claude; sign-in: not checked",
    );
    expect(r.out.join("\n")).toContain("ship class codex: codex not on PATH");
    // Missing optional programs are information only.
    expect(r.code).toBe(0);
  }, 30000);

  test("on Linux without a systemd user manager the core-lifetime line names enable-linger, exit 0", async () => {
    const repo = sampleRepo();
    commission(repo);
    const base = probe().probe;
    const r = await doctor([repo], {
      ...base,
      platform: "linux",
      core: async () => ({
        running: true,
        line: "herdr-core 1.2.3 (core): 0 live, 0 finished",
        keepsRunningAfterLogout: null,
        lingerUser: "fleet",
      }),
    });
    expect(r.code).toBe(0);
    expect(r.out[0]).toStartWith("herdr-core: ok");
    expect(r.out[1]).toContain(
      "herdr-core lifetime: no systemd user manager here",
    );
    expect(r.out[1]).toContain("ends with whatever started it");
    expect(r.out[1]).toContain("sudo loginctl enable-linger fleet");
  }, 30000);

  test("the core-lifetime line: lingering on, off, and not shown off Linux", async () => {
    expect(coreLifetimeLine(true, "fleet")).toStartWith(
      "herdr-core lifetime: ok",
    );
    expect(coreLifetimeLine(false, "fleet")).toContain(
      "stops at your last logout; to keep agents alive on their own, run: sudo loginctl enable-linger fleet",
    );
    expect(coreLifetimeLine(null, null)).toContain("enable-linger $USER");
    const repo = sampleRepo();
    commission(repo);
    const r = await doctor([repo], {
      ...probe().probe,
      platform: "darwin",
    });
    expect(r.out.some((l) => l.startsWith("herdr-core lifetime"))).toBe(false);
  }, 30000);

  test("the essentials come before the Spacedock lines", async () => {
    const repo = sampleRepo();
    commission(repo);
    const r = await doctor([repo], probe().probe);
    expect(r.code).toBe(0);
    expect(r.out[0]).toStartWith("herdr-core: ok");
    expect(r.out[1]).toStartWith("herdr-app: ok");
    expect(r.out[2]).toBe("fleetctl: ok, /bin/fleetctl 0.1.0 (test build)");
    expect(r.out[3]).toBe("git: ok, git version 2.47.1");
    const doctorOk = r.out.findIndex((l) => l.startsWith("doctor ok:"));
    const watcher = r.out.findIndex((l) => l.startsWith("watcher: ok"));
    expect(watcher).toBeGreaterThan(3);
    expect(doctorOk).toBeGreaterThan(watcher);
  }, 30000);

  test("a missing herdr-app fails the run", async () => {
    const repo = sampleRepo();
    commission(repo);
    const r = await doctor([repo], probe({ herdrApp: () => undefined }).probe);
    expect(r.code).toBe(1);
    expect(r.out[1]).toContain("herdr-app: not found");
  }, 30000);

  test("a core that is not installed says so and fails the run", async () => {
    const repo = sampleRepo();
    commission(repo);
    const r = await doctor(
      [repo],
      probe({
        core: async () => ({ running: false, line: "no core" }),
        hcProgram: () => undefined,
      }).probe,
    );
    expect(r.code).toBe(1);
    expect(r.out[0]).toContain("herdr-core: not installed");
  }, 30000);

  test("no Ship Class program at all fails the run", async () => {
    const repo = sampleRepo();
    commission(repo);
    const r = await doctor(
      [repo],
      probe({ which: (x) => (x === "fleetctl" ? "/bin/fleetctl" : undefined) })
        .probe,
    );
    expect(r.code).toBe(1);
    expect(r.out.join("\n")).toContain("ship classes: none installed");
  }, 30000);

  test("a stopped watcher and an unlisted fleetctl are information only", async () => {
    const repo = sampleRepo();
    commission(repo);
    const r = await doctor(
      [repo],
      probe({
        watcher: () => undefined,
        // Task P30.SS1.SH1.T66: what src/wake-late.ts says of wakes that wait too long.
        wakes: () => "wakes: 48 for the First Mate wait on this machine",
        which: (x) => (x === "claude" ? "/bin/claude" : undefined),
      }).probe,
    );
    expect(r.code).toBe(0);
    expect(r.out.join("\n")).toContain("wakes: 48 for the First Mate wait");
    expect(r.out.join("\n")).toContain("watcher: not running");
    expect(r.out.join("\n")).toContain("fleetctl: not on PATH");
  }, 30000);

  test("a release install not on PATH is told its folder and the download script, not bun run upgrade", async () => {
    const repo = sampleRepo();
    commission(repo);
    const r = await doctor(
      [repo],
      probe({
        which: (x) => (x === "claude" ? "/bin/claude" : undefined),
        release: () => ({
          bin: "/u/.local/bin",
          upgrade: "zsh new-machine.sh --download",
        }),
      }).probe,
    );
    const text = r.out.join("\n");
    expect(text).toContain(
      "add /u/.local/bin to your PATH, or run zsh new-machine.sh --download again",
    );
    expect(text).not.toContain("bun run upgrade");
  }, 30000);

  test("no agent program is started: only fleetctl and git are run", async () => {
    const repo = sampleRepo();
    commission(repo);
    const { probe: p, ran } = probe();
    await doctor([repo], p);
    expect(ran.sort()).toEqual(["/bin/fleetctl", "git"]);
  }, 30000);

  test("outside a git repository the machine checks still run", async () => {
    const dir = join(base, `plain${n++}`);
    mkdirSync(dir);
    const r = await doctor([dir], probe().probe);
    expect(r.code).toBe(0);
    expect(r.out[0]).toStartWith("herdr-core: ok");
    expect(r.out.join("\n")).toContain(notSpacedockLine(dir));
    const bad = await doctor([dir], probe({ herdrApp: () => undefined }).probe);
    expect(bad.code).toBe(1);
  }, 30000);

  test("a too-old git fails the essentials line with the upgrade hint, even outside a Spacedock", async () => {
    const old = probe({
      version: (p) => (p === "git" ? "git version 2.19.2" : "0.1.0"),
    }).probe;
    const dir = join(base, `plain${n++}`);
    mkdirSync(dir);
    const r = await doctor([dir], old);
    expect(r.code).toBe(1);
    const line = r.out.find((l) => l.startsWith("git:"));
    expect(line).toContain("unsupported git version 2.19");
    expect(line).toContain("upgrade git to 2.20 or newer");
    expect(line).not.toContain("git: ok");
  }, 30000);

  test("a stray CPU finding is printed and stays information only", async () => {
    const repo = sampleRepo();
    commission(repo);
    const line =
      "sector fc-ubuntu: stray CPU with no active Task: busy-loop (pid 4242) at 100.0%";
    const r = await doctor(
      [repo],
      probe({
        strayCpu: async () => [
          { name: "stray CPU (fc-ubuntu)", ok: false, line },
        ],
      }).probe,
    );
    expect(r.code).toBe(0);
    expect(r.out).toContain(line);
  }, 30000);

  test("a stray CPU check that fails says so and never fails doctor", async () => {
    const repo = sampleRepo();
    commission(repo);
    const r = await doctor(
      [repo],
      probe({
        strayCpu: async () => {
          throw new Error("core went away");
        },
      }).probe,
    );
    expect(r.code).toBe(0);
    expect(r.out).toContain("stray CPU not checked, core went away");
  }, 30000);

  test("--json carries the essentials and the rea object", async () => {
    const repo = sampleRepo();
    commission(repo);
    const r = await doctor(
      [repo, "--json"],
      probe({ herdrApp: () => undefined }).probe,
    );
    expect(r.code).toBe(1);
    const j = JSON.parse(r.out.join("\n"));
    expect(j.ok).toBe(false);
    expect(
      j.essentials.find((e: { name: string }) => e.name === "herdr-app").ok,
    ).toBe(false);
    expect(j).toHaveProperty("rea");
  }, 30000);
});
