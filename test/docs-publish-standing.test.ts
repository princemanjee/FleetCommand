// Task P30.SS2.SH5.T6: "Publish the docs update?" is asked once. The owner's answer holds until it is
// changed: after "Publish" later manuals changes publish with no new question, after "Not now" they are only
// counted, and a First Mate's answer never counts as the owner's. Throwaway repositories; the publish is a
// stand-in.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { answerWake } from "../src/answer-wakes.ts";
import { commission } from "../src/commission.ts";
import { setPublishStatus } from "../src/docs-publish.ts";
import {
  type AutoStarter,
  guardedPush,
  runAutoPublish,
  setStandingAnswer,
  standingAnswer,
  syncDocs,
} from "../src/docs-publish-auto.ts";
import { PUSH_FAILED_MARK, runPublishJob } from "../src/docs-publish-run.ts";
import { answerHold, deferHold, runHoldCommand } from "../src/hold.ts";
import { ADMIRAL, inbox } from "../src/mailbox.ts";
import { setPlanHome } from "../src/plan-home.ts";
import { type PlanItem, requirePlan } from "../src/plan-store.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-docs-standing-")));
process.env.FLEET_HOME = join(base, "home");
afterAll(() => rmSync(base, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

function commit(dir: string, rel: string) {
  const file = join(dir, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${rel}\n`);
  git(dir, "add", rel);
  git(dir, "commit", "-q", "-m", `change ${rel}`);
  return git(dir, "rev-parse", "HEAD");
}

let n = 0;
function repo(): string {
  const dir = join(base, `repo${++n}`);
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.invalid");
  git(dir, "config", "user.name", "t");
  writeFileSync(
    join(dir, "package.json"),
    `${JSON.stringify({ name: "x", scripts: { "pages:publish": "echo" } })}\n`,
  );
  git(dir, "add", "package.json");
  git(dir, "commit", "-q", "-m", "init");
  commission(dir);
  mkdirSync(join(dir, ".fleet", "ledger"), { recursive: true });
  writeFileSync(
    join(dir, ".fleet", "ledger", "plan.json"),
    `${JSON.stringify({ title: "t", project: "p", labels: { epic: "Planet", feature: "Space Station", sprint: "Ship", task: "Task", item: "Target" }, items: [] })}\n`,
  );
  return dir;
}

function starter(): { start: AutoStarter; started: string[] } {
  const started: string[] = [];
  return {
    started,
    start: (_root, c) => {
      started.push(c);
      return process.pid;
    },
  };
}

const docsHolds = (dir: string): PlanItem[] =>
  requirePlan(dir).items.filter((i) =>
    i.hold?.source?.startsWith("docs-publish:"),
  );
const open = (dir: string) =>
  docsHolds(dir).filter((i) => i.hold?.state !== "answered");

/** A repository whose first manuals change opened the one question. */
async function asked(start: AutoStarter) {
  const dir = repo();
  await syncDocs(dir, { autoStart: start });
  const c1 = commit(dir, "docs/a.md");
  await syncDocs(dir, { autoStart: start });
  expect(open(dir)).toHaveLength(1);
  return { dir, c1, id: open(dir)[0]?.id as string };
}

function answer(
  dir: string,
  id: string,
  option: string,
  by: "fleet-admiral" | "first-mate" = "fleet-admiral",
) {
  return answerHold(dir, { id, option, words: option, by });
}

const status = (
  dir: string,
  id: string,
  state: "running" | "published" | "failed",
  commit: string,
) =>
  setPublishStatus(dir, id, {
    state,
    line: state,
    at: new Date().toISOString(),
    commit,
  });

const publish = (dir: string, c: string) =>
  runAutoPublish(dir, c, {
    places: {
      places: [
        {
          where: "this machine (pc)",
          docker: async () => ({ ok: true, why: "1" }),
          publish: async () => ({ code: 0, output: "ok" }),
        },
      ],
      skipped: [],
    },
  });

describe("the docs question is asked once", () => {
  test("after Publish, two later manuals changes publish and open no question", async () => {
    const s = starter();
    const { dir, id, c1 } = await asked(s.start);
    await answer(dir, id, "Publish this and later changes");
    await status(dir, id, "published", c1);
    for (const f of ["docs/b.md", "docs/c.md"]) {
      const c = commit(dir, f);
      expect((await syncDocs(dir, { autoStart: s.start })).outcome).toBe(
        "started",
      );
      await publish(dir, c);
      expect(open(dir)).toEqual([]);
    }
    expect(s.started).toHaveLength(2);
    expect(docsHolds(dir)).toHaveLength(1);
  });

  test("a merge while the answered publish runs starts no second publish", async () => {
    const s = starter();
    const { dir, id, c1 } = await asked(s.start);
    await answer(dir, id, "Publish this and later changes");
    await status(dir, id, "running", c1);
    commit(dir, "docs/b.md");
    expect((await syncDocs(dir, { autoStart: s.start })).outcome).toBe(
      "running",
    );
    expect(s.started).toEqual([]);
  });

  test("a failed answered publish is not retried until the branch moves", async () => {
    const s = starter();
    const { dir, id, c1 } = await asked(s.start);
    await answer(dir, id, "Publish this and later changes");
    await status(dir, id, "failed", c1);
    expect((await syncDocs(dir, { autoStart: s.start })).outcome).toBe(
      "failed-before",
    );
    const c2 = commit(dir, "docs/b.md");
    await syncDocs(dir, { autoStart: s.start });
    expect(s.started).toEqual([c2]);
  });

  test("after Not now, later changes publish nothing and ask nothing", async () => {
    const s = starter();
    const { dir, id } = await asked(s.start);
    await answer(dir, id, "Not now");
    for (const f of ["docs/b.md", "docs/c.md"]) {
      commit(dir, f);
      await syncDocs(dir, { autoStart: s.start });
      expect(open(dir)).toEqual([]);
    }
    expect(s.started).toEqual([]);
  });

  test("a First Mate's answer is not the owner's: the next change asks", async () => {
    const s = starter();
    const { dir, id } = await asked(s.start);
    await answer(dir, id, "Not now", "first-mate");
    commit(dir, "docs/b.md");
    await syncDocs(dir, { autoStart: s.start });
    expect(open(dir)).toHaveLength(1);
  });

  test("`hold docs-answer` shows and changes it, and is refused to an agent", async () => {
    const dir = repo();
    const lines: string[] = [];
    const run = (role: string | undefined, ...args: string[]) =>
      runHoldCommand(["docs-answer", ...args], {
        out: (l) => lines.push(l),
        err: (l) => lines.push(l),
        cwd: dir,
        env: {},
        callerRole: async () => role,
      });
    expect(await run(undefined, "sometimes")).toBe(1);
    expect(await run("commander", "publish")).toBe(1);
    expect(await run(undefined, "not-now")).toBe(0);
    expect(await run(undefined)).toBe(0);
    expect(lines.at(-1)).toBe("not-now");
  });

  const words = (dir: string, id: string, text: string) =>
    answerHold(dir, {
      id,
      option: "custom",
      words: text,
      by: "fleet-admiral",
    });

  test("after Publish, a newer answer in words only stops all publishing", async () => {
    const s = starter();
    const { dir, id, c1 } = await asked(s.start);
    await answer(dir, id, "Publish this and later changes");
    await status(dir, id, "published", c1);
    // A failed publish asks; the answer is words only.
    const c2 = commit(dir, "docs/b.md");
    await runAutoPublish(dir, c2, { places: { places: [], skipped: [] } });
    expect(open(dir)).toHaveLength(1);
    await words(dir, open(dir)[0]?.id as string, "No, stop publishing");
    expect(standingAnswer(dir)).toBe("unsettled");
    const c3 = commit(dir, "docs/c.md");
    expect((await syncDocs(dir, { autoStart: s.start })).outcome).toBe("none");
    expect(s.started).toEqual([]);
    expect((await publish(dir, c3)).ok).toBe(false);
    expect(open(dir)).toEqual([]);
    await setStandingAnswer(dir, "publish");
    await syncDocs(dir, { autoStart: s.start });
    expect(s.started).toEqual([c3]);
  });

  test("a first answer in words only does not ask again, and tells the First Mate", async () => {
    const s = starter();
    const { dir, id } = await asked(s.start);
    const done = await words(dir, id, "wait until Friday");
    commit(dir, "docs/b.md");
    expect((await syncDocs(dir, { autoStart: s.start })).outcome).toBe("none");
    expect(open(dir)).toEqual([]);
    expect(s.started).toEqual([]);
    const a = done.hold?.answer;
    const wake = answerWake("x", {
      id,
      prompt: done.hold?.prompt as string,
      option: a?.option as string,
      words: a?.words as string,
      at: a?.at as string,
    });
    expect(wake.line).toContain('"wait until Friday"');
    expect(wake.line).toContain(
      "fleetctl hold docs-answer publish|not-now|ask",
    );
  });

  test("an answer in words only also stops `auto_publish = true`", async () => {
    const s = starter();
    const { dir, id } = await asked(s.start);
    await words(dir, id, "stop");
    appendFileSync(
      join(dir, ".fleet", "ops.toml"),
      "\n[docs]\nauto_publish = true\n",
    );
    commit(dir, "docs/b.md");
    await syncDocs(dir, { autoStart: s.start });
    expect(s.started).toEqual([]);
  });

  const cli = (dir: string, lines: string[], ...args: string[]) =>
    runHoldCommand(args, {
      out: (l) => lines.push(l),
      err: (l) => lines.push(l),
      cwd: dir,
      env: {},
      callerRole: async () => undefined,
      publishDocs: () => ({ log: "stand-in" }),
    });

  test("the First Mate's `hold answer` with the owner's words holds; `answer` without them does not", async () => {
    const s = starter();
    const quoted = await asked(s.start);
    const option = "Publish this and later changes";
    const said = ["--words", "yes, publish it", "--owner-words"];
    await cli(quoted.dir, [], "answer", quoted.id, "--option", option, ...said);
    expect(standingAnswer(quoted.dir)).toBe("publish");
    const own = await asked(s.start);
    const why = ["--words", "recommended, so publishing"];
    await cli(own.dir, [], "answer", own.id, "--option", option, ...why);
    expect(standingAnswer(own.dir)).toBe("ask");
    const bare = await asked(s.start);
    await answer(bare.dir, bare.id, option, "first-mate");
    expect(standingAnswer(bare.dir)).toBe("ask");
  });

  test("`hold docs-answer` off the plan home refuses and names the machine", async () => {
    const dir = repo();
    const lines: string[] = [];
    setPlanHome("other-machine");
    try {
      expect(await cli(dir, lines, "docs-answer", "publish")).toBe(1);
    } finally {
      setPlanHome(undefined);
    }
    expect(lines.join("\n")).toContain("other-machine");
    expect(standingAnswer(dir)).toBe("ask");
  });

  /** A machine that builds and cannot push; `during` happens while it builds. */
  const cannotPush = (during: () => Promise<unknown>) => ({
    places: [
      {
        where: "mac",
        staged: "mac:x",
        docker: async () => ({ ok: true, why: "1" }),
        publish: async () => {
          await during();
          return { code: 3, output: `${PUSH_FAILED_MARK} no credentials` };
        },
      },
    ],
    skipped: [],
  });

  test("a stop during a build pushes nothing, and Publish later starts it", async () => {
    const s = starter();
    const { dir, id, c1 } = await asked(s.start);
    let pushed = 0;
    const push = async () => {
      pushed++;
      return { code: 0, output: "" };
    };
    const places = cannotPush(() => words(dir, id, "stop"));
    const r = await runAutoPublish(dir, c1, { places, pushHere: push });
    expect(r.ok).toBe(false);
    expect(pushed).toBe(0);
    expect(open(dir)).toEqual([]);
    // The answered decision's own publish is guarded the same way.
    await runPublishJob(dir, id, c1, {
      places: cannotPush(async () => {}),
      pushHere: guardedPush(dir, push),
    });
    expect(pushed).toBe(0);
    await setStandingAnswer(dir, "publish");
    await syncDocs(dir, { autoStart: s.start });
    expect(s.started).toEqual([c1]);
  });

  test("a deferred question stops publishing until it is answered", async () => {
    const s = starter();
    const { dir, id, c1 } = await asked(s.start);
    await setStandingAnswer(dir, "publish");
    await deferHold(dir, id, "2099-01-01");
    const c2 = commit(dir, "docs/b.md");
    await syncDocs(dir, { autoStart: s.start });
    expect(s.started).toEqual([]);
    expect((await publish(dir, c2)).ok).toBe(false);
    expect(await cli(dir, [], "publish-docs", id, "--commit", c1)).toBe(1);
    await answer(dir, id, "Publish this and later changes");
    await syncDocs(dir, { autoStart: s.start });
    expect(s.started).toEqual([c2]);
  });

  test("`publish-docs` refuses while the answer is in words only", async () => {
    const s = starter();
    const { dir, id, c1 } = await asked(s.start);
    await words(dir, id, "stop");
    const lines: string[] = [];
    expect(await cli(dir, lines, "publish-docs", id, "--commit", c1)).toBe(1);
    expect(lines.join("\n")).toContain("answered in words");
  });

  test("a publish that fails after a stop opens no new question", async () => {
    const s = starter();
    const { dir, id } = await asked(s.start);
    const c2 = commit(dir, "docs/b.md");
    await runAutoPublish(dir, c2, {
      places: {
        places: [
          {
            where: "pc",
            docker: async () => ({ ok: true, why: "1" }),
            publish: async () => {
              await words(dir, id, "stop");
              return { code: 1, output: "boom" };
            },
          },
        ],
        skipped: [],
      },
    });
    expect(open(dir)).toEqual([]);
  });

  /** Make the open question the shape it had before this task: one yes, which lasted one publish. */
  function oldShape(dir: string) {
    const file = join(dir, ".fleet", "ledger", "plan.json");
    const plan = JSON.parse(readFileSync(file, "utf8"));
    for (const i of plan.items)
      if (i.hold?.source?.startsWith("docs-publish:"))
        i.hold.options = ["Publish the docs update", "Not now"];
    writeFileSync(file, JSON.stringify(plan));
  }

  for (const old of ["Publish the docs update", "Not now"])
    test(`an old-shape "${old}" counts once: the next change asks again`, async () => {
      const s = starter();
      const { dir, id, c1 } = await asked(s.start);
      oldShape(dir);
      await answer(dir, id, old);
      await status(dir, id, "published", c1);
      expect(standingAnswer(dir)).toBe("ask");
      commit(dir, "docs/b.md");
      await syncDocs(dir, { autoStart: s.start });
      expect(open(dir)).toHaveLength(1);
      expect(s.started).toEqual([]);
    });

  test('"Publish this once" asks again at the next change', async () => {
    const s = starter();
    const { dir, id, c1 } = await asked(s.start);
    await answer(dir, id, "Publish this once");
    await status(dir, id, "published", c1);
    commit(dir, "docs/b.md");
    await syncDocs(dir, { autoStart: s.start });
    expect(open(dir)).toHaveLength(1);
    expect(s.started).toEqual([]);
  });

  test("a stop during a build holds back `publish-docs`' own push", async () => {
    const s = starter();
    const { dir, id, c1 } = await asked(s.start);
    let pushed = 0;
    await runHoldCommand(["publish-docs", id, "--commit", c1], {
      out: () => {},
      err: () => {},
      cwd: dir,
      env: {},
      publishDeps: {
        places: cannotPush(() => words(dir, id, "stop")),
        pushHere: async () => {
          pushed++;
          return { code: 0, output: "" };
        },
      },
    });
    expect(pushed).toBe(0);
  });

  test("the owner changes the answer: publish, ask, or not now", async () => {
    const s = starter();
    const { dir, id } = await asked(s.start);
    await answer(dir, id, "Not now");
    const c2 = commit(dir, "docs/b.md");
    await setStandingAnswer(dir, "publish");
    await syncDocs(dir, { autoStart: s.start });
    expect(s.started).toEqual([c2]);
    await publish(dir, c2);
    await setStandingAnswer(dir, "ask");
    commit(dir, "docs/c.md");
    await syncDocs(dir, { autoStart: s.start });
    expect(open(dir)).toHaveLength(1);
    await setStandingAnswer(dir, "not-now");
    expect(open(dir)).toEqual([]);
  });
});
