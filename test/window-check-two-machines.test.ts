// Task P30.SS2.SH1.T5, decision D1: a whole-app check made on one machine counts where the work lands. Two made-up homes
// on this computer, B where the check ran and A where the Task is accepted, with one origin and one plan carried
// between them; no ledger travels. A reaches B through a stand-in fleet that runs the real `fleetctl` with B's home.
// The same command on macOS and Windows: bun test test/window-check-two-machines.test.ts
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
import { commission } from "../src/commission.ts";
import { thisSector } from "../src/fleet-home.ts";
import { enqueueLanding } from "../src/land.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import { mergePlans } from "../src/plan-merge.ts";
import {
  addItem,
  findItem,
  type PlanItem,
  planPath,
  requirePlan,
  updatePlan,
} from "../src/plan-store.ts";
import type { Ran, ServicesFleet } from "../src/services-fleet.ts";
import { otherMachines, recordCheck } from "../src/window-check-fetch.ts";
import {
  CHECK_KEY,
  type CheckRecord,
  checkRecordOf,
  KNOWN_FAULTS_FILE,
  resultsDir,
  WINDOW_CHECK_EVENT,
} from "../src/window-check-result.ts";
import { windowGate } from "../src/window-proof.ts";
import { runTaskAccept } from "../src/window-proof-cli.ts";
import { checkBranch, type MadeRun, writeReport } from "./window-check-run.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-wtwo-")));
const homeB = join(base, "home-b");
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
/** What A asked B to run. */
let asked: string[][] = [];
/** The real fleetctl, as B: its fleet home and nothing of A's. */
const onB = (args: string[]): Promise<Ran> =>
  new Promise((done) => {
    asked.push(args);
    const kid = spawn(process.execPath, [CLI, ...args], {
      env: { ...process.env, FLEET_HOME: homeB },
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

/** The fleet as A sees it. */
function reach(
  answer: (args: string[]) => Promise<Ran> = onB,
  pc: { away?: string } | null = {},
): void {
  asked = [];
  otherMachines.open = async (): Promise<ServicesFleet> => ({
    here: "mac",
    machines: [
      { name: "mac", here: true },
      { name: "laptop", here: false },
      ...(pc === null ? [] : [{ name: "pc", here: false, ...pc }]),
    ],
    run: async () => ({ code: 1, out: "", err: "not used" }),
    fleetctl: (_machine, args) => answer(args),
    close: () => {},
  });
}

let n = 0;
/** The Bugs page is changed on B and checked there; the branch is on origin, and A has the plan. */
async function checkedOnB(m: MadeRun = {}) {
  process.env.FLEET_HOME = homeB;
  const b = join(base, `b${n}`);
  const origin = join(base, `origin${n}.git`);
  git(base, "init", "-q", "--bare", "-b", "main", origin);
  mkdirSync(b);
  git(b, "init", "-q", "-b", "main");
  git(b, "remote", "add", "origin", origin);
  commit(b, "README.md", "r\n");
  git(b, "push", "-q", "origin", "main");
  commission(b);
  const quiet = { out: () => {}, err: () => {} };
  await runPlanCommand("plan", ["init", "--root", b], quiet);
  await addItem(b, { level: "epic", id: "P1", title: "E" });
  await addItem(b, { level: "feature", id: "F1", parent: "P1", title: "F" });
  await addItem(b, { level: "sprint", id: "S1", parent: "F1", title: "S" });
  await addItem(b, { level: "task", id: "T1", parent: "S1", title: "T" });
  git(b, "checkout", "-q", "-b", "fleet/cmd/T1");
  commit(b, "mods/fleet-view/bugsview.js", "x\n");
  git(b, "push", "-q", "origin", "fleet/cmd/T1");
  git(b, "checkout", "-q", "main");
  const a = join(base, `a${n}`);
  const homeA = join(base, `home-a${n++}`);
  git(base, "clone", "-q", origin, a);
  process.env.FLEET_HOME = homeA;
  commission(a);
  process.env.FLEET_HOME = homeB;
  const run = await checkBranch(b, { pages: ["bugs"], machine: "pc", ...m });
  /** B's plan reaches A, and the next command runs on A. */
  const toA = () => {
    copyFileSync(planPath(b), planPath(a));
    process.env.FLEET_HOME = homeA;
  };
  toA();
  return { a, b, run, toA, head: git(b, "rev-parse", "fleet/cmd/T1") };
}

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
const accepted = (repo: string) =>
  findItem(requirePlan(repo), "T1").accepted !== undefined;
/** The record on A's plan, changed as another machine could have written it. */
const rewrite = (repo: string, change: Partial<CheckRecord>) =>
  updatePlan(repo, {}, (p) => {
    if (p === undefined) throw new Error("no plan");
    const items = p.items.map((i) =>
      i.id === "T1"
        ? {
            ...i,
            detail: {
              ...i.detail,
              [CHECK_KEY]: JSON.stringify({ ...checkRecordOf(i), ...change }),
            },
          }
        : i,
    );
    return { plan: { ...p, items }, result: null };
  });
/** A refusal that names the PC and says what to do, with nothing accepted and nothing kept. */
async function refused(t: { a: string; head: string }, why: string) {
  const r = await accept(t.a);
  expect(r.err).toContain(`The result on pc could not be brought here: ${why}`);
  expect(r.err).toContain("Start pc and try again, or run the check here");
  expect(r.code).toBe(1);
  expect(accepted(t.a)).toBe(false);
  const dir = resultsDir(t.a, t.head);
  const kept = existsSync(dir) ? readdirSync(dir) : [];
  expect(kept.filter((f) => f.endsWith(".json"))).toEqual([]);
}

describe("a check made on B, an accept on A", () => {
  test("A brings the result with its pictures, compares them and accepts; the Task names both machines", async () => {
    const t = await checkedOnB();
    reach();
    expect(windowGate(t.a, "T1").state).toBe("refused");
    const r = await accept(t.a);
    expect(r.out).toContain("window check: commit ");
    expect(r.out).toContain(" on pc: ");
    expect(r.code).toBe(0);
    const name = (t.run.file as string).split(/[/\\]/).at(-1) as string;
    const dir = resultsDir(t.a, t.head);
    expect(readFileSync(join(dir, name), "utf8")).toBe(
      readFileSync(t.run.file as string, "utf8"),
    );
    expect(readdirSync(join(dir, name.replace(".json", ""))).sort()).toEqual([
      "bugs-10s.png",
      "bugs@dark-10s.png",
      "bugs@plain-10s.png",
    ]);
    const notes = findItem(requirePlan(t.a), "T1").notes ?? [];
    expect(notes.at(-1)?.text).toContain(
      "Whole-app check made on pc, brought to mac and compared: commit ",
    );
    const seal = readLedger(ledgerPath(t.a)).records.find(
      (x) => x.kind === WINDOW_CHECK_EVENT,
    );
    expect(seal?.data).toMatchObject({ from: "pc", commit: t.head });
    // B was only read, and is not asked again.
    expect(
      asked.filter(
        (x) => !/^(window result|sector send piece) /.test(x.join(" ")),
      ),
    ).toEqual([]);
    const calls = asked.length;
    expect((await accept(t.a)).code).toBe(0);
    expect(asked.length).toBe(calls);
  });

  test("the check records the fleet's name of its machine, not the one in its settings", async () => {
    reach();
    const t = await checkedOnB();
    process.env.FLEET_HOME = homeB;
    git(t.b, "checkout", "-q", "fleet/cmd/T1");
    const out = join(t.b, ".fleet", "check-out");
    mkdirSync(out, { recursive: true });
    await recordCheck({ checkout: t.b, argv: [], out }, async () => {
      writeReport(out, { pages: ["bugs"] });
      return 0;
    });
    const record = () => checkRecordOf(findItem(requirePlan(t.b), "T1"));
    expect(record()?.machine).toBe("mac");
    // With no fleet that answers, its own name for itself.
    otherMachines.open = async () => {
      throw new Error("no core");
    };
    await recordCheck({ checkout: t.b, argv: [], out }, async () => {
      writeReport(out, { pages: ["bugs"] });
      return 0;
    });
    expect(record()?.machine).toBe(thisSector());
  });

  test("a machine that made the result itself asks nobody", async () => {
    const t = await checkedOnB({ machine: "mac" });
    reach();
    const r = await accept(t.a);
    expect(r.code).toBe(1);
    expect(r.err).not.toContain("could not be brought here");
    expect(asked).toEqual([]);
  });

  test("the landing queue brings it too", async () => {
    const t = await checkedOnB();
    reach();
    git(t.a, "branch", "-q", "fleet/cmd/T1", "origin/fleet/cmd/T1");
    const e = await enqueueLanding(t.a, "T1");
    expect(e.state).toBe("queued");
  });

  test("the known faults are A's reading of origin's main, whatever B had", async () => {
    const fault = { part: "view bugs", text: "no rows" };
    const t = await checkedOnB({ findings: { bugs: [fault] } });
    reach();
    expect((await accept(t.a)).err).toContain("view bugs: no rows");
    process.env.FLEET_HOME = homeB;
    await addItem(t.b, { level: "task", id: "F9", parent: "S1", title: "F" });
    const line = [{ page: "bugs", ...fault, task: "F9" }];
    // On B's own main only: A does not see it.
    commit(t.b, KNOWN_FAULTS_FILE, JSON.stringify(line));
    t.toA();
    expect((await accept(t.a)).err).toContain("view bugs: no rows");
    git(t.b, "push", "-q", "origin", "main");
    git(t.a, "fetch", "-q", "origin");
    expect((await accept(t.a)).code).toBe(0);
  });
});

describe("what does not pass", () => {
  test("a machine that is off, and one the fleet does not know", async () => {
    const t = await checkedOnB();
    reach(onB, {
      away: "it is away (disconnected); turn it on and connect it",
    });
    await refused(t, "it is away (disconnected)");
    reach(onB, null);
    await refused(t, "it is not a machine this one knows in the fleet");
    expect(asked).toEqual([]);
  });

  test("a machine that never answers is given up", async () => {
    const t = await checkedOnB();
    reach(() => new Promise(() => {}));
    otherMachines.limitMs = 300;
    await refused(t, "it did not answer in time");
    // Nor one whose connection never opens.
    otherMachines.open = () => new Promise(() => {});
    await refused(t, "it did not answer in time");
  });

  test("a fleetctl there that does not know the command, or says something else", async () => {
    const t = await checkedOnB();
    reach(async () => ({ code: 1, out: "", err: "unknown command: window" }));
    await refused(t, "its fleetctl did not give it (unknown command: window)");
    reach(async () => ({ code: 0, out: "hello", err: "" }));
    await refused(t, "its answer could not be read");
  });

  test("a record changed on B after the run: B's own ledger does not vouch for it", async () => {
    const t = await checkedOnB({
      findings: { bugs: [{ part: "view", text: "no rows" }] },
    });
    const file = t.run.file as string;
    writeFileSync(file, readFileSync(file, "utf8").replace("no rows", "fine"));
    reach();
    await refused(t, "it has no such result that it recorded itself");
  });

  test("a record typed onto the plan, for a run B never made", async () => {
    const t = await checkedOnB();
    await rewrite(t.a, { sha256: "0".repeat(64) });
    reach();
    await refused(t, "it has no such result that it recorded itself");
  });

  test("a text that is not what its hash is of, or is of another commit", async () => {
    const t = await checkedOnB();
    const change = (from: string, to: string, again: boolean) =>
      reach(async (args) => {
        const r = await onB(args);
        if (args[0] !== "window") return r;
        const given = JSON.parse(r.out);
        const run = given.runs[0];
        run.text = run.text.replaceAll(from, to);
        // As a machine would that makes up the hash to go with it.
        if (again) {
          const { createHash } = await import("node:crypto");
          run.sha256 = createHash("sha256").update(run.text).digest("hex");
          await rewrite(t.a, { sha256: run.sha256 });
        }
        return { ...r, out: JSON.stringify(given) };
      });
    change('"pressed"', '"pressed" ', false);
    await refused(t, "what it gave is not the result its own hash is of");
    // Only the first seven characters are the same.
    change(t.head, `${t.head.slice(0, 7)}${"0".repeat(33)}`, true);
    const r = await accept(t.a);
    expect(r.code).toBe(1);
    expect(r.err).toContain("could not be brought here: ");
    expect(accepted(t.a)).toBe(false);
  });

  test("a picture that arrives changed", async () => {
    const t = await checkedOnB();
    reach(async (args) => {
      const r = await onB(args);
      return args[0] === "sector"
        ? { ...r, out: Buffer.from("picture of BUGS").toString("base64") }
        : r;
    });
    await refused(t, "checksum mismatch");
  });

  test("a picture named outside its own folder writes nothing", async () => {
    const t = await checkedOnB();
    const { createHash } = await import("node:crypto");
    const file = t.run.file as string;
    const text = readFileSync(file, "utf8").replace(
      /"file": "[^"]+"/,
      '"file": "../../../../out.png"',
    );
    const sha256 = createHash("sha256").update(text).digest("hex");
    await rewrite(t.a, { sha256 });
    reach(async () => ({
      code: 0,
      err: "",
      out: JSON.stringify({
        commit: t.head,
        dir: "/x",
        runs: [{ name: "a.json", sha256, text }],
        no: [],
      }),
    }));
    await refused(t, "what it gave names a picture outside its own folder");
    expect(asked).toEqual([]);
  });

  test("a result of an older commit is not taken: only the head is asked for", async () => {
    const t = await checkedOnB();
    git(t.b, "checkout", "-q", "fleet/cmd/T1");
    commit(t.b, "notes.txt", "x\n");
    git(t.b, "push", "-q", "origin", "fleet/cmd/T1");
    git(t.a, "fetch", "-q", "origin");
    reach();
    const r = await accept(t.a);
    expect(r.code).toBe(1);
    expect(r.err).toContain("the check has not run on this commit");
    expect(r.err).toContain("pc: it has none");
    const head = git(t.b, "rev-parse", "fleet/cmd/T1");
    // An earlier test's copy of the pictures can still be asking for pieces.
    const results = asked.filter((x) => x[0] === "window");
    expect(results.length).toBeGreaterThan(0);
    expect(results.every((x) => x[1] === "result" && x[2] === head)).toBe(true);
    expect(accepted(t.a)).toBe(false);
  });
});

test("of two copies of one plan the later record stands, beside the other keys", async () => {
  const t = await checkedOnB();
  const plan = requirePlan(t.a);
  const copy = (at: string, more: Record<string, string>) => ({
    ...plan,
    items: plan.items.map((i: PlanItem) =>
      i.id === "T1"
        ? {
            ...i,
            detail: {
              ...more,
              [CHECK_KEY]: JSON.stringify({ ...checkRecordOf(i), at }),
            },
          }
        : i,
    ),
  });
  const early = copy("2027-01-01T01:00:00.000Z", { machine: "a" });
  const late = copy("2027-01-01T02:00:00.000Z", { branch: "b" });
  for (const [ours, theirs] of [
    [early, late],
    [late, early],
  ] as const) {
    const got = findItem(
      mergePlans(plan, ours, theirs, { machine: "a" }).plan,
      "T1",
    );
    expect(checkRecordOf(got)?.at).toBe("2027-01-01T02:00:00.000Z");
    expect(got.detail).toMatchObject({ machine: "a", branch: "b" });
  }
});
