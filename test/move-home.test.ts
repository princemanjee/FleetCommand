// Task P8.SS1.SH1.T43: everything FleetCommand keeps lives under the repos folder. The fleet
// home defaults to <fleet root>/FleetCommand/.fleet/home; `fleetctl fleet move-home` copies the
// old one there, checks every file, and deletes nothing.
import { afterAll, describe, expect, test } from "bun:test";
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
import {
  findFleetRoot,
  getFleetHome,
  legacyFleetHome,
} from "../src/fleet-home.ts";
import {
  excludeOuterClaudeMd,
  insideFleetHome,
  outerClaudeMdFiles,
  prepareFirstMateFolder,
} from "../src/hq.ts";
import { copyVerified, filesUnder, runMoveHome } from "../src/move-home.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-movehome-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const has =
  (...paths: string[]) =>
  (p: string) =>
    paths.includes(p);

describe("the fleet home's default place", () => {
  const pcRepo = "W:\\Code\\Github\\FleetCommand\\.git";
  const pcHome = "W:\\Code\\Github\\FleetCommand\\.fleet\\home";
  const pcOld = "C:\\Users\\test\\AppData\\Local\\FleetCommand";
  const pc = {
    platform: "win32" as const,
    home: "C:\\Users\\test",
    env: { LOCALAPPDATA: "C:\\Users\\test\\AppData\\Local" },
  };

  test("on the PC: W:\\Code\\Github\\FleetCommand\\.fleet\\home", () => {
    expect(findFleetRoot({ ...pc, exists: has(pcRepo) })).toBe(
      "W:\\Code\\Github",
    );
    expect(getFleetHome({ ...pc, exists: has(pcRepo) })).toBe(pcHome);
  });

  test("on the Mac: ~/Documents/GitHub/FleetCommand/.fleet/home", () => {
    expect(
      getFleetHome({
        platform: "darwin",
        home: "/Users/test",
        env: {},
        exists: has("/Users/test/Documents/GitHub/FleetCommand/.git"),
      }),
    ).toBe("/Users/test/Documents/GitHub/FleetCommand/.fleet/home");
  });

  test("the old place is used only while it holds a fleet and the new one does not", () => {
    const oldSettings = `${pcOld}\\settings.json`;
    const newSettings = `${pcHome}\\settings.json`;
    expect(getFleetHome({ ...pc, exists: has(pcRepo, oldSettings) })).toBe(
      pcOld,
    );
    expect(
      getFleetHome({ ...pc, exists: has(pcRepo, oldSettings, newSettings) }),
    ).toBe(pcHome);
    expect(legacyFleetHome(pc)).toBe(pcOld);
  });

  test("with no FleetCommand repo found, the old place stays the fleet home", () => {
    expect(getFleetHome({ ...pc, exists: () => false })).toBe(pcOld);
  });

  test("FLEET_ROOT names the fleet root; FLEET_HOME still overrides everything", () => {
    const o = {
      platform: "linux" as const,
      home: "/home/test",
      env: { FLEET_ROOT: "/srv/repos" } as Record<string, string>,
      exists: has("/srv/repos/FleetCommand/.git"),
    };
    expect(getFleetHome(o)).toBe("/srv/repos/FleetCommand/.fleet/home");
    const named = join(base, "named");
    expect(getFleetHome({ ...o, env: { ...o.env, FLEET_HOME: named } })).toBe(
      named,
    );
  });
});

function oldHome(name: string): string {
  const dir = join(base, name);
  for (const [rel, body] of [
    ["settings.json", '{"schema_version":1,"fleet_name":"windows"}\n'],
    ["secrets.json", '{"a":"b"}\n'],
    ["mailbox.json", "[]\n"],
    ["mirror/FleetCommand-1/events.jsonl", '{"e":1}\n'],
    ["first-mate/AGENTS.md", "# contract\n"],
    ["watcher/records.jsonl", "{}\n"],
    ["watcher/watch.pid", '{"pid":1}\n'],
    ["berths/x/.git", "gitdir: elsewhere\n"],
  ] as const) {
    mkdirSync(join(dir, rel, ".."), { recursive: true });
    writeFileSync(join(dir, rel), body);
  }
  return dir;
}

const quiet = () => {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    o: { out: (l: string) => out.push(l), err: (l: string) => err.push(l) },
  };
};

