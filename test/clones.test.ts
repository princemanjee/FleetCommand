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
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { main } from "../src/cli.ts";
import {
  findStrayClones,
  normalizeRemote,
  readStrayCache,
  registeredCopyElsewhere,
  sameFolder,
  scanAllSpacedockStrays,
} from "../src/clones.ts";
import { commission } from "../src/commission.ts";
import { findDoctorFindings } from "../src/doctor.ts";
import {
  defaultFleetSettings,
  registerSpacedock,
  writeFleetSettings,
} from "../src/fleet-home.ts";
import { gatherLocalFleet } from "../src/topology.ts";
import { runUpgradeCommand } from "../src/upgrade.ts";
import { CLONE_SCAN_EVERY_MS, runWatcher } from "../src/watcher.ts";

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

  test("finds a stray in ~/Documents/GitHub and in a configured projects folder (including firstmate/projects)", () => {
    const home = join(base, "machome");
    const url = "https://example.invalid/owner/macproj.git";
    const reg = repo(join(base, "macreg", "a", "b", "c", "d"), url);
    const docStray = repo(join(home, "Documents", "GitHub"), url);
    const projRoot = join(base, "proj-root");
    const fmStray = repo(join(projRoot, "firstmate", "projects"), url);
    const fh = join(base, "fh-projroot");
    writeFleetSettings(fh, {
      ...defaultFleetSettings(),
      projects_root: projRoot,
    });
    const found = findStrayClones(reg, { home, fleetHome: fh });
    expect(found.some((x) => sameFolder(x, docStray))).toBe(true);
    expect(found.some((x) => sameFolder(x, fmStray))).toBe(true);
    expect(found).toHaveLength(2);
  }, 20000);

  test("a symlink to the registered folder is never reported as a stray of itself", () => {
    if (process.platform === "win32") return;
    const area = join(base, "symlink-area");
    const url = "https://example.invalid/owner/sym.git";
    const reg = repo(join(area, "real"), url);
    const aliasParent = join(area, "alias");
    mkdirSync(aliasParent, { recursive: true });
    const link = join(aliasParent, "proj-link");
    symlinkSync(reg, link, "dir");
    expect(findStrayClones(link, { roots: [area] })).toEqual([]);
    const fh = join(base, "fh-sym");
    registerSpacedock({ fleetHome: fh, spacedock: { name: "Sym", path: reg } });
    expect(registeredCopyElsewhere(link, { fleetHome: fh })).toBeNull();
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

  test("upgrade refuses from a stray checkout even when --ui-dir points elsewhere", () => {
    const area = join(base, "up2");
    const url = `https://example.invalid/owner/${basename(area)}.git`;
    const reg = registered(area, url);
    const stray = repo(area, url);
    const straySrc = join(stray, "src");
    mkdirSync(straySrc, { recursive: true });
    const externalPkg = join(base, "up2-pkg");
    mkdirSync(join(externalPkg, "mods"), { recursive: true });
    const err: string[] = [];
    const code = runUpgradeCommand(
      ["--ui-dir", externalPkg, "--home", join(base, "h2")],
      {
        out: () => {},
        err: (l) => err.push(l),
        execPath: process.execPath,
        srcDir: straySrc,
        env: { ...process.env },
      },
    );
    expect(code).toBe(1);
    expect(err.join(" ")).toContain("stray clone");
    expect(err.join(" ")).toContain(reg);
    expect(existsSync(join(base, "h2"))).toBe(false);
  }, 30000);

  test("scripts/upgrade.ts refuses immediately from a stray checkout without creating dist/", () => {
    const area = join(base, "up-script");
    const url = `https://example.invalid/owner/${basename(area)}.git`;
    const reg = registered(area, url);
    const stray = repo(area, url);
    const script = join(import.meta.dir, "..", "scripts", "upgrade.ts");
    const r = spawnSync(process.execPath, [script], {
      cwd: stray,
      encoding: "utf8",
      env: { ...process.env, FLEET_HOME: fleetHome },
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("stray clone");
    expect(r.stderr).toContain(reg);
    expect(existsSync(join(stray, "dist"))).toBe(false);
  }, 30000);

  // T142: a landing updates a machine from its clean copy when the registered checkout is on the
  // owner's own branch; FLEETCTL_CLEAN_COPY=1 lets only a copy that is clean on main through.
  test("scripts/upgrade.ts passes a clean copy on main with FLEETCTL_CLEAN_COPY=1, and nothing else", () => {
    const area = join(base, "up-clean");
    const url = `https://example.invalid/owner/${basename(area)}.git`;
    registered(area, url);
    const copy = repo(area, url);
    git(copy, "branch", "-M", "main");
    const script = join(import.meta.dir, "..", "scripts", "upgrade.ts");
    const up = (env: Record<string, string>) =>
      spawnSync(process.execPath, [script], {
        cwd: copy,
        encoding: "utf8",
        env: { ...process.env, FLEET_HOME: fleetHome, ...env },
      });
    // Without the permission: refused as a stray.
    expect(up({ FLEETCTL_CLEAN_COPY: "" }).stderr).toContain("stray clone");
    // With it, clean on main: past the stray check (this bare copy then has nothing to build).
    expect(up({ FLEETCTL_CLEAN_COPY: "1" }).stderr).not.toContain(
      "stray clone",
    );
    // With it, but dirty, or on another branch: refused, nothing built.
    rmSync(join(copy, "dist"), { recursive: true, force: true });
    writeFileSync(join(copy, "a.txt"), "the owner's work\n");
    const dirty = up({ FLEETCTL_CLEAN_COPY: "1" });
    expect(dirty.status).toBe(1);
    expect(dirty.stderr).toContain("stray clone");
    git(copy, "checkout", "-q", "--", "a.txt");
    git(copy, "checkout", "-q", "-b", "feat/x");
    const branch = up({ FLEETCTL_CLEAN_COPY: "1" });
    expect(branch.stderr).toContain("stray clone");
    expect(existsSync(join(copy, "dist"))).toBe(false);
  }, 60000);

  test("doctor on a third stray does not mislabel it as the project's home", () => {
    const area = join(base, "doc3");
    const url = "https://example.invalid/owner/third.git";
    const fh = join(base, "fh-doc3");
    const projRoot = join(area, "home-root");
    writeFleetSettings(fh, {
      ...defaultFleetSettings(),
      projects_root: projRoot,
    });
    const reg = join(area, "firstmate", "projects", "Third");
    mkdirSync(reg, { recursive: true });
    git(reg, "init", "-q");
    git(reg, "config", "user.email", "t@example.invalid");
    git(reg, "config", "user.name", "t");
    writeFileSync(join(reg, "a.txt"), "a\n");
    git(reg, "add", "a.txt");
    git(reg, "commit", "-q", "-m", "init");
    git(reg, "remote", "add", "origin", url);
    commission(reg, { fleetHome: fh });
    // Create the project's home copy AND a third unrelated stray clone.
    const homeDir = join(projRoot, "Third");
    mkdirSync(homeDir, { recursive: true });
    git(homeDir, "init", "-q");
    git(homeDir, "remote", "add", "origin", url);
    const thirdStray = repo(join(area, "other"), url);

    const homeFindings = findDoctorFindings(homeDir, { fleetHome: fh });
    expect(
      homeFindings.find((f) => f.kind === "not-registered-copy")?.line,
    ).toContain("is the home of Third");
    const thirdFindings = findDoctorFindings(thirdStray, { fleetHome: fh });
    expect(
      thirdFindings.find((f) => f.kind === "not-registered-copy")?.line,
    ).toContain("stray clone of Third");

    // Upgrade from the unregistered home copy also refuses and names both checkouts.
    const upErr: string[] = [];
    expect(
      runUpgradeCommand(["--ui-dir", homeDir, "--home", join(base, "h3")], {
        out: () => {},
        err: (l) => upErr.push(l),
        execPath: process.execPath,
        srcDir: join(homeDir, "src"),
        fleetHome: fh,
        env: { ...process.env },
      }),
    ).toBe(1);
    expect(upErr.join(" ")).toContain("consolidate");
    expect(upErr.join(" ")).toContain(reg);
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

    // Once the owner deletes the stray clone, plain spacedock ls stops flagging it immediately.
    rmSync(stray, { recursive: true, force: true });
    const afterRm: string[] = [];
    main(["spacedock", "ls", "--json"], (l) => afterRm.push(l));
    expect(
      JSON.parse(afterRm.join("\n")).find(
        (s: { path: string }) => s.path === reg,
      ).strays,
    ).toBeUndefined();
  }, 30000);
});

describe("watcher and topology stray cache", () => {
  test("scanAllSpacedockStrays and the watcher refresh strays.json and topology exposes cached strays", async () => {
    expect(CLONE_SCAN_EVERY_MS).toBeGreaterThan(0);
    const area = join(base, "watch-strays");
    const fh = join(base, "fh-watch-strays");
    const url = "https://example.invalid/owner/watchproj.git";
    const reg = repo(area, url);
    commission(reg, { fleetHome: fh });
    const stray = repo(area, url);

    const ac = new AbortController();
    let passes = 0;
    await runWatcher({
      fleetHome: fh,
      connect: null,
      pollMs: 10,
      staleScanMs: 60_000,
      verifyMs: null,
      monitorMs: null,
      providerMs: null,
      routeMs: null,
      memoryMs: null,
      kernelMs: null,
      budgetCheckMs: null,
      supervisorMs: null,
      nudgePollMs: null,
      chatPollMs: null,
      clonesMs: 10,
      signal: ac.signal,
      onPass: () => {
        passes += 1;
        if (passes >= 2) ac.abort();
      },
    });
    const cache = readStrayCache({ fleetHome: fh });
    expect(cache[reg]?.strays).toEqual([stray]);

    const topo = await gatherLocalFleet(null, { fleetHome: fh });
    const dock = topo.spacedocks.find((d) => sameFolder(d.path, reg));
    expect(dock?.strays).toEqual([stray]);

    // Direct helper agrees too.
    const scanned = scanAllSpacedockStrays({ fleetHome: fh });
    expect(scanned.find((s) => sameFolder(s.path, reg))?.strays).toEqual([
      stray,
    ]);
  }, 30000);
});
