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
    expect(data.proposal.waiting).toBe(false);

    const textRes = await fleetctl("project", "intake", "demo");
    expect(textRes.code).toBe(0);
    expect(textRes.out).toContain(
      `spec: written (${folder}/spec.md, not approved)`,
    );
  });

  test("reports approved spec and names the waiting proposal", async () => {
    const { task } = await createGrillTask();
    const specFile = "docs/spec.md";
    mkdirSync(join(repo, "docs"), { recursive: true });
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
    expect(data.spec.file).toBe(specFile);
    expect(data.spec.commit).toBe(commit);
    expect(data.spec.decision).toBe(holdId);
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

  test("handles a project with no plan yet", async () => {
    const res = await fleetctl("project", "intake", "demo", "--json");
    expect(res.code).toBe(0);
    const data = JSON.parse(res.out);
    expect(data.project).toBe("demo");
    expect(data.rounds).toEqual([]);
    expect(data.spec).toEqual({ written: false, approved: false });
    expect(data.proposal).toEqual({ waiting: false, areas: 0 });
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
