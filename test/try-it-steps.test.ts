// Task P32.SS1.SH2.T2: at `task add` each try-it step names a command the proof can run, or is marked
// "by eye in the window" and then needs a picture of that step on the final commit.
// The same command on macOS and Windows: bun test test/try-it-steps.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseTickets, withIntake, withTickets } from "../src/ask.ts";
import { getBerth } from "../src/berth.ts";
import { commission } from "../src/commission.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import { addItem, findItem, requirePlan, setItem } from "../src/plan-store.ts";
import { runProofCommand } from "../src/proof-cli.ts";
import { tryItCommands } from "../src/proof.ts";
import { ReportError, report } from "../src/report.ts";
import { unprovableSteps } from "../src/try-it-steps.ts";
import { commitBerthWork } from "./berth-work.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-tryit-")));
process.env.FLEET_HOME = join(base, "home");
afterAll(() => rmSync(base, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@x.invalid", ...args],
    { cwd, encoding: "utf8" },
  );
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

const quiet = { out: () => {}, err: () => {} };
const CHECK = "cat check.txt && grep -qw ok check.txt";
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");

let n = 0;
async function project() {
  const repo = join(base, `repo${n++}`);
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "README.md"), "r\n");
  git(repo, "add", "README.md");
  git(repo, "commit", "-q", "-m", "init");
  commission(repo);
  await runPlanCommand("plan", ["init", "--root", repo], quiet);
  return repo;
}

async function add(repo: string, desc: string, ...more: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runPlanCommand(
    "task",
    ["add", "--root", repo, "--title", "T", "--desc", desc, ...more],
    { out: (l) => out.push(l), err: (l) => err.push(l) },
  );
  const id = /^added (\S+)/m.exec(out.join("\n"))?.[1] ?? "";
  return { code, id, err: err.join("\n") };
}

/** A build Task with `desc` and its isolated copy holding committed work. */
function workOn(repo: string, id: string) {
  const berth = getBerth(repo, id).berth.path;
  writeFileSync(join(berth, "check.txt"), "all ok\n");
  git(berth, "add", "check.txt");
  commitBerthWork(berth);
  return berth;
}

