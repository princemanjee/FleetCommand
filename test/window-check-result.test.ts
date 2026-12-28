// Task P30.SS2.SH1.T5 (ticket G5): the whole-app check's own result. What a run records, which records are none (of
// another commit, cut off, of uncommitted work, written by hand), and what the runs on a commit leave open: pages,
// buttons, and findings the known-faults list on the default branch does not cover.
// The same command on macOS and Windows: bun test test/window-check-result.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commission } from "../src/commission.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import { acceptItem, addItem, moveItem } from "../src/plan-store.ts";
import type { KnownFault } from "../src/window-check.ts";
import { KNOWN_FAULTS_FILE, readRuns } from "../src/window-check-result.ts";
import { windowGate } from "../src/window-proof.ts";
import { checkBranch, checkIn } from "./window-check-run.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-wresult-")));
process.env.FLEET_HOME = join(base, "home");
afterAll(() => rmSync(base, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@x.invalid", ...args],
    { cwd, encoding: "utf8" },
  );
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

function commit(repo: string, files: Record<string, string>): void {
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(join(repo, f, ".."), { recursive: true });
    writeFileSync(join(repo, f), text);
  }
  git(repo, "add", ...Object.keys(files));
  git(repo, "commit", "-q", "-m", "work");
}

let n = 0;
/** T1's branch changes the Bugs page; `known` is main's list; F1 is the open Task of its lines. */
async function setUp(known?: unknown): Promise<string> {
  const repo = join(base, `repo${n++}`);
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  commit(repo, {
    "README.md": "r\n",
    ...(known === undefined
      ? {}
      : { [KNOWN_FAULTS_FILE]: JSON.stringify(known) }),
  });
  commission(repo);
  const quiet = { out: () => {}, err: () => {} };
  await runPlanCommand("plan", ["init", "--root", repo], quiet);
  await addItem(repo, { level: "epic", id: "P1", title: "E" });
  await addItem(repo, { level: "feature", id: "S1", parent: "P1", title: "F" });
  await addItem(repo, { level: "sprint", id: "H1", parent: "S1", title: "S" });
  for (const id of ["T1", "F1", "F2"])
    await addItem(repo, { level: "task", id, parent: "H1", title: id });
  git(repo, "checkout", "-q", "-b", "fleet/cmd/T1");
  commit(repo, { "mods/fleet-view/bugsview.js": "x\n" });
  git(repo, "checkout", "-q", "main");
  return repo;
}

/** What the gate refuses T1 with; "" when it passes. */
function refusal(repo: string): string {
  const g = windowGate(repo, "T1");
  return g.state === "refused" ? g.message : "";
}
const head = (repo: string) => git(repo, "rev-parse", "fleet/cmd/T1");
const BUGS = { pages: ["bugs"] };
const TEXT = "bugs reported: the window says 0, and fleetctl says 2";
const line = (more: Partial<KnownFault> = {}): KnownFault => ({
  page: "bugs",
  part: "view bugs",
  text: TEXT,
  task: "F1",
  ...more,
});
const fault = { part: "view bugs", text: TEXT };

