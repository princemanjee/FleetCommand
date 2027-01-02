// `fleetctl retro project <name>` writes the report (spec Space Station 4.4): the two lists, what the
// `retrospective` agent wrote, and its lessons as one choice. Throwaway fleet home and repository;
// the agent is a stand-in, so no model is called.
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
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { writeSpacedockRegistry } from "../src/fleet-home.ts";
import type { AskRetro, RetroCall } from "../src/retro.ts";
import { reportAgents } from "../src/retro-project-report.ts";

let before: string | undefined;
let realAsk: AskRetro;
let base: string;
let project: string;
let calls: RetroCall[];

const ANSWER = JSON.stringify({
  well: ["The footer landed at the first try."],
  wrong: ["The search box was left on a branch that conflicts."],
  lessons: [
    "Bring a branch up to date with main before reporting done.",
    "Commit at each working step of a long change.",
  ],
});

const agentSays = (reply: string | Error) => {
  reportAgents.ask = async (call) => {
    calls.push(call);
    if (reply instanceof Error) throw reply;
    return reply;
  };
};

function git(...args: string[]): void {
  const r = spawnSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args],
    { cwd: project, encoding: "utf8" },
  );
  expect(r.status).toBe(0);
}

async function fleetctl(...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(
    args,
    (l) => out.push(l),
    (l) => err.push(l),
  );
  return { code, out: out.join("\n"), err: err.join("\n"), lines: out };
}

const plan = async (...args: string[]) =>
  expect((await fleetctl("plan", ...args, "--root", project)).err).toBe("");

/** The report the run wrote, found by the path the command printed. */
function report(lines: string[]): string {
  const file = lines.find((l) => l.startsWith("Report: "))?.slice(8) ?? "";
  expect(existsSync(file)).toBe(true);
  expect(file).toStartWith(join(project, ".fleet-archive"));
  return readFileSync(file, "utf8");
}

const choices = async () =>
  JSON.parse(
    (await fleetctl("hold", "list", "--json", "--root", project)).out,
  ) as unknown;

const STOPPED = "P1.SS1.SH1.T1";

beforeEach(async () => {
  before = process.env.FLEET_HOME;
  realAsk = reportAgents.ask;
  calls = [];
  base = realpathSync(mkdtempSync(join(tmpdir(), "retro-report-")));
  const home = join(base, "home");
  project = join(base, "demo");
  mkdirSync(project);
  process.env.FLEET_HOME = home;

  git("init", "-q", "-b", "main");
  writeFileSync(join(project, "a.txt"), "a\n");
  git("add", "a.txt");
  git("commit", "-q", "-m", "first");
  commission(project, { fleetHome: home });
  writeSpacedockRegistry(home, [{ name: "demo", path: project }]);
  await plan("init");
  await plan("add", "--level", "epic", "--id", "P1", "--title", "Accounts");
  await plan(
    ...["add", "--level", "feature", "--id", "P1.SS1", "--title", "Sign-in"],
    ...["--parent", "P1"],
  );
  await plan(
    ...["add", "--level", "sprint", "--id", "P1.SS1.SH1", "--title", "First"],
    ...["--parent", "P1.SS1"],
  );
  await plan(
    ...["add", "--level", "task", "--id", STOPPED, "--title", "The login page"],
    ...["--status", "doing", "--parent", "P1.SS1.SH1"],
  );
  git("switch", "-q", "-c", `fleet/cmd/${STOPPED}`);
  writeFileSync(join(project, "login.txt"), "half");
  git("add", "login.txt");
  git("commit", "-q", "-m", "half a login page");
  git("switch", "-q", "main");
});

