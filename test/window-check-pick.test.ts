// The short window run before the whole one (task P32.SS1.SH2.T5): its pages come from the files the branch changed.
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runWindowCheckEntry } from "../src/window-check-entry.ts";
import { DRAWN_BY, MADE_UP_PAGES } from "../src/window-check-pages.ts";
import {
  changedFiles,
  PAGE_IDS,
  pagesByFile,
  pickPages,
} from "../src/window-check-pick.ts";
import { shortRunFirst } from "../src/window-check-whole.ts";

const HERE = join(import.meta.dir, "..");
const MOD = "mods/fleet-view/";
const made: string[] = [];
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "fc-wc-pick-"));
  made.push(d);
  return d;
};
const put = (dir: string, files: Record<string, string>) => {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
};
const git = (dir: string, ...args: string[]) => {
  const r = spawnSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
    { cwd: dir, encoding: "utf8", windowsHide: true },
  );
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
};
/** A repository whose branch changed `files` after main. */
const branchWith = (files: Record<string, string>) => {
  const dir = tmp();
  git(dir, "init", "-q", "-b", "main");
  put(dir, { "a.txt": "a\n" });
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "first");
  git(dir, "checkout", "-qb", "work");
  put(dir, files);
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "second");
  return dir;
};

describe("the list of which pages show which files", () => {
  test("every page names what draws it, and that is there", () => {
    expect(Object.keys(DRAWN_BY).sort()).toEqual([...PAGE_IDS].sort());
    const workspace = readFileSync(join(HERE, MOD, "workspace.js"), "utf8");
    for (const by of Object.values(DRAWN_BY)) {
      const [file = "", method] = by.split("#");
      expect(existsSync(join(HERE, MOD, file))).toBe(true);
      if (method) expect(workspace).toMatch(new RegExp(`\\n {2}${method}\\(`));
    }
  });

  test("a page's own file, one it loads, and one a tab of the project page uses", () => {
    const list = pagesByFile(HERE);
    expect(list.get(`${MOD}prs.js`)).toEqual(["project-prs"]);
    expect(list.get(`${MOD}prdata.js`)).toEqual(["project-prs"]);
    expect(list.get(`${MOD}servicesview.js`)).toContain("services");
    expect(list.get(`${MOD}servicesview.js`)).toContain("machine-services");
    // The Epics tab is a method of workspace.js, which loads every page's file: only what the method uses counts.
    expect(list.get(`${MOD}artifacts.js`)).toContain("project-epics");
    // The Settings tab asks the page to read again, which reads for every page: it shows no Ship's Log for that.
    expect(list.get(`${MOD}shipslog.js`)).toEqual(["shipslog"]);
    expect(list.get(`${MOD}sidebar.js`)).toEqual(PAGE_IDS);
    expect(list.get(`${MOD}lib.js`)?.length).toBeGreaterThan(
      PAGE_IDS.length / 2,
    );
  });
});

describe("the pages picked for a change", () => {
  test("a file nearly every page shows, and one on no list, leave the others' pages picked", () => {
    const p = pickPages(HERE, [`${MOD}lib.js`, `${MOD}prs.js`, "README.md"]);
    expect(p.pages).toEqual(["project-prs"]);
    expect(p.everywhere).toEqual([`${MOD}lib.js`]);
  });

  test("nothing is picked when the short run would be most of the whole one", () => {
    expect(pickPages(HERE, [`${MOD}lib.js`]).pages).toEqual([]);
    const own = Object.values(DRAWN_BY).map((b) => MOD + b.split("#")[0]);
    expect(pickPages(HERE, own).pages).toEqual([]);
  });

  test("a src file a page reads through names that page (P32.SS1.SH2.T13)", () => {
    expect(pickPages(HERE, ["src/topology.ts"])).toEqual({
      pages: ["topology"],
      files: ["src/topology.ts"],
      everywhere: [],
    });
    expect(pickPages(HERE, ["src/waste.ts", "src/bugs.ts"]).pages).toEqual([
      "dashboard",
      "project-overview",
      "bugs",
      "spend",
    ]);
    // One that many pages share is left to the whole run; one no page reads, or only the frame, picks nothing.
    expect(pickPages(HERE, ["src/bearings.ts"]).everywhere).toEqual([
      "src/bearings.ts",
    ]);
    for (const f of ["src/hq.ts", "src/search.ts"])
      expect(pickPages(HERE, [f])).toEqual({
        pages: [],
        files: [],
        everywhere: [],
      });
  });

  test("the changed files are the branch's own, committed or not", () => {
    const dir = branchWith({ "b.txt": "b\n" });
    put(dir, { "a.txt": "changed\n" });
    expect(changedFiles(dir).sort()).toEqual(["a.txt", "b.txt"]);
  });
});

