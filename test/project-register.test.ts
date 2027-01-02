// `fleetctl project register` (task P36.SS11.SH1.T1, spec parts 4.3 and 4.4), run through main() on a throwaway fleet
// home and throwaway repositories. The scan's agent and GitHub's command line are stand-ins.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { main } from "../src/cli.ts";
import { listSpacedocks } from "../src/fleet-home.ts";
import { runFleetRoot } from "../src/fleets.ts";
import { registerStandIns } from "../src/project-register.ts";
import { listRuns, runState } from "../src/project-runs.ts";
import { scanAgents } from "../src/project-scan.ts";

const repo = join(import.meta.dir, "..");
const real = { ...scanAgents };
const envBefore = { ...process.env };
let base: string;

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-register-")));
  process.env.FLEET_HOME = join(base, "fleet-home");
});

afterEach(() => {
  Object.assign(scanAgents, real);
  delete registerStandIns.self;
  for (const k of ["FLEET_HOME", "FLEETCTL_GH"]) {
    if (envBefore[k] === undefined) delete process.env[k];
    else process.env[k] = envBefore[k];
  }
  rmSync(base, { recursive: true, force: true });
});

const gitEnv: Record<string, string | undefined> = {
  ...process.env,
  GIT_CONFIG_COUNT: "0",
};
delete gitEnv.GIT_CONFIG_KEY_0;
delete gitEnv.GIT_CONFIG_VALUE_0;

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: gitEnv });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

/** A small repository with one commit. */
function repository(dir: string): string {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.invalid");
  git(dir, "config", "user.name", "t");
  writeFileSync(join(dir, "README.md"), "# Shop\n");
  git(dir, "add", "README.md");
  git(dir, "commit", "-q", "-m", "say what the shop is");
  return dir;
}

const PROPOSAL = JSON.stringify({
  areas: [
    {
      title: "Shop",
      from: ["README.md"],
      sure: true,
      features: [
        {
          title: "Front page",
          state: "there",
          from: ["README.md"],
          sure: true,
          done: [
            {
              title: "say what the shop is",
              date: "2027-01-01",
              from: ["README.md"],
              sure: true,
            },
          ],
          left: [],
        },
      ],
    },
  ],
});

/** The scan's agent: answers at once, or fails with `why`. */
function agent(why?: string): { calls: number } {
  const made = { calls: 0 };
  scanAgents.ask = async () => {
    made.calls++;
    if (why !== undefined) throw new Error(why);
    return { text: PROPOSAL };
  };
  return made;
}

