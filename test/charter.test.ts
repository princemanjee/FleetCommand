import { afterAll, describe, expect, test } from "bun:test";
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
import {
  CHARTER_DEFAULTS,
  CharterError,
  charterWarnings,
  parseCharter,
} from "../src/charter.ts";
import { main } from "../src/cli.ts";
import { commission, OPS_TOML } from "../src/commission.ts";

const SAMPLE = join(import.meta.dir, "..", "examples", "ops.toml");
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-charter-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

function problems(text: string): string[] {
  try {
    parseCharter(text);
  } catch (e) {
    if (e instanceof CharterError) return e.problems;
    throw e;
  }
  throw new Error("expected the charter to be rejected");
}

function run(...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = main(
    args,
    (l) => out.push(l),
    (l) => err.push(l),
  );
  return { code, out, err };
}

describe("schema", () => {
  test("the charter fleetctl commission writes is valid and takes every default", () => {
    const c = parseCharter(OPS_TOML);
    expect(c.ship.default_class).toBe(CHARTER_DEFAULTS.ship_class);
    expect(c.ship.big_task_threshold).toBe(3);
    expect(c.merge.policy).toBe("fast-forward");
    expect(c.vice_admiral.default).toBe(true);
    expect(c.berth.location).toBe(".fleet/spacedock");
    expect(c.routes).toEqual({});
    expect(c.provider_routes).toEqual({
      omlx: "opencode",
      antigravity: "login",
      perplexity: "chrome",
    });
    expect(c.owner_orders).toEqual([]);
  });

  test("the owner's standing orders are read one line each, in order and trimmed", () => {
    const c = parseCharter(
      'schema_version = 1\n[owner_orders]\norders = ["  keep going ", "push merged work when ready"]\n',
    );
    expect(c.owner_orders).toEqual([
      "keep going",
      "push merged work when ready",
    ]);
  });

  test("the charter's extra guarded files are read in order, and an empty list is allowed", () => {
    const c = parseCharter(
      'schema_version = 1\n[verify]\nguarded = [" ruff.toml ", "config/*.ini", "scripts\\\\check.sh"]\n',
    );
    expect(c.verify.guarded).toEqual([
      "ruff.toml",
      "config/*.ini",
      "scripts/check.sh",
    ]);
    expect(
      parseCharter("schema_version = 1\n[verify]\nguarded = []\n").verify
        .guarded,
    ).toEqual([]);
    expect(parseCharter(OPS_TOML).verify.guarded).toBeUndefined();
  });

  test("a guarded entry's leading ./ segments are dropped, so it matches the repository path", () => {
    const c = parseCharter(
      'schema_version = 1\n[verify]\nguarded = ["./ci/run-tests.sh", "././tox.ini", ".\\\\lint.cfg"]\n',
    );
    expect(c.verify.guarded).toEqual([
      "ci/run-tests.sh",
      "tox.ini",
      "lint.cfg",
    ]);
  });

  test("the sample charter is valid and every key is read", () => {
    const c = parseCharter(readFileSync(SAMPLE, "utf8"));
    expect(c.name).toBe("example-spacedock");
    expect(c.sector).toBe("windows-pc");
    expect(c.ship).toEqual({
      default_class: "claude-code",
      default_shell: "pwsh",
      big_task_threshold: 3,
      default_budget_usd: 25,
    });
    expect(c.merge.policy).toBe("fast-forward");
    expect(c.vice_admiral.planets).toEqual({ P2: true });
    expect(c.vice_admiral.space_stations).toEqual({ "P2.SS2": false });
    expect(c.berth.location).toBe(".fleet/spacedock");
    expect(Object.keys(c.routes)).toEqual([
      "first_mate",
      "captain",
      "commander",
      "lieutenant",
    ]);
    expect(c.owner_orders.length).toBeGreaterThan(0);
  });
});

