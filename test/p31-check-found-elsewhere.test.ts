// Task P31.SS1.SH1.T39: a clean check made on one machine is found by the accept on another. Two made-up homes on this
// computer, `pc` where the branch is built and accepted and `mac` where it is checked and known only as origin's branch.
// The PC's plan never gets the Mac's record, as when the accept comes before the plan home has it. The PC reaches the
// Mac through a stand-in fleet that runs the real `fleetctl` with the Mac's home.
// The same command on macOS and Windows: bun test test/p31-check-found-elsewhere.test.ts
import {
  afterAll,
  afterEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commission } from "../src/commission.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import { addItem, findItem, planPath, requirePlan } from "../src/plan-store.ts";
import type { Ran, ServicesFleet } from "../src/services-fleet.ts";
import { startWholeRun, WHOLE_TEST_KEY } from "../src/whole-test-result.ts";
import { otherMachines } from "../src/window-check-fetch.ts";
import { CHECK_KEY, checkRecordOf } from "../src/window-check-result.ts";
import { runTaskAccept } from "../src/window-proof-cli.ts";
import { checkBranch, type MadeRun } from "./window-check-run.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-found-")));
const wasHome = process.env.FLEET_HOME;
const real = { ...otherMachines };
afterEach(() => {
  Object.assign(otherMachines, real);
});
afterAll(() => {
  if (wasHome === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = wasHome;
  rmSync(base, { recursive: true, force: true, maxRetries: 5 });
});

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@x.invalid", ...args],
    { cwd, encoding: "utf8" },
  );
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}
function commit(cwd: string, file: string, text: string): void {
  mkdirSync(join(cwd, file, ".."), { recursive: true });
  writeFileSync(join(cwd, file), text);
  git(cwd, "add", file);
  git(cwd, "commit", "-q", "-m", file);
}

const CLI = join(import.meta.dir, "..", "src", "cli.ts");
const onMac =
  (home: string) =>
  (args: string[]): Promise<Ran> =>
    new Promise((done) => {
      const kid = spawn(process.execPath, [CLI, ...args], {
        env: { ...process.env, FLEET_HOME: home },
        windowsHide: true,
      });
      let out = "";
      let err = "";
      kid.stdout.on("data", (c) => {
        out += c;
      });
      kid.stderr.on("data", (c) => {
        err += c;
      });
      kid.on("close", (code) => done({ code: code ?? 1, out, err }));
    });

/** The fleet as the PC sees it: the Mac, and a laptop that is off. */
function reach(macHome: string): void {
  otherMachines.open = async (): Promise<ServicesFleet> => ({
    here: "pc",
    machines: [
      { name: "pc", here: true },
      { name: "mac", here: false },
      { name: "laptop", here: false, away: "it is away (disconnected)" },
    ],
    run: async () => ({ code: 1, out: "", err: "not used" }),
    fleetctl: (machine, args) =>
      machine === "mac"
        ? onMac(macHome)(args)
        : Promise.resolve({ code: 1, out: "", err: "not used" }),
    close: () => {},
  });
}

let n = 0;
/** The PC builds T1's branch and pushes it; the Mac has it only as origin's, with the plan as it was then. */
async function twoMachines(file: string, main: Record<string, string> = {}) {
  const at = join(base, `w${n++}`);
  const pcHome = join(at, "home-pc");
  const macHome = join(at, "home-mac");
  const origin = join(at, "origin.git");
  const pc = join(at, "pc", "app");
  const mac = join(at, "mac", "app");
  mkdirSync(pc, { recursive: true });
  mkdirSync(join(at, "mac"));
  process.env.FLEET_HOME = pcHome;
  git(at, "init", "-q", "--bare", "-b", "main", origin);
  git(pc, "init", "-q", "-b", "main");
  git(pc, "remote", "add", "origin", origin);
  commit(pc, "README.md", "r\n");
  commit(pc, ".gitignore", ".fleet/\n.silo/\n");
  for (const [name, text] of Object.entries(main)) commit(pc, name, text);
  git(pc, "push", "-q", "origin", "main");
  commission(pc);
  const quiet = { out: () => {}, err: () => {} };
  await runPlanCommand("plan", ["init", "--root", pc], quiet);
  await addItem(pc, { level: "epic", id: "P1", title: "E" });
  await addItem(pc, { level: "feature", id: "F1", parent: "P1", title: "F" });
  await addItem(pc, { level: "sprint", id: "S1", parent: "F1", title: "S" });
  await addItem(pc, { level: "task", id: "T1", parent: "S1", title: "T" });
  git(pc, "checkout", "-q", "-b", "fleet/cmd/T1");
  commit(pc, file, "x\n");
  git(pc, "push", "-q", "origin", "fleet/cmd/T1");
  git(pc, "checkout", "-q", "main");
  git(at, "clone", "-q", origin, mac);
  process.env.FLEET_HOME = macHome;
  commission(mac);
  mkdirSync(join(planPath(mac), ".."), { recursive: true });
  copyFileSync(planPath(pc), planPath(mac));
  process.env.FLEET_HOME = pcHome;
  const head = git(pc, "rev-parse", "fleet/cmd/T1");

  /** Run `f` as the Mac. */
  const asMac = async <T>(f: () => Promise<T>): Promise<T> => {
    process.env.FLEET_HOME = macHome;
    try {
      return await f();
    } finally {
      process.env.FLEET_HOME = pcHome;
    }
  };
  reach(macHome);
  return { pc, mac, head, asMac };
}