async function project(...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(
    ["project", ...args],
    (l) => out.push(l),
    (l) => err.push(l),
  );
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const registerRuns = () =>
  listRuns().runs.filter((r) => r.workflow === "register");

const steps = () =>
  registerRuns().map((r) => r.steps.map((s) => [s.name, s.state]));

/** Nothing was made: no run, nothing on the list, no silo in the folder. */
function nothingMade(dir: string): void {
  expect(listRuns().runs).toEqual([]);
  expect(listSpacedocks()).toEqual([]);
  expect(existsSync(join(dir, ".fleet"))).toBe(false);
}

test("register runs prepare, scan and proposal waits, and lists the project", async () => {
  const dir = repository(join(base, "shop"));
  agent();
  const r = await project("register", dir, "--scan", "quick");
  expect(r.err).toBe("");
  expect(r.code).toBe(0);
  expect(steps()).toEqual([
    [
      ["clone", "passed over"],
      ["prepare", "done"],
      ["scan", "done"],
      ["proposal waits", "done"],
    ],
  ]);
  expect(r.out).toContain("proposal waits");
  const runs = (await project("runs")).out;
  for (const name of ["prepare", "scan", "proposal waits"])
    expect(runs).toMatch(new RegExp(`\\d\\. ${name}\\s+done`));
  expect(listSpacedocks().map((s) => [s.path, s.status])).toEqual([
    [dir, undefined],
  ]);
  const ls: string[] = [];
  await main(
    ["spacedock", "ls"],
    (l) => ls.push(l),
    () => {},
  );
  expect(ls.join("\n")).toContain("shop");
  expect((await project("proposal", "show", "shop")).out).toContain(
    "Front page",
  );
});

test("the project is registering until the proposal waits", async () => {
  const dir = repository(join(base, "slow"));
  let during: string | undefined;
  scanAgents.ask = async () => {
    during = listSpacedocks()[0]?.status;
    return { text: PROPOSAL };
  };
  expect((await project("register", dir)).code).toBe(0);
  expect(during).toBe("registering");
  expect(listSpacedocks()[0]?.status).toBeUndefined();
});

test("a repository inside another repository is refused in words before anything is made", async () => {
  const outer = repository(join(base, "outer"));
  const inner = repository(join(outer, "inner"));
  const asked = agent();
  const r = await project("register", inner, "--scan", "quick");
  expect(r.code).toBe(1);
  expect(r.err).toContain(`sits inside the repository ${outer}`);
  expect(asked.calls).toBe(0);
  nothingMade(inner);
});

test("a second copy of a project whose home is elsewhere is refused before anything is made", async () => {
  const projects = join(base, "projects");
  const home = repository(join(projects, "shop"));
  git(home, "remote", "add", "origin", "https://github.com/example/shop.git");
  const copy = repository(join(base, "elsewhere", "shop"));
  git(copy, "remote", "add", "origin", "https://github.com/example/shop.git");
  expect(runFleetRoot([projects], { out: () => {}, err: () => {} })).toBe(0);
  const r = await project("register", copy);
  expect(r.code).toBe(1);
  expect(r.err).toContain(`whose home is ${home}`);
  nothingMade(copy);
});

test("a folder that is no repository, and one with no commit, are refused before anything is made", async () => {
  const plain = join(base, "plain");
  mkdirSync(plain);
  expect((await project("register", plain)).err).toContain(
    "not inside a git repository",
  );
  git(plain, "init", "-q");
  expect((await project("register", plain)).err).toContain("no commit");
  expect((await project("register", join(base, "nowhere"))).err).toContain(
    "not a folder or a GitHub address",
  );
  nothingMade(plain);
});

test("a stopped scan goes on with go-on and the project is registered once", async () => {
  const dir = repository(join(base, "halfway"));
  agent("the network went away");
  const stopped = await project("register", dir);
  expect(stopped.code).toBe(1);
  expect(stopped.err).toContain("the network went away");
  const [run] = registerRuns();
  expect(run && runState(run)).toBe("stopped");
  expect(stopped.err).toContain(`fleetctl project go-on ${run?.id}`);
  expect(listSpacedocks()[0]?.status).toBe("registering");

  const again = await project("register", dir);
  expect(again.code).toBe(1);
  expect(again.err).toContain(`fleetctl project go-on ${run?.id}`);

  const asked = agent();
  const r = await project("go-on", run?.id ?? "");
  expect(r.code).toBe(0);
  expect(asked.calls).toBe(1);
  expect(registerRuns()).toHaveLength(1);
  expect(listSpacedocks()).toHaveLength(1);
  expect(listSpacedocks()[0]?.status).toBeUndefined();

  const third = await project("register", dir);
  expect(third.code).toBe(1);
  expect(third.err).toContain("already registered");
});

test("a register killed in the middle of its scan goes on and is not registered twice", async () => {
  const dir = repository(join(base, "killed"));
  const ready = join(base, "scanning");
  const child = join(base, "child.ts");
  const at = (file: string) =>
    JSON.stringify(pathToFileURL(join(repo, "src", file)).href);
  writeFileSync(
    child,
    `import { writeFileSync } from "node:fs";
import { main } from ${at("cli.ts")};
import { scanAgents } from ${at("project-scan.ts")};
scanAgents.ask = () => {
  writeFileSync(${JSON.stringify(ready)}, "");
  return new Promise(() => setInterval(() => {}, 1000));
};
await main(["project", "register", ${JSON.stringify(dir)}], () => {}, () => {});
`,
  );
  const going = spawn(process.execPath, [child], {
    env: process.env,
    stdio: "ignore",
  });
  const ended = new Promise((done) => going.on("close", done));
  try {
    for (let i = 0; i < 600 && !existsSync(ready); i++) await Bun.sleep(50);
    expect(existsSync(ready)).toBe(true);
    const meanwhile = await project("register", dir);
    expect(meanwhile.err).toContain("is going already");
  } finally {
    going.kill("SIGKILL");
    await ended;
  }
  const [run] = registerRuns();
  expect(run && runState(run)).toBe("stopped");

  agent();
  expect((await project("go-on", run?.id ?? "")).code).toBe(0);
  expect(registerRuns()).toHaveLength(1);
  expect(listSpacedocks()).toHaveLength(1);
  expect(listSpacedocks()[0]?.status).toBeUndefined();
}, 60_000);

/** A `gh` whose clone makes a small repository with that address. */
function gh(): void {
  const script = join(base, "gh.ts");
  writeFileSync(
    script,
    `import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
const [, , slug, folder] = process.argv.slice(2);
const git = (...a) => spawnSync("git", ["-c", "user.email=t@example.invalid", "-c", "user.name=t", ...a], { cwd: folder });
mkdirSync(folder);
git("init", "-q", "-b", "main");
writeFileSync(folder + "/README.md", "# Cloned\\n");
git("add", "README.md");
git("commit", "-q", "-m", "first");
git("remote", "add", "origin", "https://github.com/" + slug + ".git");
`,
  );
  const windows = process.platform === "win32";
  const file = join(base, windows ? "gh.cmd" : "gh");
  writeFileSync(
    file,
    windows
      ? `@"${process.execPath}" "${script}" %*\r\n`
      : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`,
  );
  chmodSync(file, 0o755);
  process.env.FLEETCTL_GH = file;
}

test("a GitHub address is cloned into the projects folder and then registered", async () => {
  const projects = join(base, "projects");
  mkdirSync(projects);
  expect(runFleetRoot([projects], { out: () => {}, err: () => {} })).toBe(0);
  gh();
  agent();
  const r = await project("register", "https://github.com/example/shop");
  expect(r.err).toBe("");
  expect(r.code).toBe(0);
  expect(steps()[0]?.[0]).toEqual(["clone", "done"]);
  expect(listSpacedocks().map((s) => s.path)).toEqual([join(projects, "shop")]);
});

test("an address with no projects folder to clone into is refused before anything is made", async () => {
  const r = await project("register", "https://github.com/example/shop");
  expect(r.code).toBe(1);
  expect(r.err).toContain("no projects folder");
  expect(listRuns().runs).toEqual([]);
});

test("--machine runs the whole command on that machine and says what it said", async () => {
  const other = join(base, "other.ts");
  writeFileSync(
    other,
    `console.log(process.argv.slice(2).join(" "));\nprocess.exit(3);\n`,
  );
  registerStandIns.self = [process.execPath, other];
  const r = await project(
    "register",
    "/somewhere/shop",
    "--machine",
    "desk",
    "--scan",
    "deep",
  );
  expect(r.code).toBe(3);
  expect(r.out).toContain(
    "--fleet desk project register /somewhere/shop --scan deep",
  );
  expect(listRuns().runs).toEqual([]);
});

test("a wrong use is told, and keep-plan is not built yet", async () => {
  for (const args of [[], ["a", "b"], ["a", "--scan", "slow"]])
    expect((await project("register", ...args)).err).toContain("Usage:");
  const r = await project("register", "x", "--keep-plan");
  expect(r.err).toContain("not built yet");
});
