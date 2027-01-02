// `fleetctl project candidates --github` (spec part 4.3, list 2) and the clone step: a throwaway
// fleet home and repositories, and a stand-in for GitHub's command line. No test reaches GitHub.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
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
import { runFleetRoot } from "../src/fleets.ts";
import { cloneRepository } from "../src/github-repos.ts";
import {
  type CandidatesOptions,
  runProjectCandidates,
} from "../src/project-candidates.ts";

let base: string;
let projects: string;
let fleetHomeBefore: string | undefined;

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "github-repos-")));
  projects = join(base, "projects");
  mkdirSync(projects);
  fleetHomeBefore = process.env.FLEET_HOME;
  process.env.FLEET_HOME = join(base, "home");
  expect(runFleetRoot([projects], { out: () => {}, err: () => {} })).toBe(0);
});

afterEach(() => {
  if (fleetHomeBefore === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = fleetHomeBefore;
  rmSync(base, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  expect(r.status).toBe(0);
  return r.stdout.trim();
}

/** A repository in the projects folder whose origin is `url`. */
function repo(name: string, url?: string): string {
  const dir = join(projects, name);
  mkdirSync(dir);
  git(dir, "init", "-q");
  if (url !== undefined) git(dir, "remote", "add", "origin", url);
  return dir;
}

const listed = (name: string, visibility: "PUBLIC" | "PRIVATE") => ({
  nameWithOwner: `someone/${name}`,
  visibility,
  url: `https://github.com/someone/${name}`,
});

const FOUR = [
  listed("alpha", "PRIVATE"),
  listed("beta", "PUBLIC"),
  listed("gamma", "PRIVATE"),
  listed("delta", "PUBLIC"),
];

const SIGNED_OUT =
  'console.error("To get started with GitHub CLI, please run:  gh auth login"); process.exit(4);';

/** The stand-in for `gh`: `body` is what it does, with its arguments in `a`. */
function gh(body: string): string[] {
  const file = join(base, "gh-stand-in.ts");
  writeFileSync(file, `const a = process.argv.slice(2);\n${body}\n`);
  return [process.execPath, file];
}

const answers = (list: unknown): string[] =>
  gh(`console.log(${JSON.stringify(JSON.stringify(list))});`);

/** No other machine, unless `machines` names some: `--fleet <name>` does what its body says. */
function fleet(machines: Record<string, string> = {}): string[] {
  const file = join(base, `fleet-${Object.keys(machines).join("-")}.ts`);
  const listing = JSON.stringify({
    fleets: Object.keys(machines).map((name) => ({ name, compatible: true })),
    unreachable: [],
  });
  writeFileSync(
    file,
    `const a = process.argv.slice(2);
if (a[0] === "fleet") console.log(${JSON.stringify(listing)});
${Object.entries(machines)
  .map(([name, body]) => `if (a[1] === ${JSON.stringify(name)}) { ${body} }`)
  .join("\n")}
`,
  );
  return [process.execPath, file];
}

async function candidates(args: string[], o: CandidatesOptions) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runProjectCandidates(
    args,
    { out: (l) => out.push(l), err: (l) => err.push(l) },
    { ...o, self: o.self ?? fleet() },
  );
  return { code, out, err, text: out.join("\n") };
}

const lineOf = (out: string[], name: string): string =>
  out.find((l) => l.startsWith(`github  someone/${name}  `)) ?? "";

describe("fleetctl project candidates --github", () => {
  test("lists the four, each private or public, and marks the one already cloned", async () => {
    const dir = repo("beta-here", "git@github.com:Someone/Beta.git");
    const r = await candidates(["--github"], { gh: answers(FOUR) });
    expect(r.err).toEqual([]);
    expect(r.code).toBe(0);
    expect(lineOf(r.out, "alpha")).toEndWith("  private  no clone");
    expect(lineOf(r.out, "beta")).toContain("  public  cloned on ");
    expect(lineOf(r.out, "beta")).toEndWith(dir);
    expect(lineOf(r.out, "gamma")).toEndWith("  private  no clone");
    expect(lineOf(r.out, "delta")).toEndWith("  public  no clone");
    // The local list comes too.
    expect(r.text).toContain(`${dir}  not registered`);
  });

  test("with GitHub off, the last list comes back marked with its age", async () => {
    await candidates(["--github"], { gh: answers(FOUR), now: () => 1_000_000 });
    const r = await candidates(["--github"], {
      gh: gh('console.error("no network"); process.exit(1);'),
      now: () => 1_000_000 + 3 * 60_000,
    });
    expect(r.code).toBe(0);
    expect(r.out.filter((l) => l.startsWith("github  someone/"))).toHaveLength(
      4,
    );
    expect(r.text).toContain("github  list read 3 min ago");
    expect(r.text).toContain("no network");
  });

  test("--kept gives the last list at once and asks GitHub nothing", async () => {
    await candidates(["--github"], { gh: answers(FOUR), now: () => 0 });
    const asked = join(base, "asked");
    const r = await candidates(["--github", "--kept", "--json"], {
      gh: gh(
        `require("node:fs").writeFileSync(${JSON.stringify(asked)}, ""); process.exit(1);`,
      ),
      now: () => 7_200_000,
    });
    const got = JSON.parse(r.text).github;
    expect(got.repositories).toHaveLength(4);
    expect(got.ageSeconds).toBe(7200);
    expect(existsSync(asked)).toBe(false);
  });

  test("not signed in: it says so and the local list still comes", async () => {
    const dir = repo("local-one");
    const r = await candidates(["--github"], { gh: gh(SIGNED_OUT) });
    expect(r.code).toBe(0);
    expect(r.text).toContain(`${dir}  not registered`);
    expect(r.text).toContain("github  not signed in to GitHub (gh auth login)");
  });

  test("a clone held by another machine is marked with that machine", async () => {
    const there = {
      repositories: [],
      machines: [{ machine: "x", state: "read" }],
      clones: [
        { machine: "x", folder: "/srv/code/gamma", slug: "someone/gamma" },
      ],
    };
    const r = await candidates(["--github"], {
      gh: answers(FOUR),
      self: fleet({
        rog: `console.log(${JSON.stringify(JSON.stringify(there))});`,
      }),
    });
    expect(lineOf(r.out, "gamma")).toEndWith("cloned on rog: /srv/code/gamma");
  });

  test("when `fleet ls` fails, --json holds the reason and the exit is still 0", async () => {
    const broken = join(base, "broken-fleet.ts");
    writeFileSync(
      broken,
      'console.error("core_not_running"); process.exit(1);\n',
    );
    const self = [process.execPath, broken];
    for (const args of [["--json"], ["--github", "--json"]]) {
      const r = await candidates(args, { gh: answers(FOUR), self });
      expect(r.code).toBe(0);
      expect(JSON.parse(r.text).others).toEqual({
        state: "not read",
        reason: "core_not_running",
      });
    }
  });

  const answering = (got: unknown): string =>
    `console.log(${JSON.stringify(JSON.stringify(got))});`;
  const gammaThere = {
    repositories: [],
    machines: [{ machine: "x", state: "read" }],
    clones: [
      { machine: "x", folder: "/srv/code/gamma", slug: "someone/gamma" },
    ],
  };
  const named = (text: string, name: string) =>
    JSON.parse(text).github.repositories.find(
      (r: { name: string }) => r.name === `someone/${name}`,
    );

  test('a machine not read, or too old to list clones, makes it "not known", never "no clone"', async () => {
    const self = fleet({
      // Refuses `--github`, as a fleetctl from before it does.
      old: `if (a.includes("--github")) { console.error("fleetctl project candidates --github: not built yet"); process.exit(1); } ${answering({ repositories: [], machines: [{ machine: "x", state: "read" }] })}`,
      dark: 'console.error("not reachable"); process.exit(1);',
      rog: answering(gammaThere),
    });
    const o = { gh: answers(FOUR), self };
    const r = await candidates(["--github"], o);
    expect(lineOf(r.out, "alpha")).toEndWith("  not known on dark, old");
    expect(lineOf(r.out, "gamma")).toEndWith("cloned on rog: /srv/code/gamma");
    expect(r.text).not.toContain("no clone");
    const json = (await candidates(["--github", "--json"], o)).out[0] as string;
    expect(named(json, "alpha").notKnownOn).toEqual(["dark", "old"]);
    expect(named(json, "gamma").notKnownOn).toBeUndefined();
  });

  test("a machine that fails for another reason is not asked a second time", async () => {
    const asked = join(base, "asked");
    const self = fleet({
      bad: `require("node:fs").appendFileSync(${JSON.stringify(asked)}, "."); console.error("disk is full"); process.exit(1);`,
    });
    const r = await candidates(["--github"], { gh: answers(FOUR), self });
    expect(r.text).toContain("bad  not read: disk is full");
    expect(readFileSync(asked, "utf8")).toBe(".");
  });

  test("a kept list with no usable time of reading is ignored", async () => {
    for (const readAt of [undefined, "yesterday", 1e20]) {
      writeFileSync(
        join(base, "home", "github-repos.json"),
        JSON.stringify({ readAt, repositories: [] }),
      );
      const r = await candidates(["--github", "--kept"], { gh: answers(FOUR) });
      expect(r.code).toBe(0);
      expect(lineOf(r.out, "alpha")).toContain("private");
    }
  });

  test('when `fleet ls` fails, no repository is said to have "no clone"', async () => {
    const broken = join(base, "broken-fleet.ts");
    writeFileSync(broken, "process.exit(1);\n");
    const r = await candidates(["--github"], {
      gh: answers(FOUR),
      self: [process.execPath, broken],
    });
    expect(lineOf(r.out, "alpha")).toEndWith("  not known on other machines");
  });

  test("with no projects folder here, other machines' clones still show", async () => {
    process.env.FLEET_HOME = join(base, "bare-home");
    const r = await candidates(["--github"], {
      gh: answers(FOUR),
      self: fleet({ rog: answering(gammaThere) }),
    });
    expect(lineOf(r.out, "gamma")).toEndWith("cloned on rog: /srv/code/gamma");
    expect(lineOf(r.out, "alpha")).toContain("  not known on ");
  });

  test("at 1000 repositories the list is said to be possibly cut short", async () => {
    const many = (n: number) =>
      answers(Array.from({ length: n }, (_, i) => listed(`r${i}`, "PUBLIC")));
    const note = "github  the list may be cut short at 1000 repositories";
    const under = await candidates(["--github"], { gh: many(999) });
    expect(under.out).not.toContain(note);
    const full = await candidates(["--github"], { gh: many(1000) });
    expect(full.out).toContain(note);
    const json = await candidates(["--github", "--json"], { gh: many(1000) });
    expect(JSON.parse(json.text).github.cutShort).toBe(true);
  });

  test("without --github the --json answer is as it was", async () => {
    repo("alpha", "https://github.com/someone/alpha");
    const r = await candidates(["--json"], {});
    expect(Object.keys(JSON.parse(r.text))).toEqual([
      "repositories",
      "machines",
    ]);
  });
});

describe("cloning a GitHub repository", () => {
  /** A stand-in whose `repo clone` clones a throwaway repository of this test's. */
  function cloning(): string[] {
    const source = join(base, "source");
    mkdirSync(source);
    git(source, "init", "-q");
    writeFileSync(join(source, "README.md"), "hello\n");
    git(source, "add", "README.md");
    git(
      source,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.invalid",
      "commit",
      "-qm",
      "one",
    );
    return gh(
      `const { spawnSync } = require("node:child_process");
const run = (...x) => spawnSync("git", x, { stdio: "inherit" }).status;
if (a[0] !== "repo" || a[1] !== "clone") process.exit(2);
if (run("clone", "-q", ${JSON.stringify(source)}, a[3]) !== 0) process.exit(1);
process.exit(run("-C", a[3], "remote", "set-url", "origin", "https://github.com/" + a[2] + ".git"));`,
    );
  }

  test("an address is cloned into <projects folder>/<name>, and a second time changes nothing", async () => {
    const o = { gh: cloning() };
    const want = join(projects, "widget");
    const first = await cloneRepository(
      "https://github.com/someone/widget.git",
      o,
    );
    expect(first).toEqual({ folder: want, cloned: true });
    // Trimmed: git on Windows may check the file out with CRLF.
    expect(readFileSync(join(want, "README.md"), "utf8").trim()).toBe("hello");
    const again = await cloneRepository("someone/widget", o);
    expect(again).toEqual({ folder: want, cloned: false });
  });

  test("a folder of that name holding something else is refused and left alone", async () => {
    const dir = repo("widget", "https://github.com/other/widget");
    const r = await cloneRepository("someone/widget", { gh: cloning() });
    expect(r).toEqual({ error: expect.stringContaining("already exists") });
    expect(git(dir, "remote", "get-url", "origin")).toBe(
      "https://github.com/other/widget",
    );
  });

  test("what is not a GitHub address is refused", async () => {
    const o = { gh: cloning() };
    for (const bad of ["https://example.com/a/b", "someone/..", "-x/y", "a"])
      expect(await cloneRepository(bad, o)).toEqual({
        error: expect.stringContaining("not a GitHub"),
      });
  });

  test("not signed in: the clone says so", async () => {
    const r = await cloneRepository("someone/widget", { gh: gh(SIGNED_OUT) });
    expect(r).toEqual({
      error: expect.stringContaining("not signed in to GitHub"),
    });
    expect(existsSync(join(projects, "widget"))).toBe(false);
  });

  test("a chosen machine is asked to clone into its own projects folder", async () => {
    const got = join(base, "got");
    const self = fleet({
      rog: `require("node:fs").writeFileSync(${JSON.stringify(got)}, a.join(" ")); console.log(JSON.stringify({ folder: "/srv/code/widget", cloned: true }));`,
    });
    const r = await cloneRepository("someone/widget", { machine: "rog", self });
    expect(r).toEqual({ folder: "/srv/code/widget", cloned: true });
    expect(readFileSync(got, "utf8")).toBe(
      "--fleet rog project candidates --here --clone someone/widget --json",
    );
  });

  test("the asked machine clones through `--here --clone`", async () => {
    const r = await candidates(
      ["--here", "--clone", "someone/widget", "--json"],
      { gh: cloning() },
    );
    expect(r.code).toBe(0);
    expect(JSON.parse(r.text)).toEqual({
      folder: join(projects, "widget"),
      cloned: true,
    });
  });
});