describe("errors name the bad key and what was expected", () => {
  const cases: [string, string, string][] = [
    [
      "a missing schema_version",
      'name = "x"\n',
      "schema_version: expected the integer 1",
    ],
    [
      "a wrong schema_version",
      "schema_version = 2\n",
      "schema_version: expected the integer 1, got 2",
    ],
    [
      "an unknown top-level key",
      "schema_version = 1\nbogus = 1\n",
      "bogus: unknown key",
    ],
    [
      "a bad name",
      'schema_version = 1\nname = "a b"\n',
      "name: expected letters",
    ],
    [
      "a non-string sector",
      "schema_version = 1\nsector = 4\n",
      "sector: expected a non-empty string, got 4",
    ],
    [
      "an unknown ship class",
      'schema_version = 1\n[ship]\ndefault_class = "nope"\n',
      'ship.default_class: expected one of "claude-code", "codex", "antigravity", "opencode", "gemini", "perplexity", "pi", got "nope"',
    ],
    [
      "an unknown shell",
      'schema_version = 1\n[ship]\ndefault_shell = "fish"\n',
      "ship.default_shell: expected one of",
    ],
    [
      "a zero threshold",
      "schema_version = 1\n[ship]\nbig_task_threshold = 0\n",
      "ship.big_task_threshold: expected a whole number of at least 1, got 0",
    ],
    [
      "a fractional threshold",
      "schema_version = 1\n[ship]\nbig_task_threshold = 2.5\n",
      "ship.big_task_threshold: expected a whole number",
    ],
    [
      "a negative budget",
      "schema_version = 1\n[ship]\ndefault_budget_usd = -5\n",
      "ship.default_budget_usd: expected a number of dollars above 0",
    ],
    [
      "a string budget",
      'schema_version = 1\n[ship]\ndefault_budget_usd = "lots"\n',
      'ship.default_budget_usd: expected a number of dollars above 0, got "lots"',
    ],
    [
      "an unknown ship key",
      "schema_version = 1\n[ship]\nsize = 1\n",
      "ship.size: unknown key",
    ],
    [
      "a bad merge policy",
      'schema_version = 1\n[merge]\npolicy = "yolo"\n',
      "merge.policy: expected one of",
    ],
    [
      "a non-table section",
      'schema_version = 1\nmerge = "squash"\n',
      'merge: expected a table, got "squash"',
    ],
    [
      "a non-boolean vice admiral default",
      'schema_version = 1\n[vice_admiral]\ndefault = "yes"\n',
      'vice_admiral.default: expected true or false, got "yes"',
    ],
    [
      "a bad planet id",
      "schema_version = 1\n[vice_admiral.planets]\nplanet2 = true\n",
      "vice_admiral.planets.planet2: expected key to be a Planet id such as P2",
    ],
    [
      "a station id under planets",
      'schema_version = 1\n[vice_admiral.planets]\n"P2.SS2" = true\n',
      "vice_admiral.planets.P2.SS2: expected key to be a Planet id",
    ],
    [
      "a non-boolean station setting",
      'schema_version = 1\n[vice_admiral.space_stations]\n"P2.SS2" = 3\n',
      "vice_admiral.space_stations.P2.SS2: expected true or false, got 3",
    ],
    [
      "an empty berth location",
      'schema_version = 1\n[berth]\nlocation = ""\n',
      "berth.location: expected a non-empty string",
    ],
    [
      "an unknown rank route",
      'schema_version = 1\n[routes]\nadmiral = "x"\n',
      "routes.admiral: unknown key",
    ],
    [
      "a non-string route",
      "schema_version = 1\n[routes]\ncommander = 7\n",
      "routes.commander: expected a non-empty string, got 7",
    ],
    [
      "oMLX routed through Codex (P8.SS1.SH1.T57)",
      'schema_version = 1\n[routes]\nomlx = "codex"\n',
      'routes.omlx: expected "opencode" (oMLX (the OpenAI-style API at http://127.0.0.1:8000/v1, no real key) runs only through OpenCode, never Codex), got "codex"',
    ],
    [
      "Perplexity given an API route",
      'schema_version = 1\n[routes]\nperplexity = "api"\n',
      'routes.perplexity: expected "chrome"',
    ],
    [
      "Antigravity given a key",
      'schema_version = 1\n[routes]\nantigravity = "key"\n',
      'routes.antigravity: expected "login"',
    ],
    [
      "owner orders that are not an array",
      'schema_version = 1\n[owner_orders]\norders = "keep going"\n',
      'owner_orders.orders: expected an array of strings, got "keep going"',
    ],
    [
      "an empty owner order",
      'schema_version = 1\n[owner_orders]\norders = ["keep going", " "]\n',
      "owner_orders.orders[1]: expected one non-empty line of text",
    ],
    [
      "an owner order over two lines",
      'schema_version = 1\n[owner_orders]\norders = ["keep\\ngoing"]\n',
      "owner_orders.orders[0]: expected one non-empty line of text",
    ],
    [
      "guarded files that are not a list",
      'schema_version = 1\n[verify]\nguarded = "ruff.toml"\n',
      'verify.guarded: expected an array of repository-relative file names or globs, got "ruff.toml"',
    ],
    [
      "a guarded entry that is not a string",
      'schema_version = 1\n[verify]\nguarded = ["ruff.toml", 7]\n',
      "verify.guarded[1]: expected a repository-relative file name or glob, got 7",
    ],
    [
      "a guarded entry that is an absolute path",
      'schema_version = 1\n[verify]\nguarded = ["/etc/ruff.toml"]\n',
      'verify.guarded[0]: expected a repository-relative file name or glob, got "/etc/ruff.toml"',
    ],
    [
      "a guarded entry that is a Windows absolute path",
      'schema_version = 1\n[verify]\nguarded = ["C:\\\\x\\\\ruff.toml"]\n',
      "verify.guarded[0]: expected a repository-relative file name or glob",
    ],
    [
      "a guarded entry that climbs out with ..",
      'schema_version = 1\n[verify]\nguarded = ["config/../../ruff.toml"]\n',
      'verify.guarded[0]: expected a repository-relative file name or glob, got "config/../../ruff.toml"',
    ],
    [
      "an empty guarded entry",
      'schema_version = 1\n[verify]\nguarded = [" "]\n',
      "verify.guarded[0]: expected a repository-relative file name or glob",
    ],
    [
      "an unknown owner_orders key",
      'schema_version = 1\n[owner_orders]\nlist = ["x"]\n',
      "owner_orders.list: unknown key",
    ],
  ];
  for (const [label, text, expected] of cases) {
    test(label, () => {
      expect(problems(text).some((p) => p.includes(expected))).toBe(true);
    });
  }

  test("every problem is reported, not only the first", () => {
    const p = problems(
      'schema_version = 1\n[ship]\ndefault_class = "x"\nbig_task_threshold = 0\n[merge]\npolicy = "y"\n',
    );
    expect(p).toHaveLength(3);
  });

  test("text that is not TOML is reported as such", () => {
    expect(problems("schema_version = = 1\n")[0]).toMatch(/^not valid TOML: /);
  });

  // B24r: a single-backslash path (C:\berths\x) is an escape error; the problem names the line.
  test("a bad escape names the line", () => {
    const p = problems(
      'schema_version = 1\n[berth]\nlocation = "C:\\berths\\x"\n',
    );
    expect(p).toHaveLength(1);
    expect(p[0]).toMatch(/^not valid TOML: line 3: /);
    expect(p[0]).toContain("unicode escape");
  });
});

