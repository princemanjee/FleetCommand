// Task P8.SS1.SH1.T84: decisions travel with the project in git. A hold and its answer are files in
// `.fleet-decisions/`, committed on the checkout's branch; another machine gets them through the normal push and
// pull, and its bearings bring them into its plan. The auto-approve rule (a recommended literal "Unblock it")
// runs inside fleetctl when a hold is made. Two clones of one repository stand in for the PC and the Mac.
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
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
import { fallbackOptions } from "../src/decision-options.ts";
import {
  AUTO_WORDS,
  autoApprovable,
  commitDecisions,
  DECISIONS_DIR,
  readDecisionFiles,
  autoApproveSkip,
  syncDecisions,
  UNBLOCK_TEXT,
} from "../src/decision-files.ts";
import {
  addHold,
  answerHold,
  holdBlockedTasks,
  holdTask,
} from "../src/hold.ts";
import { type Plan, planPath, readPlan } from "../src/plan-store.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-decfiles-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const fleetHome = join(base, "home");

const T1 = "P1.SS1.SH1.T1";
const T2 = "P1.SS1.SH1.T2";

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0)
    throw new Error(`git ${args.join(" ")}: ${r.stderr || r.stdout}`);
  return r.stdout.trim();
}

function plan(blocked: string[] = [T1, T2]): Plan {
  const lvl = (
    id: string,
    level: "epic" | "feature" | "sprint",
    parent: string | null,
  ) => ({ id, level, parent, title: id, status: "doing" as const, desc: "" });
  const task = (id: string, ref: number, title: string) => ({
    id,
    level: "task" as const,
    parent: "P1.SS1.SH1",
    title,
    status: blocked.includes(id) ? ("blocked" as const) : ("doing" as const),
    desc: "",
    ref,
    after: [],
    priority: "normal" as const,
  });
  return {
    title: "t",
    project: "p",
    labels: {
      epic: "Planet",
      feature: "Space Station",
      sprint: "Ship",
      task: "Task",
      item: "Target",
    },
    items: [
      lvl("P1", "epic", null),
      lvl("P1.SS1", "feature", "P1"),
      lvl("P1.SS1.SH1", "sprint", "P1.SS1"),
      task(T1, 1, "Build the store"),
      task(T2, 2, "Publish the docs update"),
    ],
  };
}

/** A commissioned checkout with the plan; the plan is per machine (git never sees `.fleet/`). */
function machine(dir: string, p: Plan = plan()): string {
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "user.email", "test@example.invalid");
  commission(dir, { fleetHome });
  mkdirSync(join(dir, ".fleet", "ledger"), { recursive: true });
  writeFileSync(planPath(dir), `${JSON.stringify(p, null, 1)}\n`);
  return dir;
}

let n = 0;
/** A bare origin, the PC's clone and the Mac's clone, each with the same plan. */
function fleet(): { pc: string; mac: string } {
  n++;
  const origin = join(base, `origin${n}.git`);
  const seed = join(base, `seed${n}`);
  git(base, "init", "-q", "--bare", "-b", "main", origin);
  git(base, "init", "-q", "-b", "main", seed);
  git(seed, "config", "user.name", "Test");
  git(seed, "config", "user.email", "test@example.invalid");
  writeFileSync(join(seed, "README.md"), "x\n");
  git(seed, "add", "README.md");
  git(seed, "commit", "-q", "-m", "start");
  git(seed, "push", "-q", origin, "main");
  const pc = join(base, `pc${n}`);
  const mac = join(base, `mac${n}`);
  git(base, "clone", "-q", origin, pc);
  git(base, "clone", "-q", origin, mac);
  return { pc: machine(pc), mac: machine(mac) };
}

const PC = { machine: "pc" };
const MAC = { machine: "mac" };
const item = (root: string, id: string) =>
  (readPlan(root) as Plan).items.find((i) => i.id === id);

