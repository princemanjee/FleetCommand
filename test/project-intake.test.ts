// `fleetctl project intake` gives the grill's rounds, the spec and their state for the window
// (spec part 5.1, part 7 ticket 15). Every trial uses a throwaway fleet home and a throwaway
// git repository.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { writeDecisionFile } from "../src/decision-files.ts";
import { writeProposal } from "../src/project-proposal-store.ts";

let root: string;
let home: string;
let repo: string;
let prevHome: string | undefined;
let prevCwd: string;

beforeEach(() => {
  prevHome = process.env.FLEET_HOME;
  prevCwd = process.cwd();
  root = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-intake-")));
  home = join(root, "home");
  repo = join(root, "demo");
  mkdirSync(home, { recursive: true });
  mkdirSync(repo, { recursive: true });
  writeFileSync(
    join(home, "settings.json"),
    JSON.stringify({ sector: "here" }),
  );
  process.env.FLEET_HOME = home;
  git("init", "-q");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  writeFileSync(join(repo, "README.md"), "# demo\n");
  git("add", "README.md");
  git("commit", "-q", "-m", "init");
  commission(repo);
  process.chdir(repo);
});

afterEach(() => {
  process.chdir(prevCwd);
  if (prevHome === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = prevHome;
  rmSync(root, { recursive: true, force: true });
});

function git(...args: string[]): string {
  const r = spawnSync("git", args, {
    cwd: repo,
    encoding: "utf8",
    windowsHide: true,
  });
  if (r.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`);
  }
  return r.stdout.trim();
}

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

async function createGrillTask(): Promise<{ task: string; folder: string }> {
  const res = await fleetctl("ask", "--new-planet", "Build demo sign in");
  expect(res.code).toBe(0);
  const plan = await fleetctl("plan", "list", "--json");
  expect(plan.code).toBe(0);
  const parsed = JSON.parse(plan.out);
  const items = (Array.isArray(parsed) ? parsed : parsed.items) as Array<{
    id: string;
    title: string;
    detail?: Record<string, string>;
  }>;
  const grill = items.find((i) =>
    i.title.startsWith("Grill, spec and tickets:"),
  );
  if (!grill || !grill.detail?.ask_folder) {
    throw new Error(`no grill task found in plan: ${plan.out}`);
  }
  return { task: grill.id, folder: grill.detail.ask_folder };
}

async function askRound(
  origin: string,
  prompt: string,
  opt1: string,
  opt2: string,
): Promise<string> {
  const res = await fleetctl(
    "hold",
    origin,
    "--prompt",
    prompt,
    "--option",
    opt1,
    "--reason",
    "First choice",
    "--option",
    opt2,
    "--reason",
    "Second choice",
    "--recommend",
    "1",
  );
  expect(res.code).toBe(0);
  const list = await fleetctl("hold", "list", "--json");
  expect(list.code).toBe(0);
  const holds = JSON.parse(list.out) as Array<{ id: string; prompt: string }>;
  const hit = holds.find((h) => h.prompt === prompt);
  if (!hit) throw new Error(`hold not found for prompt: ${prompt}`);
  return hit.id;
}

describe("project intake", () => {
  test("lists one grilling round and its question as waiting", async () => {
    const { task } = await createGrillTask();
    const holdId = await askRound(
      task,
      "Which sign-in method?",
      "Email link",
      "Password",
    );

    const res = await fleetctl("project", "intake", "demo", "--json");
    expect(res.code).toBe(0);
    const data = JSON.parse(res.out);
    expect(data.project).toBe("demo");
    expect(data.task).toBe(task);
    expect(data.rounds).toHaveLength(1);
    expect(data.rounds[0].round).toBe(1);
    expect(data.rounds[0].hold).toBe(holdId);
    expect(data.rounds[0].state).toBe("waiting");
    expect(data.rounds[0].questions).toHaveLength(1);
    expect(data.rounds[0].questions[0].prompt).toBe("Which sign-in method?");
    expect(data.rounds[0].questions[0].state).toBe("waiting");
    expect(
      data.rounds[0].questions[0].options.map((o: { text: string }) => o.text),
    ).toEqual(["Email link", "Password"]);
    expect(data.spec.written).toBe(false);
    expect(data.spec.approved).toBe(false);
    expect(data.proposal.waiting).toBe(false);
  });

  test("says answered after answering the round with fleetctl hold answer", async () => {
    const { task } = await createGrillTask();
    const holdId = await askRound(
      task,
      "Which sign-in method?",
      "Email link",
      "Password",
    );

    const ans = await fleetctl(
      "hold",
      "answer",
      holdId,
      "--option",
      "1",
      "--words",
      "Email link",
      "--owner-words",
    );
    expect(ans.code).toBe(0);

    const jsonRes = await fleetctl("project", "intake", "demo", "--json");
    expect(jsonRes.code).toBe(0);
    const data = JSON.parse(jsonRes.out);
    expect(data.rounds).toHaveLength(1);
    expect(data.rounds[0].state).toBe("answered");
    expect(data.rounds[0].questions[0].state).toBe("answered");
    expect(data.rounds[0].questions[0].answer.words).toBe("Email link");
    expect(data.rounds[0].questions[0].answer.option).toBe("Email link");

    const textRes = await fleetctl("project", "intake", "demo");
    expect(textRes.code).toBe(0);
    expect(textRes.out).toContain("round 1 [answered]");
    expect(textRes.out).toContain("[answered]: Email link");
  });

  test("reports written spec not yet approved", async () => {
    const { folder } = await createGrillTask();
    mkdirSync(join(repo, folder), { recursive: true });
    writeFileSync(join(repo, folder, "spec.md"), "# Demo spec\n");

    const res = await fleetctl("project", "intake", "demo", "--json");
    expect(res.code).toBe(0);
    const data = JSON.parse(res.out);
    expect(data.spec.written).toBe(true);
    expect(data.spec.file).toBe(`${folder}/spec.md`);
    expect(data.spec.approved).toBe(false);
    expect(data.spec.state).toBe("written");
    expect(data.proposal.waiting).toBe(false);

    const textRes = await fleetctl("project", "intake", "demo");
    expect(textRes.code).toBe(0);
    expect(textRes.out).toContain(
      `spec: written (${folder}/spec.md, not approved)`,
    );
  });

  test("excludes a waiting spec approval question from rounds and shows spec as waiting", async () => {
    const { task, folder } = await createGrillTask();
    const specFile = `${folder}/spec.md`;
    mkdirSync(join(repo, folder), { recursive: true });
    writeFileSync(join(repo, specFile), "# Demo spec\n");
    git("add", specFile);
    git("commit", "-q", "-m", "add spec");
    const commit = git("rev-parse", "--short", "HEAD");

    const holdId = await askRound(
      task,
      `Approve the spec ${specFile} at commit ${commit}?`,
      "Approve the spec",
      "Change it first",
    );

    const jsonRes = await fleetctl("project", "intake", "demo", "--json");
    expect(jsonRes.code).toBe(0);
    const data = JSON.parse(jsonRes.out);
    expect(data.rounds).toEqual([]);
    expect(data.spec).toEqual({
      written: true,
      file: specFile,
      approved: false,
      state: "waiting",
      decision: holdId,
      commit,
    });

    const textRes = await fleetctl("project", "intake", "demo");
    expect(textRes.code).toBe(0);
    expect(textRes.out).toContain("rounds: none");
    expect(textRes.out).toContain(
      `spec: waiting (${specFile}, decision ${holdId})`,
    );
  });

  test("excludes a refused spec approval question from rounds and shows spec as refused", async () => {
    const { task, folder } = await createGrillTask();
    const specFile = `${folder}/spec.md`;
    mkdirSync(join(repo, folder), { recursive: true });
    writeFileSync(join(repo, specFile), "# Demo spec\n");
    git("add", specFile);
    git("commit", "-q", "-m", "add spec");
    const commit = git("rev-parse", "--short", "HEAD");

    const holdId = await askRound(
      task,
      `Approve the spec ${specFile} at commit ${commit}?`,
      "Approve the spec",
      "Change it first",
    );
    const ans = await fleetctl(
      "answer",
      holdId,
      "--option",
      "2",
      "--words",
      "Change it first",
      "--by",
      "fleet-admiral",
    );
    expect(ans.code).toBe(0);

    const jsonRes = await fleetctl("project", "intake", "demo", "--json");
    expect(jsonRes.code).toBe(0);
    const data = JSON.parse(jsonRes.out);
    expect(data.rounds).toEqual([]);
    expect(data.spec).toEqual({
      written: true,
      file: specFile,
      approved: false,
      state: "refused",
      decision: holdId,
      commit,
    });

    const textRes = await fleetctl("project", "intake", "demo");
    expect(textRes.code).toBe(0);
    expect(textRes.out).toContain("rounds: none");
    expect(textRes.out).toContain(
      `spec: refused (${specFile}, decision ${holdId})`,
    );
  });

  test("reports approved spec and names the waiting proposal, without counting spec approval as a round", async () => {
    const { task, folder } = await createGrillTask();
    const specFile = `${folder}/spec.md`;
    mkdirSync(join(repo, folder), { recursive: true });
    writeFileSync(join(repo, specFile), "# Demo spec\n");
    git("add", specFile);
    git("commit", "-q", "-m", "add spec");
    const commit = git("rev-parse", "--short", "HEAD");

    const holdId = await askRound(
      task,
      `Approve the spec ${specFile} at commit ${commit}?`,
      "Approve the spec",
      "Change it first",
    );
    const ans = await fleetctl(
      "answer",
      holdId,
      "--option",
      "1",
      "--words",
      "Approved",
      "--by",
      "fleet-admiral",
    );
    expect(ans.code).toBe(0);

    await writeProposal(repo, {
      areas: [
        {
          title: "Auth",
          from: [specFile],
          sure: true,
          features: [
            {
              title: "Sign in",
              state: "new",
              from: [specFile],
              sure: true,
              done: [],
              left: [
                {
                  title: "Email link login",
                  from: [specFile],
                  sure: true,
                },
              ],
            },
          ],
        },
      ],
    });

    const jsonRes = await fleetctl("project", "intake", "demo", "--json");
    expect(jsonRes.code).toBe(0);
    const data = JSON.parse(jsonRes.out);
    expect(data.spec.written).toBe(true);
    expect(data.spec.approved).toBe(true);
    expect(data.spec.state).toBe("approved");
    expect(data.spec.file).toBe(specFile);
    expect(data.spec.commit).toBe(commit);
    expect(data.spec.decision).toBe(holdId);
    expect(data.rounds).toEqual([]);
    expect(data.proposal.waiting).toBe(true);
    expect(data.proposal.name).toBe(".fleet-plan/proposal");
    expect(data.proposal.areas).toBe(1);

    const textRes = await fleetctl("project", "intake", "demo");
    expect(textRes.code).toBe(0);
    expect(textRes.out).toContain(
      `spec: approved (${specFile} at ${commit}, decision ${holdId})`,
    );
    expect(textRes.out).toContain(
      "proposal: waiting (.fleet-plan/proposal, 1 area)",
    );
  });

  test("groups one question batch into one round with several questions", async () => {
    const { task } = await createGrillTask();
    const h1 = await askRound(task, "First question?", "A", "B");
    const h2 = await askRound(task, "Second question?", "C", "D");

    const res = await fleetctl("project", "intake", "demo", "--json");
    expect(res.code).toBe(0);
    const data = JSON.parse(res.out);
    expect(data.rounds).toHaveLength(1);
    expect(data.rounds[0].round).toBe(1);
    expect(data.rounds[0].hold).toBe(h1);
    expect(data.rounds[0].state).toBe("waiting");
    expect(
      data.rounds[0].questions.map((q: { hold: string }) => q.hold),
    ).toEqual([h1, h2]);

    // Answering only one question keeps the round waiting.
    const ans1 = await fleetctl(
      "hold",
      "answer",
      h1,
      "--option",
      "1",
      "--words",
      "A",
      "--owner-words",
    );
    expect(ans1.code).toBe(0);
    const mid = JSON.parse(
      (await fleetctl("project", "intake", "demo", "--json")).out,
    );
    expect(mid.rounds).toHaveLength(1);
    expect(mid.rounds[0].state).toBe("waiting");
    expect(mid.rounds[0].questions[0].state).toBe("answered");
    expect(mid.rounds[0].questions[1].state).toBe("waiting");

    // Answering the second question marks the whole round answered.
    const ans2 = await fleetctl(
      "hold",
      "answer",
      h2,
      "--option",
      "1",
      "--words",
      "C",
      "--owner-words",
    );
    expect(ans2.code).toBe(0);
    const done = JSON.parse(
      (await fleetctl("project", "intake", "demo", "--json")).out,
    );
    expect(done.rounds).toHaveLength(1);
    expect(done.rounds[0].state).toBe("answered");
    expect(
      done.rounds[0].questions.map((q: { state: string }) => q.state),
    ).toEqual(["answered", "answered"]);
  });

  test("groups timed questions asked before an answer into one round, and later ones into the next", async () => {
    const { task } = await createGrillTask();
    const base = {
      origin: task,
      origin_title: "Grill, spec and tickets: Build demo sign in",
      title: "Timed decision",
      options: [
        { text: "Yes", recommended: true, reason: "First" },
        { text: "No", recommended: false, reason: "Second" },
      ],
      reasons: "Because",
      held_on: "other-machine",
    };
    writeDecisionFile(repo, {
      ...base,
      id: "R1-Q1",
      prompt: "Round 1 Q1?",
      state: "answered",
      asked: "2027-01-01T10:00:00.000Z",
      answer: {
        option: "Yes",
        words: "Yes",
        at: "2027-01-01T10:05:00.000Z",
      },
    });
    writeDecisionFile(repo, {
      ...base,
      id: "R1-Q2",
      prompt: "Round 1 Q2?",
      state: "open",
      asked: "2027-01-01T10:01:00.000Z",
    });
    writeDecisionFile(repo, {
      ...base,
      id: "R2-Q1",
      prompt: "Round 2 Q1?",
      state: "open",
      asked: "2027-01-01T10:06:00.000Z",
    });

    const res = await fleetctl("project", "intake", "demo", "--json");
    expect(res.code).toBe(0);
    const data = JSON.parse(res.out);
    expect(data.rounds).toHaveLength(2);
    expect(
      data.rounds[0].questions.map((q: { hold: string }) => q.hold),
    ).toEqual(["R1-Q1", "R1-Q2"]);
    expect(data.rounds[0].state).toBe("waiting");
    expect(
      data.rounds[1].questions.map((q: { hold: string }) => q.hold),
    ).toEqual(["R2-Q1"]);
    expect(data.rounds[1].state).toBe("waiting");
  });

  test("sorts file-only decisions by their own time, and puts ones without a time last", async () => {
    const { task } = await createGrillTask();
    const base = {
      origin: task,
      origin_title: "Grill, spec and tickets: Build demo sign in",
      title: "File decision",
      options: [
        { text: "Yes", recommended: true, reason: "First" },
        { text: "No", recommended: false, reason: "Second" },
      ],
      reasons: "Because",
      state: "open" as const,
      held_on: "other-machine",
    };
    writeDecisionFile(repo, {
      ...base,
      id: "D-NO-TIME",
      prompt: "Untimed decision?",
    });
    writeDecisionFile(repo, {
      ...base,
      id: "D-LATE",
      prompt: "Later decision?",
      asked: "2027-01-01T12:00:00.000Z",
    });
    writeDecisionFile(repo, {
      ...base,
      id: "D-EARLY",
      prompt: "Earlier decision?",
      asked: "2027-01-01T10:00:00.000Z",
    });

    const res = await fleetctl("project", "intake", "demo", "--json");
    expect(res.code).toBe(0);
    const data = JSON.parse(res.out);
    const order = data.rounds.flatMap((r: { questions: { hold: string }[] }) =>
      r.questions.map((q) => q.hold),
    );
    expect(order).toEqual(["D-EARLY", "D-LATE", "D-NO-TIME"]);
  });

  test("handles a project with no plan yet", async () => {
    const res = await fleetctl("project", "intake", "demo", "--json");
    expect(res.code).toBe(0);
    const data = JSON.parse(res.out);
    expect(data.project).toBe("demo");
    expect(data.rounds).toEqual([]);
    expect(data.spec).toEqual({
      written: false,
      approved: false,
      state: "not-written",
    });
    expect(data.proposal).toEqual({ waiting: false, areas: 0 });
  });

  test("keeps a grill question holding both 'spec' and 'approve' in rounds, not as spec approval", async () => {
    const { task } = await createGrillTask();
    const holdId = await askRound(
      task,
      "Should admins approve spec edits before publishing?",
      "Yes, require admin approval",
      "No, publish directly",
    );

    const jsonRes = await fleetctl("project", "intake", "demo", "--json");
    expect(jsonRes.code).toBe(0);
    const data = JSON.parse(jsonRes.out);
    expect(data.rounds).toHaveLength(1);
    expect(data.rounds[0].questions[0].hold).toBe(holdId);
    expect(data.rounds[0].questions[0].prompt).toContain("approve spec edits");
    expect(data.spec.state).toBe("not-written");
    expect(data.spec.decision).toBeUndefined();
  });

  test("reports an answered yes not accepted by the plan gate as not-accepted with the gate's reason, never refused", async () => {
    const { task, folder } = await createGrillTask();
    const specFile = `${folder}/spec.md`;
    mkdirSync(join(repo, folder), { recursive: true });
    writeFileSync(join(repo, specFile), "# Demo spec\n");
    // Deliberately use the initial commit (which does not hold specFile) so the plan gate rejects it.
    const oldCommit = git("rev-parse", "--short", "HEAD");

    const holdId = await askRound(
      task,
      `Approve the spec ${specFile} at commit ${oldCommit}?`,
      "Approve the spec",
      "Change it first",
    );
    const ans = await fleetctl(
      "answer",
      holdId,
      "--option",
      "1",
      "--by",
      "fleet-admiral",
    );
    expect(ans.code).toBe(0);

    const jsonRes = await fleetctl("project", "intake", "demo", "--json");
    expect(jsonRes.code).toBe(0);
    const data = JSON.parse(jsonRes.out);
    expect(data.spec.approved).toBe(false);
    expect(data.spec.state).toBe("not-accepted");
    expect(data.spec.reason).toContain("not found in git");

    const textRes = await fleetctl("project", "intake", "demo");
    expect(textRes.code).toBe(0);
    expect(textRes.out).toContain("spec: answered yes, but ");
    expect(textRes.out).toContain("not found in git");
    expect(textRes.out).not.toContain("spec: refused");
  });

  test("fails cleanly for missing name or unknown project", async () => {
    const missing = await fleetctl("project", "intake");
    expect(missing.code).toBe(1);
    expect(missing.err).toContain("Usage: fleetctl project intake");

    const unknown = await fleetctl("project", "intake", "no-such-project");
    expect(unknown.code).toBe(1);
    expect(unknown.err).toContain("no project named no-such-project");
  });
});