describe("fleetctl charter check", () => {
  test("exits 0 on the sample", () => {
    const r = run("charter", "check", SAMPLE);
    expect(r.code).toBe(0);
    expect(r.out[0]).toContain("charter ok");
    expect(r.err).toEqual([]);
  });

  test("exits non-zero naming the key for a broken file", () => {
    const file = join(base, "broken.toml");
    writeFileSync(file, 'schema_version = 1\n[merge]\npolicy = "yolo"\n');
    const r = run("charter", "check", file);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("merge.policy");
  });

  test("a folder means its .fleet/ops.toml, and a freshly commissioned charter passes", () => {
    const repo = join(base, "repo");
    mkdirSync(join(repo, ".fleet"), { recursive: true });
    writeFileSync(join(repo, ".fleet", "ops.toml"), OPS_TOML);
    expect(run("charter", "check", repo).code).toBe(0);
  });

  test("resolves the repository root from a subfolder when given no argument or a subfolder path", () => {
    const repo = join(base, "git-repo");
    const sub = join(repo, "sub", "deep");
    mkdirSync(sub, { recursive: true });
    const git = spawnSync("git", ["init", "-q"], {
      cwd: repo,
      encoding: "utf8",
    });
    expect(git.status).toBe(0);
    commission(repo, { fleetHome: join(base, "fleet-home") });

    const prev = process.cwd();
    process.chdir(sub);
    try {
      const r = run("charter", "check");
      expect(r.err).toEqual([]);
      expect(r.code).toBe(0);
      expect(r.out[0]).toContain("charter ok:");
    } finally {
      process.chdir(prev);
    }

    const fromArg = run("charter", "check", sub);
    expect(fromArg.err).toEqual([]);
    expect(fromArg.code).toBe(0);
    expect(fromArg.out[0]).toContain("charter ok:");
  });

  test("a missing file exits non-zero", () => {
    const r = run("charter", "check", join(base, "nope.toml"));
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("no charter file");
  });

  test("bad usage exits 1", () => {
    expect(run("charter").code).toBe(1);
    expect(run("charter", "nope").code).toBe(1);
    expect(run("charter", "check", "a", "b").code).toBe(1);
  });

  test("warns when [berth] location sits under a file that is not a directory", () => {
    const repo = join(base, "bad-berth-repo");
    const blocker = join(base, "berth-blocker");
    mkdirSync(join(repo, ".fleet"), { recursive: true });
    writeFileSync(blocker, "not a folder\n");
    const bad = join(blocker, "berths").replace(/\\/g, "/");
    writeFileSync(
      join(repo, ".fleet", "ops.toml"),
      `schema_version = 1\n[berth]\nlocation = "${bad}"\n`,
    );
    const r = run("charter", "check", repo);
    expect(r.code).toBe(0);
    expect(r.out[0]).toContain("charter ok:");
    expect(r.err.join("\n")).toContain("warning:");
    expect(r.err.join("\n")).toContain("berth.location");
  });

  test("charterWarnings detects a missing Windows drive and accepts an existing one", () => {
    const missing = parseCharter(
      'schema_version = 1\n[berth]\nlocation = "D:/nonexistent_drive_berth"\n',
    );
    const probe = (p: string) =>
      p === "W:\\" || p === "C:\\" || p === "C:\\Users\\me"
        ? "dir"
        : p === "W:\\file.txt"
          ? "other"
          : "missing";
    expect(
      charterWarnings("C:\\repo\\.fleet\\ops.toml", missing, {
        platform: "win32",
        home: "C:\\Users\\me",
        probe,
      }),
    ).toEqual([
      "berth.location: drive D: does not exist (D:\\nonexistent_drive_berth)",
    ]);

    const okDrive = parseCharter(
      'schema_version = 1\n[berth]\nlocation = "W:/my berths/here"\n',
    );
    expect(
      charterWarnings("C:\\repo\\.fleet\\ops.toml", okDrive, {
        platform: "win32",
        home: "C:\\Users\\me",
        probe,
      }),
    ).toEqual([]);

    const okHome = parseCharter(
      'schema_version = 1\n[berth]\nlocation = "~/berths"\n',
    );
    expect(
      charterWarnings("C:\\repo\\.fleet\\ops.toml", okHome, {
        platform: "win32",
        home: "C:\\Users\\me",
        probe,
      }),
    ).toEqual([]);

    const underFile = parseCharter(
      'schema_version = 1\n[berth]\nlocation = "W:/file.txt/berths"\n',
    );
    expect(
      charterWarnings("C:\\repo\\.fleet\\ops.toml", underFile, {
        platform: "win32",
        home: "C:\\Users\\me",
        probe,
      }),
    ).toEqual([
      "berth.location: W:\\file.txt is not a directory (W:\\file.txt\\berths)",
    ]);
  });
});