async function run(...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(
    args,
    (l) => out.push(l),
    (l) => err.push(l),
  );
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const hold = (root: string, origin: string, o = PC, extra = {}) =>
  holdTask(
    root,
    {
      origin,
      prompt: "Files or a database?",
      options: [
        { text: "Files", recommended: true, reason: "Simplest" },
        { text: "Database", recommended: false, reason: "Queryable" },
      ],
      reasons: "Simplest",
      ...extra,
    },
    o,
  );

describe("a decision is a file in the repository", () => {
  test("hold writes it, answer updates it, and the commit holds only the decision files", async () => {
    const { pc } = fleet();
    const h = await hold(pc, T1);
    const file = join(pc, DECISIONS_DIR, `${h.id}.json`);
    expect(existsSync(file)).toBe(true);
    const held = JSON.parse(readFileSync(file, "utf8"));
    expect(held).toMatchObject({
      id: `${T1}.D1`,
      origin: T1,
      origin_title: "Build the store",
      state: "open",
      held_on: "pc",
    });
    // Something else staged in the checkout stays out of the decisions' commit.
    writeFileSync(join(pc, "other.txt"), "mine\n");
    git(pc, "add", "other.txt");
    const c = commitDecisions(pc);
    expect(c.committed).toBe(true);
    expect(c.line).toContain(`Decisions: ${T1}.D1`);
    expect(git(pc, "show", "--name-only", "--format=", "HEAD")).toBe(
      `${DECISIONS_DIR}/${T1}.D1.json`,
    );
    expect(git(pc, "diff", "--cached", "--name-only")).toBe("other.txt");
    await answerHold(pc, { id: h.id, option: "2", words: "A database" }, PC);
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({
      state: "answered",
      answer: { option: "Database", words: "A database" },
    });
    expect(commitDecisions(pc).committed).toBe(true);
    expect(commitDecisions(pc).line).toBe("nothing to commit");
  });

  test("no commit on a detached HEAD", async () => {
    const { pc } = fleet();
    await hold(pc, T1);
    git(pc, "checkout", "-q", "--detach");
    expect(commitDecisions(pc)).toEqual({
      committed: false,
      line: "not committed: the checkout is on no branch (detached HEAD)",
    });
  });
});

describe("one list on every machine, through commit, push and merge", () => {
  test("hold commit pushes when only decisions wait to go, and never pushes other work", async () => {
    const { pc } = fleet();
    await hold(pc, T1);
    const r = await run("hold", "commit", "--root", pc);
    expect(r.code).toBe(0);
    expect(r.out).toContain(`committed on main: Decisions: ${T1}.D1`);
    expect(r.out).toContain("pushed to origin/main");
    expect(git(pc, "rev-parse", "HEAD")).toBe(
      git(pc, "rev-parse", "origin/main"),
    );
    // The owner's own unpushed commit is not pushed by a decision.
    writeFileSync(join(pc, "work.txt"), "mine\n");
    git(pc, "add", "work.txt");
    git(pc, "commit", "-q", "-m", "my work");
    await hold(pc, T2, PC, { prompt: "Second question" });
    const r2 = await run("hold", "commit", "--root", pc);
    expect(r2.out).toContain("not pushed: main has other unpushed work");
    expect(git(pc, "rev-list", "--count", "origin/main..HEAD")).toBe("2");
  });

  test("a hold from before decisions had files gets one only when it is next answered", async () => {
    const { pc } = fleet();
    const p = plan();
    p.items.push({
      id: `${T1}.D1`,
      level: "task",
      parent: "P1.SS1.SH1",
      title: "Decision: old",
      status: "blocked",
      desc: "r",
      ref: 3,
      after: [],
      priority: "high",
      hold: {
        origin: T1,
        prompt: "Old question",
        options: ["Yes", "No"],
        reasons: "r",
        state: "open",
      },
    });
    writeFileSync(planPath(pc), `${JSON.stringify(p, null, 1)}\n`);
    expect((await syncDecisions(pc, PC)).written).toEqual([]);
    expect(readDecisionFiles(pc).size).toBe(0);
    await answerHold(pc, { id: `${T1}.D1`, option: "1", words: "Yes" }, PC);
    expect(readDecisionFiles(pc).get(`${T1}.D1`)?.state).toBe("answered");
  });

  test("held on the Mac, answered on the PC, released on the Mac", async () => {
    const { pc, mac } = fleet();
    const h = await hold(mac, T1, MAC);
    expect(commitDecisions(mac).committed).toBe(true);
    git(mac, "push", "-q", "origin", "main");
    // The PC has not pulled: its page does not have it yet.
    let b = JSON.parse((await run("bearings", "--json", "--root", pc)).out);
    expect(b.decisions).toEqual([]);
    git(pc, "pull", "-q", "--ff-only");
    // Pulled: the PC's bearings hold it in the PC's own plan and list it, with the Mac's question and options.
    b = JSON.parse((await run("bearings", "--json", "--root", pc)).out);
    expect(b.decisions[0].holds.map((x: { id: string }) => x.id)).toEqual([
      h.id,
    ]);
    expect(b.decisions[0].holds[0]).toMatchObject({
      prompt: "Files or a database?",
      recommendation: "Files",
      gates: { id: T1, title: "Build the store", status: "blocked" },
    });
    expect(item(pc, h.id)?.hold?.state).toBe("open");
    // Answered on the PC: recorded in the PC's checkout, with no call to the Mac.
    const a = await run(
      "answer",
      h.id,
      "--root",
      pc,
      "--option",
      "1",
      "--words",
      "Files, from the PC",
    );
    expect(a.code).toBe(0);
    expect(item(pc, T1)?.status).toBe("todo");
    expect(commitDecisions(pc).committed).toBe(true);
    git(pc, "push", "-q", "origin", "main");
    // The Mac before it pulls: still open there.
    expect(item(mac, h.id)?.hold?.state).toBe("open");
    git(mac, "pull", "-q", "--ff-only");
    b = JSON.parse((await run("bearings", "--json", "--root", mac)).out);
    expect(b.decisions).toEqual([]);
    expect(b.answered[0].holds[0]).toMatchObject({
      id: h.id,
      option: "Files",
      words: "Files, from the PC",
    });
    // The Mac's own plan took the answer and released the task it gated.
    expect(item(mac, h.id)?.hold?.state).toBe("answered");
    expect(item(mac, T1)?.status).toBe("todo");
  });

  test("a new hold never takes an id another machine already gave", async () => {
    const { pc, mac } = fleet();
    await hold(mac, T1, MAC);
    commitDecisions(mac);
    git(mac, "push", "-q", "origin", "main");
    git(pc, "pull", "-q", "--ff-only");
    // The PC holds on the same task before its bearings ran: the Mac's D1 is taken.
    const mine = await hold(pc, T1, PC, { prompt: "Another question" });
    expect(mine.id).toBe(`${T1}.D2`);
    const files = readDecisionFiles(pc);
    expect([...files.keys()].sort()).toEqual([`${T1}.D1`, `${T1}.D2`]);
  });

  test("a decision whose task this plan lacks is listed from its file", async () => {
    const { pc, mac } = fleet();
    // The Mac's plan has a task the PC's has not.
    const macPlan = plan();
    macPlan.items.push({
      ...(macPlan.items[3] as Plan["items"][number]),
      id: "P1.SS1.SH1.T9",
      ref: 9,
      title: "Only on the Mac",
    });
    writeFileSync(planPath(mac), `${JSON.stringify(macPlan, null, 1)}\n`);
    const h = await hold(mac, "P1.SS1.SH1.T9", MAC);
    commitDecisions(mac);
    git(mac, "push", "-q", "origin", "main");
    git(pc, "pull", "-q", "--ff-only");
    const b = JSON.parse((await run("bearings", "--json", "--root", pc)).out);
    expect(b.decisions[0].holds[0]).toMatchObject({
      id: h.id,
      gates: { id: "P1.SS1.SH1.T9", title: "Only on the Mac" },
    });
    expect(item(pc, h.id)).toBeUndefined();
  });

  test("the same state: the machine that held it keeps its content, the other takes it", async () => {
    const { pc, mac } = fleet();
    const h = await hold(mac, T1, MAC);
    commitDecisions(mac);
    git(mac, "push", "-q", "origin", "main");
    git(pc, "pull", "-q", "--ff-only");
    await syncDecisions(pc, PC);
    // The Mac (its holder) changes the reasons; the PC rewrites its own plan copy differently.
    const file = join(mac, DECISIONS_DIR, `${h.id}.json`);
    const rec = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(
      file,
      `${JSON.stringify({ ...rec, reasons: "From the Mac" }, null, 1)}\n`,
    );
    commitDecisions(mac);
    git(mac, "push", "-q", "origin", "main");
    git(pc, "pull", "-q", "--ff-only");
    const r = await syncDecisions(pc, PC);
    expect(r.written).toEqual([]);
    expect(r.applied).toEqual([h.id]);
    expect(item(pc, h.id)?.hold?.reasons).toBe("From the Mac");
  });
});

describe("auto-approve runs inside fleetctl when a hold is made", () => {
  const was = process.env.FLEETCTL_NO_AUTO_APPROVE;
  beforeEach(() => {
    delete process.env.FLEETCTL_NO_AUTO_APPROVE;
  });
  afterEach(() => {
    if (was === undefined) delete process.env.FLEETCTL_NO_AUTO_APPROVE;
    else process.env.FLEETCTL_NO_AUTO_APPROVE = was;
  });
  const unblock = fallbackOptions("task");

  test("a recommended literal Unblock it is answered at once and the task released", async () => {
    const { pc } = fleet();
    const r = await run(
      "hold",
      T1,
      "--root",
      pc,
      "--prompt",
      "Blocked: waits on a library choice",
      ...unblock.flatMap((o) => ["--option", o.text, "--reason", o.reason]),
      "--recommend",
      "1",
    );
    expect(r.code).toBe(0);
    expect(r.out).toContain(`approved ${T1}.D1 automatically: ${UNBLOCK_TEXT}`);
    const h = item(pc, `${T1}.D1`)?.hold;
    expect(h?.state).toBe("answered");
    expect(h?.answer?.words).toBe(AUTO_WORDS);
    expect(item(pc, T1)?.status).toBe("todo");
    expect(readDecisionFiles(pc).get(`${T1}.D1`)?.state).toBe("answered");
  });

  // Each skip is a real hold that stays open for the owner, in a repository where the rule is on.
  const stays = async (
    why: string,
    input: {
      prompt?: string;
      options?: typeof unblock;
      source?: string;
      noAuto?: boolean;
    },
    originTitle = "",
  ) => {
    const { pc } = fleet();
    const options = input.options ?? unblock;
    const prompt = input.prompt ?? "Blocked: waits on a library choice";
    expect(
      autoApproveSkip({ prompt, options, source: input.source }, originTitle),
    ).toBe(why);
    const h = await holdTask(
      pc,
      {
        origin: T1,
        prompt,
        options,
        reasons: "r",
        ...(input.noAuto ? { noAuto: true } : {}),
      },
      PC,
    );
    expect(h.hold?.state).toBe("open");
    expect(item(pc, T1)?.status).toBe("blocked");
  };

  test("skip: Unblock it offered but not the recommended option", async () => {
    await stays("the recommended option is not Unblock it", {
      options: unblock.map((o, i) => ({ ...o, recommended: i === 1 })),
    });
  });

  test("skip: Unblock it recommended together with another option", async () => {
    await stays("the recommended option is not Unblock it", {
      options: unblock.map((o, i) => ({ ...o, recommended: i < 2 })),
    });
  });

  test("skip: a hold with real options (wipEout's CDN question), even with Unblock it recommended", async () => {
    await stays("it has real options", {
      prompt: "Which CDN serves the wipEout assets?",
      options: [
        unblock[0] as (typeof unblock)[number],
        { text: "Cloudflare", recommended: false, reason: "Free tier" },
        { text: "Bunny", recommended: false, reason: "Cheaper egress" },
      ],
    });
  });

  test("skip: the docs update decision", async () => {
    expect(
      autoApproveSkip({
        prompt: "q",
        options: unblock,
        source: "docs-publish:main",
      }),
    ).toBe("it is the docs update decision");
    // Held as the docs decision is (addHold, with its source): bearings' sync never answers it either.
    const { pc } = fleet();
    const p = readPlan(pc) as Plan;
    const { plan: next } = addHold(p, {
      origin: T1,
      prompt: "q",
      options: unblock,
      reasons: "r",
      source: "docs-publish:main",
    });
    writeFileSync(planPath(pc), `${JSON.stringify(next, null, 1)}\n`);
    await run("bearings", "--json", "--root", pc);
    expect(item(pc, `${T1}.D1`)?.hold?.state).toBe("open");
  });

  test("skip: a pull-request merge in the question", async () => {
    await stays("it is about outward work", {
      prompt: "Merge the pull request #12 into main?",
    });
  });

  test("skip: publishing, in the title of the task it gates", async () => {
    expect(
      autoApproveSkip(
        { prompt: "Blocked in the plan", options: unblock },
        "Publish the docs update",
      ),
    ).toBe("it is about outward work");
    // T2 is "Publish the docs update": held with the fixed options, it stays open and T2 stays blocked.
    const { pc } = fleet();
    const h = await holdTask(
      pc,
      {
        origin: T2,
        prompt: "Blocked in the plan",
        options: unblock,
        reasons: "r",
      },
      PC,
    );
    expect(h.hold?.state).toBe("open");
    expect(item(pc, T2)?.status).toBe("blocked");
  });

  test("skip: other outward work (send, post, release, deploy)", async () => {
    for (const prompt of [
      "Send the newsletter to testers?",
      "Post the Discord announcement?",
      "Release 0.8.0?",
      "Deploy the site?",
    ])
      expect(autoApproveSkip({ prompt, options: unblock })).toBe(
        "it is about outward work",
      );
    await stays("it is about outward work", {
      prompt: "Send the privacy notice to testers?",
    });
  });

  test("skip: the page's own hold (--no-auto), which the owner's choice answers next", async () => {
    const { pc } = fleet();
    const r = await run(
      "hold",
      T1,
      "--root",
      pc,
      "--prompt",
      "Blocked",
      ...unblock.flatMap((o) => ["--option", o.text, "--reason", o.reason]),
      "--recommend",
      "1",
      "--no-auto",
    );
    expect(r.code).toBe(0);
    expect(r.out).not.toContain("approved");
    expect(item(pc, `${T1}.D1`)?.hold?.state).toBe("open");
  });

  test("no per-repository switch: hold auto-approve is not a command", async () => {
    const { pc } = fleet();
    const r = await run("hold", "auto-approve", "off", "--root", pc);
    expect(r.code).toBe(1);
    expect(existsSync(join(pc, DECISIONS_DIR, "settings.json"))).toBe(false);
  });

  test("bearings gives each blocked task its decision, approved; outward work and a kept block stay", async () => {
    const { pc } = fleet();
    const b = JSON.parse((await run("bearings", "--json", "--root", pc)).out);
    // T1 ("Build the store") was approved and released; T2 ("Publish the docs update") is left for the owner.
    expect(item(pc, T1)?.status).toBe("todo");
    expect(item(pc, `${T1}.D1`)?.hold?.answer?.option).toBe(UNBLOCK_TEXT);
    expect(item(pc, T2)?.status).toBe("blocked");
    expect(b.decisions).toEqual([]);
    // The owner later keeps T1 blocked: bearings does not approve it again.
    const reblock = () => {
      const p = readPlan(pc) as Plan;
      writeFileSync(
        planPath(pc),
        `${JSON.stringify({ ...p, items: p.items.map((i) => (i.id === T1 ? { ...i, status: "blocked" } : i)) }, null, 1)}\n`,
      );
    };
    reblock();
    const asked = await holdTask(
      pc,
      {
        origin: T1,
        prompt: "Keep it?",
        options: unblock,
        reasons: "r",
        noAuto: true,
      },
      PC,
    );
    await answerHold(
      pc,
      { id: asked.id, option: "Keep it blocked for now", words: "keep it" },
      PC,
    );
    // (Any answer releases its task today; the task is blocked again, as the owner's choice means.)
    reblock();
    expect(await holdBlockedTasks(pc, PC)).toEqual([]);
    expect(item(pc, T1)?.status).toBe("blocked");
  });
});