const PAGE = "mods/fleet-view/bugsview.js";
const checkOnMac = (
  t: { mac: string; asMac: <T>(f: () => Promise<T>) => Promise<T> },
  m: MadeRun = {},
) =>
  t.asMac(() =>
    checkBranch(
      t.mac,
      { pages: ["bugs"], machine: "mac", ...m },
      "origin/fleet/cmd/T1",
    ),
  );

async function accept(cwd: string) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runTaskAccept(["T1", "seen"], {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    cwd,
    env: {},
    land: false,
    callerRole: async () => undefined,
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

describe("the whole-app check", () => {
  test("a commit that is only on origin's branch of a Task is noted on the Task", async () => {
    const t = await twoMachines(PAGE);
    await checkOnMac(t);
    const item = await t.asMac(async () => findItem(requirePlan(t.mac), "T1"));
    expect(checkRecordOf(item)).toMatchObject({
      commit: t.head,
      machine: "mac",
    });
  });

  test("an accept whose plan has no record yet finds it on the machine that is on", async () => {
    const t = await twoMachines(PAGE);
    await checkOnMac(t);
    expect(
      findItem(requirePlan(t.pc), "T1").detail?.[CHECK_KEY],
    ).toBeUndefined();
    const r = await accept(t.pc);
    expect(r.err).not.toContain("not accepted");
    expect(r.code).toBe(0);
    expect(r.out).toContain(" on mac: ");
  });

  test("with no result there, the refusal names each machine and what it answered", async () => {
    const t = await twoMachines(PAGE);
    const r = await accept(t.pc);
    expect(r.code).toBe(1);
    expect(r.err).toContain("mac: it has none");
    expect(r.err).toContain("laptop: it is away (disconnected)");
  });

  test("a run there that does not count is said, with why", async () => {
    const t = await twoMachines(PAGE);
    await checkOnMac(t, { dies: true });
    const r = await accept(t.pc);
    expect(r.code).toBe(1);
    expect(r.err).toContain("mac: it has none (the check of ");
    expect(r.err).toContain("ended without a report");
  });
});

describe("the whole test", () => {
  const MAIN = {
    "package.json": JSON.stringify({
      scripts: { test: "bun scripts/test-all.ts" },
    }),
  };
  const wholeOnMac = (
    t: Awaited<ReturnType<typeof twoMachines>>,
    failures: string[] = [],
  ) =>
    t.asMac(async () => {
      git(t.mac, "checkout", "-q", "--detach", "origin/fleet/cmd/T1");
      const end = startWholeRun(t.mac);
      if (end === undefined) throw new Error("not recorded");
      return end({ failures, unnamed: [] });
    });

  test("a result of a commit only on origin's branch goes onto the Task", async () => {
    const t = await twoMachines("work.ts", MAIN);
    expect(await wholeOnMac(t)).toContain("recorded for landing");
    const item = await t.asMac(async () => findItem(requirePlan(t.mac), "T1"));
    expect(item.detail?.[WHOLE_TEST_KEY]).toContain(t.head);
  });

  test("an accept whose plan has none yet finds it on the other machine", async () => {
    const t = await twoMachines("work.ts", MAIN);
    await wholeOnMac(t);
    const r = await accept(t.pc);
    expect(r.err).not.toContain("not accepted");
    expect(r.out).toContain("whole test: ");
    expect(r.code).toBe(0);
  });

  test("a red one there is brought and refuses; with none, each machine is named", async () => {
    const none = await twoMachines("work.ts", MAIN);
    const r = await accept(none.pc);
    expect(r.code).toBe(1);
    expect(r.err).toContain("mac: it has none");
    expect(r.err).toContain("laptop: it is away");
    const red = await twoMachines("work.ts", MAIN);
    await wholeOnMac(red, ["a.test.ts > breaks"]);
    const s = await accept(red.pc);
    expect(s.code).toBe(1);
    expect(s.err).toContain("a.test.ts > breaks");
  });
});