describe("what counts as a result", () => {
  test("a run on the commit, with its pages, buttons, pictures and machine", async () => {
    const repo = await setUp();
    const r = await checkBranch(repo, { ...BUGS, machine: "pc" });
    expect(r.code).toBe(0);
    expect(r.lines[0]).toContain("recorded for landing: commit ");
    expect(refusal(repo)).toBe("");
    const [run] = readRuns(repo, head(repo));
    if (run === undefined || !("result" in run)) throw new Error("no result");
    expect(run.result).toMatchObject({
      state: "finished",
      commit: head(repo),
      machine: "pc",
      asked: ["--page", "bugs"],
    });
    const bugs = run.result.rows.find((x) => x.id === "bugs");
    expect(bugs?.pressed.length).toBe(7);
    expect(bugs?.picture?.file).toEndWith("/bugs-10s.png");
  });

  test("each file of the gate loads as the first one, as the check loads it", () => {
    for (const file of [
      "window-check-result",
      "window-check-fetch",
      "window-proof",
    ]) {
      const at = join(import.meta.dir, "..", "src", `${file}.ts`);
      const r = spawnSync(
        process.execPath,
        ["-e", `await import(${JSON.stringify(at)})`],
        { encoding: "utf8", windowsHide: true },
      );
      expect({ file, err: r.stderr, code: r.status }).toEqual({
        file,
        err: "",
        code: 0,
      });
    }
  });

  test("the check's own exit code is handed on, and its red rows do not stop the record", async () => {
    const repo = await setUp([line()]);
    const r = await checkBranch(repo, {
      ...BUGS,
      findings: { bugs: [fault] },
      code: 1,
    });
    expect(r.code).toBe(1);
    expect(refusal(repo)).toBe("");
  });

  test("not one that was cut off, while it runs or after", async () => {
    const repo = await setUp();
    let during = "";
    const r = await checkBranch(repo, {
      ...BUGS,
      during: () => {
        during = refusal(repo);
      },
    });
    expect(during).toContain("is still running");
    // As a run leaves it whose process is gone.
    const file = r.file as string;
    const text = JSON.parse(readFileSync(file, "utf8"));
    const gone = spawnSync(process.execPath, ["--version"]).pid;
    writeFileSync(
      file,
      JSON.stringify({ ...text, state: "running", pid: gone }),
    );
    expect(refusal(repo)).toContain("was interrupted");
    expect(refusal(repo)).toContain("pages not checked: Bugs");
  });

  test("not one that ended without a report", async () => {
    const repo = await setUp();
    const r = await checkBranch(repo, { ...BUGS, dies: true });
    expect(r.lines[0]).toContain("it ended without a report");
    expect(refusal(repo)).toContain("it ended without a report");
    // A command line the check refuses is no run at all.
    const wrong = await checkBranch(repo, { ...BUGS, dies: true, code: 2 });
    expect(wrong).toEqual({ code: 2, lines: [] });
    expect(readRuns(repo, head(repo)).length).toBe(1);
  });

  test("not one of a checkout with uncommitted work, or whose commit changed under it", async () => {
    const repo = await setUp();
    await checkBranch(repo, {
      ...BUGS,
      during: (tree) =>
        writeFileSync(join(tree, "mods", "fleet-view", "bugsview.js"), "z\n"),
    });
    expect(refusal(repo)).toContain("changes that were not committed");
    await checkBranch(repo, {
      ...BUGS,
      during: (tree) => commit(tree, { "notes.txt": "x\n" }),
    });
    expect(refusal(repo)).toContain("during the run");
  });

  test("not one changed by hand, nor one written by hand", async () => {
    const repo = await setUp();
    const r = await checkBranch(repo, {
      ...BUGS,
      findings: { bugs: [fault] },
    });
    expect(refusal(repo)).toContain(TEXT);
    const file = r.file as string;
    const text = JSON.parse(readFileSync(file, "utf8"));
    for (const row of text.rows) row.findings = [];
    writeFileSync(file, JSON.stringify(text));
    expect(refusal(repo)).toContain("written or changed by hand");
    rmSync(file);
    writeFileSync(file.replace(/[^/\\]+$/, "mine.json"), JSON.stringify(text));
    expect(refusal(repo)).toContain("written or changed by hand");
  });

  test("not one whose pictures are gone", async () => {
    const repo = await setUp();
    const r = await checkBranch(repo, BUGS);
    rmSync((r.file as string).replace(/\.json$/, ""), { recursive: true });
    expect(refusal(repo)).toContain("is gone");
  });

  test("a result that is still on another machine is not looked past: the refusal names that machine", async () => {
    const repo = await setUp();
    const r = await checkBranch(repo, { ...BUGS, machine: "pc" });
    // What is here is the plan, with the record; the landing brings the rest (test/window-check-two-machines.test.ts).
    rmSync(r.file as string);
    expect(refusal(repo)).toContain("has not run on this commit");
    expect(refusal(repo)).toContain(
      "pc has a result of this commit, which is not here yet",
    );
  });

  test("the bad days are another run: nothing is recorded", async () => {
    const repo = await setUp();
    const r = await checkBranch(repo, { ...BUGS, argv: ["--bad-days"] });
    expect(r).toEqual({ code: 0, lines: [] });
    expect(refusal(repo)).toContain("has not run on this commit");
  });

  test("a run in the Task's own checkout names the Task", async () => {
    const repo = await setUp();
    git(repo, "checkout", "-q", "fleet/cmd/T1");
    const r = await checkIn(repo, BUGS);
    expect(JSON.parse(readFileSync(r.file as string, "utf8")).task).toBe("T1");
    expect(refusal(repo)).toBe("");
  });
});