afterEach(() => {
  reportAgents.ask = realAsk;
  if (before === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = before;
  rmSync(base, { recursive: true, force: true });
});

describe("the project's retrospective report", () => {
  test("the report file opens with the two lists and holds the lessons", async () => {
    agentSays(ANSWER);

    const r = await fleetctl("retro", "project", "demo");

    expect(r.code).toBe(0);
    const text = report(r.lines);
    expect(text.split("\n").slice(0, 7)).toEqual([
      "# Retrospective of demo",
      "",
      "```text",
      "Left unfinished: 1",
      `  ${STOPPED}  The login page`,
      expect.stringMatching(/fleet\/cmd\/P1\.SS1\.SH1\.T1 .*half a login page/),
      "Finished but not on main: 0",
    ]);
    expect(text).toContain("- The footer landed at the first try.");
    expect(text).toContain(
      "- The search box was left on a branch that conflicts.",
    );
    expect(text).toContain(
      "- Bring a branch up to date with main before reporting done.",
    );
    expect(text).toContain("- Commit at each working step of a long change.");
    // The facts went to the premade agent, as data.
    expect(calls).toHaveLength(1);
    expect(calls[0]?.model).toBe("fable");
    expect(calls[0]?.system).toContain("Retrospective agent");
    expect(calls[0]?.user).toContain("half a login page");
    // The de-register run keeps the last line as the step's result.
    expect(r.lines.at(-1)).toStartWith("demo: ");
    // Nothing of the report is git's to see.
    const status = spawnSync("git", ["status", "--porcelain"], {
      cwd: project,
      encoding: "utf8",
    });
    expect(status.stdout).not.toContain(".fleet-archive");
  });

  test("the lessons are one choice on the Decisions page, also after a second run", async () => {
    agentSays(ANSWER);

    await fleetctl("retro", "project", "demo");
    const again = await fleetctl("retro", "project", "demo");

    const list = await fleetctl("hold", "list", "--root", project);
    expect(list.out.match(/The mistakes of demo/g)).toHaveLength(1);
    const json = JSON.stringify(await choices());
    expect(json).toContain("Bring a branch up to date with main");
    expect(json).toContain("Commit at each working step");
    // What was written is kept; the agent is not asked twice.
    expect(calls).toHaveLength(1);
    expect(report(again.lines)).toContain(
      "- Commit at each working step of a long change.",
    );
  });

  test("with the agent failing, the report holds the facts and says the written part could not be made", async () => {
    agentSays(new Error("no answer"));

    const r = await fleetctl("retro", "project", "demo");

    expect(r.code).toBe(0);
    const text = report(r.lines);
    expect(text).toContain("the written part could not be made");
    expect(text).toContain("no answer");
    expect(text).toContain("Left unfinished: 1");
    expect(text).toContain("Finished work: 0 Missions");
    expect(r.out).toContain("the written part could not be made");
    const list = await fleetctl("hold", "list", "--root", project);
    expect(list.out).not.toContain("The mistakes of demo");
  });

  test("a reply that is not what was asked counts as a failure, and a later run asks again", async () => {
    agentSays("I could not do it.");
    const first = await fleetctl("retro", "project", "demo");
    expect(report(first.lines)).toContain("the written part could not be made");

    agentSays(ANSWER);
    const second = await fleetctl("retro", "project", "demo");

    const text = report(second.lines);
    expect(text).not.toContain("could not be made");
    expect(text).toContain("- The footer landed at the first try.");
  });

  test("lessons that could not be held are said so, and a later run holds them", async () => {
    agentSays(ANSWER);
    const file = join(project, ".fleet", "ledger", "plan.json");
    const kept = readFileSync(file);
    rmSync(file);

    const first = await fleetctl("retro", "project", "demo");
    expect(first.code).toBe(0);
    expect(report(first.lines)).toContain(
      "The lessons are not on the Decisions page: ",
    );

    writeFileSync(file, kept);
    const second = await fleetctl("retro", "project", "demo");
    expect(report(second.lines)).not.toContain("not on the Decisions page");
    const list = await fleetctl("hold", "list", "--root", project);
    expect(list.out).toContain("The mistakes of demo");
  });

  test("with no stand-in, a test never reaches the real model", async () => {
    const r = await fleetctl("retro", "project", "demo");

    expect(report(r.lines)).toContain("a test calls no model");
  });

  test("--json gives the facts only: no report is written and no agent is asked", async () => {
    agentSays(ANSWER);

    const r = await fleetctl("retro", "project", "demo", "--json");

    expect(JSON.parse(r.out).unfinished).toHaveLength(1);
    expect(calls).toHaveLength(0);
    expect(existsSync(join(project, ".fleet-archive"))).toBe(false);
  });
});
