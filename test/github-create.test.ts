// The GitHub step of `fleetctl project new` (spec part 4.2, step 2): a private repository, then a
// push of main. GitHub is a stand-in: `gh` is a script, and its repository is a local bare one that
// git is told to use for the GitHub address, so the push is a real one. Nothing reaches GitHub.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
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
import { main } from "../src/cli.ts";

let root: string;
let home: string;
let projects: string;
const kept = [
  "FLEET_HOME",
  "FLEETCTL_GH",
  "GIT_CONFIG_COUNT",
  "GIT_CONFIG_KEY_0",
  "GIT_CONFIG_VALUE_0",
] as const;
let before: Record<string, string | undefined>;

beforeEach(() => {
  before = Object.fromEntries(kept.map((k) => [k, process.env[k]]));
  root = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-github-")));
  home = join(root, "home");
  projects = join(root, "projects");
  mkdirSync(home, { recursive: true });
  mkdirSync(projects, { recursive: true });
  writeFileSync(
    join(home, "settings.json"),
    JSON.stringify({ sector: "here", projects_root: projects }),
  );
  process.env.FLEET_HOME = home;
  process.env.GIT_CONFIG_COUNT = "1";
  process.env.GIT_CONFIG_KEY_0 = `url.${join(root, "github").replaceAll("\\", "/")}/.insteadOf`;
  process.env.GIT_CONFIG_VALUE_0 = "https://github.com/someone/";
});

afterEach(() => {
  for (const k of kept)
    if (before[k] === undefined) delete process.env[k];
    else process.env[k] = before[k];
  rmSync(root, { recursive: true, force: true });
});

/** The stand-in for `gh`; `create` is what `gh repo create` does, with its arguments in `a`. */
function standInGh(create: string): void {
  const script = join(root, "gh-stand-in.ts");
  writeFileSync(
    script,
    `import { appendFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
const a = process.argv.slice(2);
appendFileSync(${JSON.stringify(join(root, "calls"))}, JSON.stringify(a) + "\\n");
if (a[0] === "config") console.log("https");
else { ${create} }
`,
  );
  const exe = JSON.stringify(process.execPath);
  const windows = process.platform === "win32";
  const program = join(root, windows ? "gh.cmd" : "gh");
  writeFileSync(
    program,
    windows
      ? `@echo off\r\n${exe} "${script}" %*\r\n`
      : `#!/bin/sh\nexec ${exe} "${script}" "$@"\n`,
  );
  chmodSync(program, 0o755);
  process.env.FLEETCTL_GH = program;
}

const makes = () =>
  standInGh(
    `spawnSync("git", ["init", "-q", "--bare", ${JSON.stringify(join(root, "github"))} + "/" + a[2] + ".git"]);
console.log("https://github.com/someone/" + a[2]);`,
  );

const NAME_TAKEN =
  "GraphQL: Name already exists on this account (createRepository)";
const refuses = () =>
  standInGh(`console.error(${JSON.stringify(NAME_TAKEN)}); process.exit(1);`);

const calls = (): string[][] =>
  existsSync(join(root, "calls"))
    ? readFileSync(join(root, "calls"), "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l))
    : [];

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

const newDemo = () =>
  fleetctl(
    "project",
    "new",
    "--name",
    "demo",
    "--desc",
    "a demo",
    "--feature",
    "Sign in",
  );

const git = (cwd: string, ...args: string[]) =>
  spawnSync("git", args, { cwd, encoding: "utf8" }).stdout.trim();

const theRun = async () =>
  JSON.parse((await fleetctl("project", "runs", "--json")).out).runs[0];

const step = async (name: string) =>
  (await theRun()).steps.find((s: { name: string }) => s.name === name);

const demo = () => join(projects, "demo");
const onGithub = () => join(root, "github", "demo.git");
const origin = () => git(demo(), "config", "--get", "remote.origin.url");

describe("the GitHub step", () => {
  test("makes a private repository named demo, then pushes main", async () => {
    makes();

    await newDemo();

    expect(calls()[0]).toEqual(["repo", "create", "demo", "--private"]);
    expect(calls().flat()).not.toContain("--public");
    // The stand-in makes the repository empty, so main is there only by a later push.
    expect(git(onGithub(), "rev-parse", "main")).toBe(
      git(demo(), "rev-parse", "HEAD"),
    );
    expect(origin()).toBe("https://github.com/someone/demo.git");
    expect((await step("github")).state).toBe("done");
    expect((await step("register")).state).toBe("done");
  });

  test("a refusal stops the step with GitHub's own words and undoes nothing", async () => {
    refuses();

    const r = await newDemo();

    expect(r.code).toBe(1);
    expect(r.err).toContain(NAME_TAKEN);
    expect(await step("github")).toMatchObject({
      state: "stopped",
      result: NAME_TAKEN,
    });
    expect((await step("register")).state).toBe("waiting");
    expect(existsSync(join(demo(), "README.md"))).toBe(true);
    expect(git(demo(), "rev-list", "--count", "HEAD")).toBe("1");
    expect(origin()).toBe("");
  });

  test("go-on tries again", async () => {
    refuses();
    await newDemo();
    makes();

    await fleetctl("project", "go-on", (await theRun()).id);

    expect((await step("github")).state).toBe("done");
    expect(git(onGithub(), "rev-parse", "main")).not.toBe("");
  });

  test("go-on --without-github ends the GitHub step, and the project has no origin", async () => {
    refuses();
    await newDemo();
    const { id } = await theRun();

    const r = await fleetctl("project", "go-on", id, "--without-github");

    expect(r.err).not.toContain("unknown option");
    expect((await step("github")).state).toBe("passed over");
    expect((await step("register")).state).toBe("done");
    expect(origin()).toBe("");
    expect(calls()).toHaveLength(1);
    // The last step keeps the first ask for the agent that plans the new project.
    expect(await step("ask")).toMatchObject({
      state: "done",
      result: "recorded first ask as P1.SS1.SH1.T1 (new-project)",
    });
  });

  test("--without-github names a repository already made, so it is not forgotten", async () => {
    // GitHub makes it, but the push fails.
    standInGh(`console.log("https://github.com/someone/" + a[2]);`);
    await newDemo();

    await fleetctl("project", "go-on", (await theRun()).id, "--without-github");

    expect(await step("github")).toMatchObject({
      state: "passed over",
      result:
        "--without-github was given; the private repository someone/demo was made, kept on GitHub, not connected",
    });
    expect(origin()).toBe("");
  });

  test("--without-github is refused once the repository is made", async () => {
    makes();
    await newDemo();

    const r = await fleetctl(
      "project",
      "go-on",
      (await theRun()).id,
      "--without-github",
    );

    expect(r.code).toBe(1);
    expect(r.err).toContain("no GitHub step left to pass over");
    expect(origin()).toBe("https://github.com/someone/demo.git");
  });

  test("a push that fails leaves no origin, and go-on pushes without making a second repository", async () => {
    // GitHub answers with an address, but there is nothing to push to yet.
    standInGh(`console.log("https://github.com/someone/" + a[2]);`);
    await newDemo();
    expect((await step("github")).state).toBe("stopped");
    expect(origin()).toBe("");

    git(root, "init", "-q", "--bare", onGithub());
    await fleetctl("project", "go-on", (await theRun()).id);

    expect((await step("github")).state).toBe("done");
    expect(calls().filter((c) => c[1] === "create")).toHaveLength(1);
  });

  test("a test with no stand-in never asks the real GitHub", async () => {
    delete process.env.FLEETCTL_GH;

    await newDemo();

    expect((await step("github")).result).toContain("stand-in");
  });
});