describe("fleetctl window check", () => {
  /** The command on `checkout`, with a driver that writes down its words; `red`: a run of some pages ends with 1. */
  const check = async (checkout: string, args: string[], red = false) => {
    const dir = tmp();
    const driver = join(dir, "driver.ts");
    const log = join(dir, "ran");
    writeFileSync(
      driver,
      `import { appendFileSync } from "node:fs";
export async function runWindowCheck(args: string[]) {
  appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + "\\n");
  return args.includes("--page") && ${red} ? 1 : 0;
}
`,
    );
    const said: string[] = [];
    let recorded = 0;
    const code = await runWindowCheckEntry(
      args,
      { out: (l) => said.push(l), err: (l) => said.push(l) },
      driver,
      async (_, run) => {
        recorded++;
        return { code: await run(), lines: [] };
      },
      async () => undefined,
      (_, ...rest) => shortRunFirst(checkout, ...rest),
    );
    const ran = existsSync(log)
      ? readFileSync(log, "utf8")
          .trim()
          .split("\n")
          .map((l) => JSON.parse(l) as string[])
      : [];
    return { code, said: said.join("\n"), recorded, ran };
  };
  const MADE_UP = { "assets/demo/sample-fleet.json": "{}\n" };

  test("a change to the made-up fleet: Projects, Overview, Board, Tasks, Epics and Map first, then the whole", async () => {
    const out = tmp();
    const whole = ["--out", out, "--press", "all", "--split", "3"];
    const r = await check(branchWith(MADE_UP), whole);
    expect(r.said).toContain(
      ": Projects, Overview, Board, Tasks, Epics, Map (",
    );
    expect(MADE_UP_PAGES).toEqual([
      "projects",
      "project-overview",
      "project-board",
      "project-tasks",
      "project-epics",
      "map",
    ]);
    expect(r.ran).toEqual([
      [
        "--split",
        "3",
        "--page",
        MADE_UP_PAGES.join(","),
        "--press",
        "page",
        "--out",
        join(out, "short-run"),
      ],
      whole,
    ]);
    // Only the whole run is kept for the landing gate.
    expect([r.code, r.recorded]).toEqual([0, 1]);
  });

  test("red in the short run: the whole one does not start", async () => {
    const r = await check(
      branchWith(MADE_UP),
      ["--out", tmp(), "--press", "none"],
      true,
    );
    expect([r.code, r.recorded, r.ran.length]).toEqual([1, 0, 1]);
    // What was asked not to be pressed is not pressed in the short run either.
    expect(r.ran[0]?.join(" ")).toContain("--press none");
    expect(r.said).toContain("the whole check does not start");
  });

  test("no short run before a run that is not whole, or when no listed file changed", async () => {
    const dir = branchWith(MADE_UP);
    for (const args of [["--page", "map"], ["--button", "x"], ["--bad-days"]])
      expect((await check(dir, args)).ran.length).toBe(1);
    const r = await check(branchWith({ "docs/a.md": "a\n" }), []);
    expect([r.code, r.ran.length]).toEqual([0, 1]);
  });
});