async function proofRun(cwd: string, ...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runProofCommand(["run", ...args], {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    cwd,
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const done = (cwd: string, id: string) =>
  report(
    { state: "done", line: "finished", proof: `.fleet/proof/${id}.json` },
    {
      cwd,
      mirrorDir: null,
      push: false,
      transcripts: null,
      heredocScan: null,
      pane: null,
      fleetHome: join(base, "home"),
    },
  );
async function refusal(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof ReportError) return e.message;
    throw e;
  }
  throw new Error("not refused");
}

function picture(name = "shot.png", bytes: Buffer = PNG): string {
  const file = join(base, `${n++}-${name}`);
  writeFileSync(file, bytes);
  return file;
}

describe("task add", () => {
  test("a step that names no command is refused and says what to write", async () => {
    const repo = await project();
    const r = await add(
      repo,
      `Build it. Try it: 1. \`${CHECK}\` 2. Open the page and look.`,
    );
    expect(r.code).not.toBe(0);
    expect(r.err).toContain("step 2");
    expect(r.err).not.toContain("step 1");
    expect(r.err).toContain("backticks");
    expect(r.err).toContain("by eye in the window");
    expect(requirePlan(repo).items.filter((i) => i.level === "task")).toEqual(
      [],
    );
  });

  test("a command the proof does not run is no command", async () => {
    const repo = await project();
    const r = await add(repo, "Try it: 1. Run `fleetctl task add x`.");
    expect(r.code).not.toBe(0);
    expect(r.err).toContain("only commands that read or test are run");
  });

  test("the same step marked by eye is taken, as is a command", async () => {
    const repo = await project();
    const r = await add(
      repo,
      `Try it: 1. \`${CHECK}\` 2. By eye in the window: open the page and look.`,
    );
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(findItem(requirePlan(repo), r.id).detail?.try_steps).toBe("checked");
  });

  test("a Task with no try-it steps is taken as before", async () => {
    const repo = await project();
    expect((await add(repo, "Just build it.")).code).toBe(0);
    expect((await add(repo, "")).code).toBe(0);
  });
});

const BY_EYE = `Try it: 1. \`${CHECK}\` 2. By eye in the window: look at the page.`;

describe("done report", () => {
  test("by eye with no picture is refused; with a picture of this commit it is taken", async () => {
    const repo = await project();
    const { id } = await add(repo, BY_EYE);
    const berth = workOn(repo, id);

    const first = await proofRun(berth);
    expect(first.code).toBe(0);
    expect(first.out).toContain("--picture 2=");
    const why = await refusal(done(berth, id));
    expect(why).toContain("step 2");
    expect(why).toContain("--picture 2=<file>");

    const second = await proofRun(berth, "--picture", `2=${picture()}`);
    expect(second.err).toBe("");
    expect(second.code).toBe(0);
    expect(existsSync(join(berth, `.fleet/proof/${id}/step-2.png`))).toBe(true);
    expect(existsSync(join(repo, `.fleet/proof/${id}/step-2.png`))).toBe(true);
    expect((await done(berth, id)).tryItWarnings).toBeUndefined();
  });

  test("a picture taken before the commit, or no picture at all, is not kept", async () => {
    const repo = await project();
    const { id } = await add(repo, BY_EYE);
    const berth = workOn(repo, id);

    const old = picture();
    utimesSync(old, new Date("2020-01-01"), new Date("2020-01-01"));
    const stale = await proofRun(berth, "--picture", `2=${old}`);
    expect(stale.code).toBe(1);
    expect(stale.err).toContain("older than the commit");

    const text = await proofRun(
      berth,
      "--picture",
      `2=${picture("a.png", Buffer.from("not a picture"))}`,
    );
    expect(text.code).toBe(1);
    expect(text.err).toContain("not a PNG");

    const other = await proofRun(berth, "--picture", `1=${picture()}`);
    expect(other.code).toBe(1);
    expect(other.err).toContain("step 1 is not marked by eye");
  });

  test("a later commit needs the picture again", async () => {
    const repo = await project();
    const { id } = await add(repo, BY_EYE);
    const berth = workOn(repo, id);
    expect((await proofRun(berth, "--picture", `2=${picture()}`)).code).toBe(0);
    writeFileSync(join(berth, "more.txt"), "more\n");
    git(berth, "add", "more.txt");
    commitBerthWork(berth);
    expect((await proofRun(berth)).code).toBe(0);
    expect(await refusal(done(berth, id))).toContain("--picture 2=<file>");
  });

  test("steps changed to name neither after the add are refused", async () => {
    const repo = await project();
    const { id } = await add(repo, `Try it: 1. \`${CHECK}\``);
    await setItem(repo, id, {
      desc: `Try it: 1. \`${CHECK}\` 2. Look at it.`,
    });
    const berth = workOn(repo, id);
    expect((await proofRun(berth)).code).toBe(0);
    const why = await refusal(done(berth, id));
    expect(why).toContain("step 2");
    expect(why).toContain("by eye in the window");
  });

  test("a Task from before goes through with a warning", async () => {
    const repo = await project();
    const item = await addItem(
      repo,
      {
        level: "task",
        title: "old",
        desc: `Try it: 1. \`${CHECK}\` 2. Look at it.`,
      },
      { defaultSprint: true },
    );
    const berth = workOn(repo, item.id);
    expect((await proofRun(berth)).code).toBe(0);
    const r = await done(berth, item.id);
    expect(r.tryItWarnings?.join("\n")).toContain("step 2");
  });
});

describe("steps written on one line", () => {
  test("a bare command is run; prose that starts like one is not", () => {
    const { commands, notRun } = tryItCommands(
      "Try it: 1. bun test test/x.test.ts 2. In a throwaway project, look. 3. bun test passes on the PC. 4. find the button 5. bun run lint.\n\nFiles: a.ts",
      "T1",
    );
    expect(commands).toEqual([
      { step: 1, command: "bun test test/x.test.ts" },
      { step: 5, command: "bun run lint" },
    ]);
    expect(notRun.map((n) => n.step)).toEqual([2, 3, 4]);
  });
});

async function plan(...args: string[]) {
  const err: string[] = [];
  const code = await runPlanCommand("task", args, {
    out: () => {},
    err: (l) => err.push(l),
  });
  return { code, err: err.join("\n") };
}

describe("prepare --try", () => {
  const prepare = (repo: string, id: string, ...steps: string[]) =>
    plan(
      ...["prepare", id, "--root", repo, "--agent", "builder"],
      ...steps.flatMap((s) => ["--try", s]),
    );

  test("is held to the same rule as task add", async () => {
    const repo = await project();
    const { id } = await add(repo, "Just build it.");
    const bad = await prepare(repo, id, `\`${CHECK}\``, "open the page");
    expect(bad.code).not.toBe(0);
    expect(bad.err).toContain("step 2");
    expect(bad.err).toContain("by eye in the window");
    expect(findItem(requirePlan(repo), id).prepared).toBeUndefined();

    const good = await prepare(repo, id, `\`${CHECK}\``, "bun test");
    expect(good.err).toBe("");
    expect(findItem(requirePlan(repo), id).detail?.try_steps).toBe("checked");
  });

  test("an older Task prepared with a step by eye then needs its picture", async () => {
    const repo = await project();
    const item = await addItem(
      repo,
      { level: "task", title: "old", desc: "Build it." },
      { defaultSprint: true },
    );
    const r = await prepare(
      repo,
      item.id,
      `\`${CHECK}\``,
      "By eye in the window: look at the page.",
    );
    expect(r.err).toBe("");
    const berth = workOn(repo, item.id);
    expect((await proofRun(berth)).code).toBe(0);
    expect(await refusal(done(berth, item.id))).toContain("--picture 2=<file>");
  });
});

describe("ask", () => {
  const AT = "2026-12-31T00:00:00.000Z";
  const intake = (repo: string) =>
    withIntake(
      requirePlan(repo),
      { ask: "Add a thing", place: { newPlanet: true }, agent: "builder" },
      AT,
    );
  const tickets = (steps: string[]) =>
    parseTickets(
      JSON.stringify({
        stations: [
          {
            title: "S",
            ships: [
              {
                title: "H",
                tickets: [
                  { title: "t", desc: "d", files: "src/a.ts", try: steps },
                ],
              },
            ],
          },
        ],
      }),
    );

  test("the Intake's own steps pass the rule and are marked", async () => {
    const made = intake(await project());
    const task = findItem(made.plan, made.result.task);
    expect(unprovableSteps(task, task.id)).toEqual([]);
    expect(task.detail?.try_steps).toBe("checked");
  });

  test("a ticket step that names no command is refused with its place", async () => {
    const made = intake(await project());
    const put = (steps: string[]) =>
      withTickets(made.plan, made.result.task, tickets(steps), AT);
    expect(() => put([`\`${CHECK}\``, "Look at it."])).toThrow(
      /ticket 1 "t".*step 2/s,
    );
    const ok = put([`\`${CHECK}\``, "By eye in the window: look."]);
    const task = findItem(ok.plan, ok.result.tasks[0] as string);
    expect(task.detail?.try_steps).toBe("checked");
  });
});
