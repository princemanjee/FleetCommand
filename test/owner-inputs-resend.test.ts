// Task P10.SS1.SH1.T234: an owner input the window sends again (it was killed before it heard the answer, or the
// first try failed) reaches its reader once. `say --input` and `answer --input` know the input by its id; the same
// words under a new id (the owner sent them twice) are two messages.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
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
import { commission } from "../src/commission.ts";
import { addHold, runAnswerCommand } from "../src/hold.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { runMailboxCommand, SAY_KIND } from "../src/mailbox.ts";
import { type Plan, planPath, readPlan } from "../src/plan-store.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-owner-resend-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const T = "P1.SS1.SH1.T2";

let n = 0;
function setup(): string {
  n++;
  const root = join(base, `repo${n}`);
  mkdirSync(root);
  spawnSync("git", ["init", "-q", "-b", "main", root]);
  commission(root, { fleetHome: join(base, `home${n}`) });
  const lvl = (
    id: string,
    level: "epic" | "feature" | "sprint",
    parent: string | null,
  ) => ({ id, level, parent, title: id, status: "doing" as const, desc: "" });
  const plan = {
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
      {
        id: T,
        level: "task",
        parent: "P1.SS1.SH1",
        title: "x",
        status: "blocked",
        desc: "",
        ref: 1,
        after: [],
        priority: "high",
      },
    ],
  };
  writeFileSync(planPath(root), `${JSON.stringify(plan, null, 1)}\n`);
  return root;
}
const io = () => {
  const out: string[] = [];
  return {
    out,
    o: {
      out: (l: string) => out.push(l),
      err: (l: string) => out.push(`ERR ${l}`),
    },
  };
};

describe("say --input", () => {
  test("the same input sent twice is one message; the same words as a new input are a second", async () => {
    const root = setup();
    const said = async (input: string) => {
      const { o } = io();
      return runMailboxCommand(
        "say",
        [
          "first-mate",
          "keep this",
          "--from",
          "ty",
          "--root",
          root,
          "--input",
          input,
        ],
        o,
      );
    };
    expect(await said("oi-1")).toBe(0);
    expect(await said("oi-1")).toBe(0);
    expect(await said("oi-2")).toBe(0);
    const says = readLedger(ledgerPath(root)).records.filter(
      (r) => r.kind === SAY_KIND,
    );
    expect(says.map((r) => r.data?.input)).toEqual(["oi-1", "oi-2"]);
  });
});

describe("answer --input", () => {
  test("a decision answered by this input already is answered, not refused; another input is refused", async () => {
    const root = setup();
    const { plan: next, item } = addHold(readPlan(root) as Plan, {
      origin: T,
      prompt: "Which?",
      options: [
        { text: "One", recommended: true, reason: "a" },
        { text: "Two", recommended: false, reason: "b" },
      ],
      reasons: "r",
    });
    writeFileSync(planPath(root), `${JSON.stringify(next, null, 1)}\n`);
    const answer = async (input: string) => {
      const { out, o } = io();
      const code = await runAnswerCommand(
        [
          item.id,
          "--option",
          "2",
          "--words",
          "Two, my words",
          "--by",
          "fleet-admiral",
          "--root",
          root,
          "--input",
          input,
        ],
        { ...o, home: base },
      );
      return { code, out };
    };
    expect((await answer("oi-9")).code).toBe(0);
    const again = await answer("oi-9");
    expect(again.code).toBe(0);
    expect(again.out.join("\n")).toContain("already, by input oi-9");
    expect((await answer("oi-10")).code).not.toBe(0);
    const hold = readPlan(root)?.items.find((i) => i.id === item.id)?.hold;
    expect(hold?.answer?.input).toBe("oi-9");
    expect(hold?.answer?.words).toBe("Two, my words");
  });
});