describe("fleetctl fleet move-home", () => {
  test("copies the old fleet home, checks it, deletes nothing, and restarts the watcher there", async () => {
    const from = oldHome("old1");
    const to = join(base, "repo1", "FleetCommand", ".fleet", "home");
    const before = filesUnder(from);
    const q = quiet();
    const started: string[] = [];
    const code = await runMoveHome([], {
      ...q.o,
      from,
      to,
      extra: [],
      env: {},
      commanders: async () => [],
      stopWatcher: async () => true,
      startWatcher: async (h) => {
        started.push(h);
        return undefined;
      },
    });
    expect(q.err).toEqual([]);
    expect(code).toBe(0);
    expect(filesUnder(to)).toEqual([
      "first-mate/AGENTS.md",
      "mailbox.json",
      "mirror/FleetCommand-1/events.jsonl",
      "secrets.json",
      "settings.json",
      "watcher/records.jsonl",
    ]);
    expect(readFileSync(join(to, "secrets.json"), "utf8")).toBe('{"a":"b"}\n');
    // Nothing of the old one is touched.
    expect(filesUnder(from)).toEqual(before);
    expect(started).toEqual([to]);
    expect(q.out.join("\n")).toContain(`the fleet home is now ${to}`);
    expect(q.out.join("\n")).toContain("nothing deleted");
  });

  test("a second run copies nothing and still succeeds", async () => {
    const from = oldHome("old2");
    const to = join(base, "repo2", "home");
    const run = () =>
      runMoveHome(["--json"], {
        ...quiet().o,
        from,
        to,
        extra: [],
        env: {},
        commanders: async () => [],
        stopWatcher: async () => false,
      });
    expect(await run()).toBe(0);
    const q = quiet();
    const code = await runMoveHome(["--json"], {
      ...q.o,
      from,
      to,
      extra: [],
      env: {},
      commanders: async () => [],
      stopWatcher: async () => false,
    });
    expect(code).toBe(0);
    const s = JSON.parse(q.out[0] as string);
    expect(s.copied).toBe(0);
    expect(s.unchanged).toBe(6);
    expect(s.switched).toBe(true);
  });

  test("refuses while a Commander runs, and copies nothing", async () => {
    const from = oldHome("old3");
    const to = join(base, "repo3", "home");
    const q = quiet();
    const code = await runMoveHome([], {
      ...q.o,
      from,
      to,
      extra: [],
      env: {},
      commanders: async () => ["P1.T2"],
    });
    expect(code).toBe(1);
    expect(q.err.join("\n")).toContain("1 Commander running (P1.T2)");
    expect(existsSync(to)).toBe(false);
  });

  test("a file already there with other contents stops it before anything is written", async () => {
    const from = oldHome("old4");
    const to = join(base, "repo4", "home");
    mkdirSync(to, { recursive: true });
    writeFileSync(join(to, "mailbox.json"), "[1]\n");
    const q = quiet();
    const code = await runMoveHome([], {
      ...q.o,
      from,
      to,
      extra: [],
      env: {},
      commanders: async () => [],
      stopWatcher: async () => false,
    });
    expect(code).toBe(1);
    expect(q.err.join("\n")).toContain("mailbox.json");
    expect(filesUnder(to)).toEqual(["mailbox.json"]);
  });

  test("--dry-run writes nothing", async () => {
    const from = oldHome("old5");
    const to = join(base, "repo5", "home");
    const q = quiet();
    expect(
      await runMoveHome(["--dry-run"], {
        ...q.o,
        from,
        to,
        extra: [],
        env: {},
        commanders: async () => [],
      }),
    ).toBe(0);
    expect(existsSync(to)).toBe(false);
    expect(q.out[0]).toContain("would copy 6 file(s)");
  });

  test("an extra folder (C:\\fc-work) is copied in and left in place", async () => {
    const from = oldHome("old6");
    const work = join(base, "fc-work");
    mkdirSync(join(work, "t1-shots"), { recursive: true });
    writeFileSync(join(work, "t1.log"), "log\n");
    writeFileSync(join(work, "t1-shots", "a.png"), "png");
    const to = join(base, "repo6", "home");
    const code = await runMoveHome([], {
      ...quiet().o,
      from,
      to,
      extra: [{ from: work, to: join(to, "..", "fc-work") }],
      env: {},
      commanders: async () => [],
      stopWatcher: async () => false,
    });
    expect(code).toBe(0);
    expect(filesUnder(join(to, "..", "fc-work"))).toEqual([
      "t1-shots/a.png",
      "t1.log",
    ]);
    expect(existsSync(join(work, "t1.log"))).toBe(true);
  });

  test("copyVerified copies settings.json last", () => {
    const from = oldHome("old7");
    const to = join(base, "repo7");
    const r = copyVerified(from, to, { last: ["settings.json"] });
    expect(r.copied.at(-1)).toBe("settings.json");
  });
});

describe("the First Mate in the fleet home inside the repo", () => {
  test("its folder may be inside a repo when it is in the fleet home, and the repo's CLAUDE.md files are kept out", () => {
    const repo = join(base, "fc-repo");
    mkdirSync(join(repo, ".git"), { recursive: true });
    const home = join(repo, ".fleet", "home");
    const mate = join(home, "first-mate");
    const prev = process.env.FLEET_HOME;
    process.env.FLEET_HOME = home;
    try {
      expect(insideFleetHome(mate)).toBe(true);
      expect(prepareFirstMateFolder(mate)).toBeUndefined();
      const s = JSON.parse(
        readFileSync(join(mate, ".claude", "settings.json"), "utf8"),
      );
      const fwd = (p: string) => p.replaceAll("\\", "/");
      expect(s.claudeMdExcludes).toContain(`${fwd(repo)}/CLAUDE.md`);
      expect(s.claudeMdExcludes).toContain(`${fwd(home)}/CLAUDE.md`);
      expect(s.claudeMdExcludes).not.toContain(`${fwd(mate)}/CLAUDE.md`);
      expect(s.hooks.Stop).toHaveLength(1);
      // A second run adds nothing twice.
      excludeOuterClaudeMd(mate);
      const again = JSON.parse(
        readFileSync(join(mate, ".claude", "settings.json"), "utf8"),
      );
      expect(again.claudeMdExcludes).toEqual(s.claudeMdExcludes);
    } finally {
      process.env.FLEET_HOME = prev;
    }
  });

  test("a folder inside a repo but outside the fleet home is still refused", () => {
    const repo = join(base, "other-repo");
    mkdirSync(join(repo, ".git"), { recursive: true });
    expect(prepareFirstMateFolder(join(repo, "mate"))).toContain(
      "is inside a repo",
    );
  });

  test("the owner's own ~/.claude instructions are never excluded", () => {
    const home = join(base, "user");
    const list = outerClaudeMdFiles(join(home, "a", "first-mate"), home);
    const fwd = home.replaceAll("\\", "/");
    expect(list).toContain(`${fwd}/a/CLAUDE.md`);
    expect(list).not.toContain(`${fwd}/.claude/CLAUDE.md`);
    expect(list).toContain(`${fwd}/a/.claude/CLAUDE.md`);
  });
});
