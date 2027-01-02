// `fleetctl project new` makes the folder, the first commit and the registration, as recorded steps
// (spec part 4.2). Every trial uses a throwaway fleet home and a throwaway projects folder.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/cli.ts";

let root: string;
let home: string;
let projects: string;
let before: string | undefined;

beforeEach(() => {
  before = process.env.FLEET_HOME;
  root = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-new-")));
  home = join(root, "home");
  projects = join(root, "projects");
  mkdirSync(home, { recursive: true });
  mkdirSync(projects, { recursive: true });
  writeFileSync(
    join(home, "settings.json"),
    JSON.stringify({ sector: "here", projects_root: projects }),
  );
  process.env.FLEET_HOME = home;
});

afterEach(() => {
  if (before === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = before;
  rmSync(root, { recursive: true, force: true });
});

async function fleetctl(...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(
    args,
    (l) => out.push(l),
    (l) => err.push(l),
  );
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const newDemo = (...more: string[]) =>
  fleetctl(
    "project",
    "new",
    "--name",
    "demo",
    "--desc",
    "a demo",
    "--feature",
    "Sign in",
    "--no-github",
    ...more,
  );

const git = (cwd: string, ...args: string[]) =>
  spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    windowsHide: true,
  }).stdout.trim();

const runs = async () =>
  JSON.parse((await fleetctl("project", "runs", "--json")).out).runs;

describe("project new", () => {
  test("makes the folder with one commit holding the README, and lists the project", async () => {
    await newDemo();

    const dir = join(projects, "demo");
    expect(git(dir, "rev-list", "--count", "HEAD")).toBe("1");
    expect(git(dir, "branch", "--show-current")).toBe("main");
    const readme = git(dir, "show", "HEAD:README.md");
    expect(readme).toContain("# demo");
    expect(readme).toContain("a demo");
    expect(git(dir, "status", "--porcelain")).toBe("");
    // The plain listing names the project; the description is in --json.
    expect((await fleetctl("spacedock", "ls")).out).toMatch(/^demo +/m);
    const list = JSON.parse((await fleetctl("spacedock", "ls", "--json")).out);
    expect(list.find((s: { name: string }) => s.name === "demo").desc).toBe(
      "a demo",
    );
  });

  test("run again, says the project exists and changes nothing", async () => {
    await newDemo();
    const dir = join(projects, "demo");
    const state = () => ({
      head: git(dir, "rev-parse", "HEAD"),
      list: readFileSync(join(home, "spacedocks.json"), "utf8"),
      runs: readdirSync(join(home, "project-runs")),
    });
    const was = state();

    const r = await newDemo();

    expect(r.code).toBe(1);
    expect(r.err).toContain("a project named demo exists");
    expect(state()).toEqual(was);
  });

  test("project runs shows the run with each step's state", async () => {
    const r = await newDemo();

    const listing = (await fleetctl("project", "runs")).out;

    expect(listing).toMatch(/new +demo +stopped/);
    expect(listing).toMatch(/1\. folder +done/);
    expect(listing).toMatch(/2\. github +passed over/);
    expect(listing).toMatch(/3\. register +done/);
    expect(listing).toMatch(/4\. ask +stopped .*not built yet/);
    // The last step is another ticket's: the command says where the run stopped and how to go on.
    expect(r.code).toBe(1);
    expect(r.err).toContain("not built yet");
    expect(r.err).toContain(`fleetctl project go-on ${(await runs())[0].id}`);
  });

  test("the run keeps the features word for word, and the entry says new until it ends", async () => {
    await fleetctl(
      "project",
      "new",
      "--name=demo",
      "--desc",
      "a demo",
      "--feature",
      "Sign in: with a passkey: no password",
      "--feature=Export",
      "--no-github",
    );

    const record = JSON.parse(
      readFileSync(
        join(home, "project-runs", `${(await runs())[0].id}.json`),
        "utf8",
      ),
    );
    expect(record.input.features).toEqual([
      "Sign in: with a passkey: no password",
      "Export",
    ]);
    const list = JSON.parse((await fleetctl("spacedock", "ls", "--json")).out);
    expect(list.find((s: { name: string }) => s.name === "demo").status).toBe(
      "new",
    );
  });

  test("without --no-github the GitHub step stops the run before the registration", async () => {
    await fleetctl(
      "project",
      "new",
      "--name",
      "demo",
      "--desc",
      "a demo",
      "--feature",
      "Sign in",
    );

    const [run] = await runs();
    expect(run.steps.map((s: { state: string }) => s.state)).toEqual([
      "done",
      "stopped",
      "waiting",
      "waiting",
    ]);
    const again = await newDemo();
    expect(again.err).toContain(
      `is there already; go on with: fleetctl project go-on ${run.id}`,
    );
  });

  const refused = async (args: string[], words: string) => {
    const r = await fleetctl("project", "new", ...args);
    expect(r.code).toBe(1);
    expect(r.err).toContain(words);
    expect(readdirSync(projects)).toEqual([]);
    expect(existsSync(join(home, "project-runs"))).toBe(false);
  };
  const ok = ["--desc", "d", "--feature", "f", "--no-github"];

  test("refuses a bad name before anything is made", async () => {
    for (const name of ["../x", "a b", ".hidden", "a/b"])
      await refused(["--name", name, ...ok], "is not a project name");
  });

  test("refuses what is missing before anything is made", async () => {
    await refused(ok, "--name is needed");
    await refused(["--name", "demo", "--feature", "f"], "--desc is needed");
    await refused(["--name", "demo", "--desc", "d"], "--feature is needed");
    await refused(
      ["--name", "demo", "--desc", "d", "--feature", " "],
      "--feature is needed",
    );
    await refused(["--name", "demo", ...ok, "--public"], "unknown option");
  });

  test("refuses another machine rather than making the project here", async () => {
    await refused(
      ["--name", "demo", ...ok, "--machine", "elsewhere"],
      "run it on elsewhere",
    );
  });

  test("takes this machine's own name", async () => {
    await newDemo("--machine", "here");

    expect(existsSync(join(projects, "demo", "README.md"))).toBe(true);
  });

  test("refuses a folder that exists and leaves it as it was", async () => {
    mkdirSync(join(projects, "demo"));

    const r = await newDemo();

    expect(r.code).toBe(1);
    expect(r.err).toContain("is there already");
    expect(readdirSync(join(projects, "demo"))).toEqual([]);
    expect(existsSync(join(home, "project-runs"))).toBe(false);
  });

  test("refuses when no projects folder is set", async () => {
    writeFileSync(join(home, "settings.json"), "{}");

    await refused(["--name", "demo", ...ok], "no projects folder is set");
  });
});