describe("pages and buttons", () => {
  test("a page with no picture, a withheld one and a look left out are named", async () => {
    const repo = await setUp();
    await checkBranch(repo, {
      ...BUGS,
      looks: ["plain"],
      noPicture: ["bugs"],
      withheld: ["bugs@plain"],
    });
    expect(refusal(repo)).toContain(
      "pages not checked: Bugs, Bugs (plain look), Bugs (plain look, dark mode)",
    );
  });

  test("a button not pressed is named by what it is", async () => {
    const repo = await setUp();
    await checkBranch(repo, {
      ...BUGS,
      press: (_p, name) => !/new/.test(name),
    });
    const said = refusal(repo);
    expect(said).toContain("buttons not pressed: Bugs: ");
    expect(said).not.toContain("pages not checked");
  });

  test("runs of one commit add up", async () => {
    const repo = await setUp();
    git(repo, "checkout", "-q", "fleet/cmd/T1");
    commit(repo, { "mods/fleet-view/clipboard.js": "x\n" });
    git(repo, "checkout", "-q", "main");
    await checkBranch(repo, BUGS);
    expect(refusal(repo)).toContain("pages not checked: Clipboard");
    expect(refusal(repo)).not.toContain("not checked: Bugs");
    await checkBranch(repo, { pages: ["clipboard"] });
    expect(refusal(repo)).toBe("");
  });

  test("a smaller run made later hides no fault; one that looks as far takes its place", async () => {
    const repo = await setUp();
    await checkBranch(repo, {
      findings: {
        bugs: [fault],
        frame: [{ part: "status", text: "a dash for CPU" }],
      },
    });
    expect(refusal(repo)).toContain("a dash for CPU");
    // It presses nothing on the Bugs page, and has fewer pages open.
    await checkBranch(repo, { ...BUGS, press: () => false });
    expect(refusal(repo)).toContain(TEXT);
    // It looks at the Bugs page as far as the first run did, and still at fewer pages.
    await checkBranch(repo, BUGS);
    expect(refusal(repo)).not.toContain(TEXT);
    expect(refusal(repo)).toContain("a dash for CPU");
    await checkBranch(repo);
    expect(refusal(repo)).toBe("");
  });
});

