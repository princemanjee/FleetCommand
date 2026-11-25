// Plan task P9.SS1.SH2.T6: one copy of each project per machine. Duplicate clones of a
// registered spacedock are found and reported, never removed. Throwaway repositories only.
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { main } from "../src/cli.ts";
import {
  findStrayClones,
  normalizeRemote,
  registeredCopyElsewhere,
} from "../src/clones.ts";
import { commission } from "../src/commission.ts";
import { findDoctorFindings } from "../src/doctor.ts";
import { registerSpacedock } from "../src/fleet-home.ts";
import { runUpgradeCommand } from "../src/upgrade.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-clones-")));
const fleetHome = join(base, "fleet-home");
process.env.FLEET_HOME = fleetHome;
afterAll(() => rmSync(base, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.error || r.status !== 0)
    throw new Error(`git ${args.join(" ")}: ${r.stderr ?? r.error?.message}`);
  return r.stdout;
}

const URL_A = "https://example.invalid/owner/Proj.git";
let n = 0;
/** A repository under `parent` with `remote` as origin (none when empty). */
function repo(parent: string, remote: string): string {
  const dir = join(parent, `proj${n++}`);
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q");
  git(dir, "config", "user.email", "t@example.invalid");
  git(dir, "config", "user.name", "t");
  writeFileSync(join(dir, "a.txt"), "a\n");
  git(dir, "add", "a.txt");
  git(dir, "commit", "-q", "-m", "init");
  if (remote !== "") git(dir, "remote", "add", "origin", remote);
  return dir;
}

describe("normalizeRemote", () => {
  test("the same project reads the same over https, ssh and a trailing .git", () => {
    const want = "github.com/owner/proj";
    expect(normalizeRemote("https://github.com/Owner/Proj.git")).toBe(want);
    expect(normalizeRemote("git@github.com:owner/proj.git")).toBe(want);
    expect(normalizeRemote("ssh://git@github.com/owner/proj/")).toBe(want);
    expect(normalizeRemote("")).toBe("");
  });
});

describe("findStrayClones", () => {
  test("finds another clone of the same remote and nothing else", () => {
    const area = join(base, "find");
    const reg = repo(area, URL_A);
    const stray = repo(join(area, "nested", "deeper"), URL_A.toLowerCase());
    repo(area, "https://example.invalid/owner/other.git");
    repo(area, "");
    // a berth is a linked worktree: its .git is a file, so it is never a clone
    git(reg, "worktree", "add", "-q", join(area, "berth"), "-b", "b1");
    expect(findStrayClones(reg, { roots: [area] })).toEqual([stray]);
    expect(existsSync(stray)).toBe(true);
  }, 20000);

  test("a registered folder with no remote has no strays", () => {
    const area = join(base, "noremote");
    const reg = repo(area, "");
    repo(area, "");
    expect(findStrayClones(reg, { roots: [area] })).toEqual([]);
  });

  test("a clone inside the registered folder is not a stray", () => {
    const area = join(base, "inside");
    const reg = repo(area, URL_A);
    repo(reg, URL_A);
    expect(findStrayClones(reg, { roots: [area] })).toEqual([]);
  });
});

describe("default scan", () => {
  test("finds a stray beside the projects folder, outside the registered folder's parent", () => {
    const area = join(base, "wide");
    const url = "https://example.invalid/owner/wide.git";
    const reg = repo(join(area, "firstmate", "projects"), url);
    const stray = repo(area, url);
    expect(findStrayClones(reg, { home: join(base, "nohome") })).toEqual([
      stray,
    ]);
  }, 20000);

  test("finds a stray in a usual code folder under the home folder", () => {
    const home = join(base, "homedir");
    const url = "https://example.invalid/owner/homey.git";
    const reg = repo(join(base, "elsewhere", "a", "b", "c", "d"), url);
    const stray = repo(join(home, "Code", "GitHub"), url);
    expect(findStrayClones(reg, { home }).map((x) => x.toLowerCase())).toEqual([
      stray.toLowerCase(),
    ]); // Windows folders ignore case
  }, 20000);
});

describe("doctor and upgrade", () => {
  function registered(area: string, url: string): string {
    const reg = repo(area, url);
    commission(reg);
    expect(
      registerSpacedock({ spacedock: { name: "Proj", path: reg } }).entry.path,
    ).toBeTruthy();
    return reg;
  }

  test("doctor flags a stray clone from the registered copy, removes nothing, exits 1", () => {
    const area = join(base, "doc1");
    const url = `https://example.invalid/owner/${basename(area)}.git`;
    const reg = registered(area, url);
    const stray = repo(area, url);
    const found = findDoctorFindings(reg);
    expect(found.map((f) => f.kind)).toEqual(["stray-clones"]);
    expect(found[0]?.fixable).toBe(false);
    expect(found[0]?.line).toContain(stray);
    expect(found[0]?.line).toContain(reg);
    const out: string[] = [];
    expect(main(["doctor", reg, "--fix"], (l) => out.push(l))).toBe(1);
    expect(out.join("\n")).toContain("stray clone");
    expect(existsSync(stray)).toBe(true);
  }, 30000);

  test("doctor run from the stray says it is not the registered copy", () => {
    const area = join(base, "doc2");
    const url = `https://example.invalid/owner/${basename(area)}.git`;
    const reg = registered(area, url);
    const stray = repo(area, url);
    const found = findDoctorFindings(stray);
    expect(found.map((f) => f.kind)).toContain("not-registered-copy");
    expect(found.find((f) => f.kind === "not-registered-copy")?.line).toContain(
      reg,
    );
    expect(registeredCopyElsewhere(reg)).toBeNull();
  }, 30000);

  test("upgrade refuses to run from a stray clone and changes nothing", () => {
    const area = join(base, "up1");
    const url = `https://example.invalid/owner/${basename(area)}.git`;
    const reg = registered(area, url);
    const stray = repo(area, url);
    const err: string[] = [];
    const code = runUpgradeCommand(
      ["--ui-dir", stray, "--home", join(base, "h")],
      {
        out: () => {},
        err: (l) => err.push(l),
        execPath: process.execPath,
        srcDir: join(stray, "src"),
        env: { ...process.env },
      },
    );
    expect(code).toBe(1);
    expect(err.join(" ")).toContain("stray clone");
    expect(err.join(" ")).toContain(reg);
    expect(existsSync(join(base, "h"))).toBe(false);
  }, 30000);
});

describe("spacedock ls", () => {
  test("lists the remote and the strays of each registered spacedock, as JSON and as text", () => {
    const area = join(base, "ls1");
    const url = "https://example.invalid/owner/ls1.git";
    const reg = repo(area, url);
    commission(reg);

    const stray = repo(area, url);
    const plain: string[] = [];
    main(["spacedock", "ls", "--json"], (l) => plain.push(l));
    const none = JSON.parse(plain.join(String.fromCharCode(10))).find(
      (s: { path: string }) => s.path === reg,
    );
    expect(none.strays).toBeUndefined(); // a plain listing scans nothing
    const out: string[] = [];
    expect(
      main(["spacedock", "ls", "--json", "--strays"], (l) => out.push(l)),
    ).toBe(0);
    const row = JSON.parse(out.join("\n")).find(
      (s: { path: string }) => s.path === reg,
    );
    expect(row.remote).toBe("example.invalid/owner/ls1");
    expect(row.strays).toEqual([stray]);
    // the scan left a cache: the plain listing the screens run now shows the strays without scanning
    const cached: string[] = [];
    main(["spacedock", "ls", "--json"], (l) => cached.push(l));
    expect(
      JSON.parse(cached.join(String.fromCharCode(10))).find(
        (s: { path: string }) => s.path === reg,
      ).strays,
    ).toEqual([stray]);
    const text: string[] = [];
    main(["spacedock", "ls"], (l) => text.push(l));
    expect(text.join("\n")).toContain(`stray clone: ${stray}`);
  }, 30000);
});