describe("the known faults", () => {
  const made = { ...BUGS, findings: { bugs: [fault] } };

  test("a fault nobody listed is refused, on a page the change does not touch too", async () => {
    const repo = await setUp([]);
    await checkBranch(repo, {
      findings: { spend: [{ part: "view", text: "no rows" }] },
    });
    expect(refusal(repo)).toContain(
      "1 finding the known-faults list on the default branch does not cover: Spend, view: no rows",
    );
  });

  test("a fault of the banner or the status bar is refused whatever page was checked", async () => {
    const repo = await setUp([]);
    await checkBranch(repo, {
      ...BUGS,
      findings: { frame: [{ part: "status", text: "the live store is away" }] },
    });
    expect(refusal(repo)).toContain("status: the live store is away");
  });

  test("a listed one passes while its Task is open, and so does a listed row that is not proven", async () => {
    const open = { part: "view bugs", text: "3 numbers with no true value" };
    const repo = await setUp([line(), line({ ...open, task: "F2" })]);
    await checkBranch(repo, {
      ...BUGS,
      findings: { bugs: [fault, { ...open, level: "unproven" }] },
    });
    expect(refusal(repo)).toBe("");
    // F2 is done: its line excuses nothing any more, and it is named.
    await acceptItem(repo, "F2", "ok");
    await moveItem(repo, "F2", "done");
    const said = refusal(repo);
    expect(said).toContain("not proven: 3 numbers with no true value");
    expect(said).not.toContain(TEXT);
    expect(said).toContain("excuses nothing any more: F2 (done) for bugs");
  });

  test("a line with a Task the plan does not have excuses nothing", async () => {
    const repo = await setUp([line({ task: "T99" })]);
    await checkBranch(repo, made);
    expect(refusal(repo)).toContain("T99 (not in the plan) for bugs");
  });

  test("a line is of one page in one look, one place and one text", async () => {
    for (const l of [
      line({ page: "bugs@dark" }),
      line({ part: "header" }),
      line({ text: "bugs reported" }),
      line({ text: "*" }),
      { page: "bugs", task: "F1" },
    ]) {
      const repo = await setUp([l]);
      await checkBranch(repo, made);
      expect(refusal(repo)).toContain(TEXT);
    }
  });

  test("a time, an age and a load of the computer may differ from the line; a count may not", async () => {
    const said = (a: string, b: string, c: string, d: string) =>
      `as of ${a}, ${b} ago, CPU ${c}, ${d} agents`;
    const repo = await setUp([
      line({ text: said("9:41", "3 min", "12%", "4") }),
    ]);
    const run = (text: string) =>
      checkBranch(repo, {
        ...BUGS,
        findings: { bugs: [{ part: "view bugs", text }] },
      });
    await run(said("23:05:10", "40 s", "7.5%", "4"));
    expect(refusal(repo)).toBe("");
    await run(said("9:41", "3 min", "12%", "5"));
    expect(refusal(repo)).toContain("5 agents");
  });

  test("a line the branch adds itself excuses nothing", async () => {
    const repo = await setUp([]);
    git(repo, "checkout", "-q", "fleet/cmd/T1");
    commit(repo, { [KNOWN_FAULTS_FILE]: JSON.stringify([line()]) });
    git(repo, "checkout", "-q", "main");
    await checkBranch(repo, made);
    expect(refusal(repo)).toContain(TEXT);
    // The same line on main does.
    commit(repo, { [KNOWN_FAULTS_FILE]: JSON.stringify([line()]) });
    expect(refusal(repo)).toBe("");
  });

  test("a fault of the run itself is never excused", async () => {
    const run = { part: "run", text: "the pictures could not be read" };
    const repo = await setUp([line({ page: "frame", ...run })]);
    await checkBranch(repo, { ...BUGS, findings: { frame: [run] } });
    expect(refusal(repo)).toContain("the pictures could not be read");
  });

  test("a line whose fault was not seen is named, and holds nothing up", async () => {
    const repo = await setUp([line(), line({ page: "spend" })]);
    await checkBranch(repo, BUGS);
    const g = windowGate(repo, "T1");
    if (g.state !== "passed") throw new Error(g.state);
    expect(g.gone).toContain("bugs, view bugs (F1)");
    // Spend was not looked at, so nothing is said of its line.
    expect(g.gone).not.toContain("spend");
  });

  test("a list that cannot be read excuses nothing, and that is said", async () => {
    const repo = await setUp({ not: "a list" });
    await checkBranch(repo, made);
    expect(refusal(repo)).toContain("cannot be read (it is not a list)");
    // Nor does it pass a run that has no finding.
    await checkBranch(repo, BUGS);
    expect(refusal(repo)).toBe("");
  });
});
