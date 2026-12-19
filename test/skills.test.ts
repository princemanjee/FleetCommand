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
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { validateBearings } from "../src/bearings.ts";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { registerSpacedock } from "../src/fleet-home.ts";
import { type Plan, type PlanItem, planPath } from "../src/plan-store.ts";
import { lintSkillText } from "../src/skills-lint.ts";

setDefaultTimeout(60_000);
const here = dirname(fileURLToPath(import.meta.url));
const skillsDir = join(here, "..", "skills");
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-skills-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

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

describe("bearings schema", () => {
  const fleetHome = join(base, "home");
  const repo = join(base, "repo");
  mkdirSync(repo);
  spawnSync("git", ["init", "-q"], { cwd: repo });
  commission(repo, { fleetHome });

  const task = (n: number, status: PlanItem["status"], priority = "normal") =>
    ({
      id: `P1.SS1.SH1.T${n}`,
      level: "task",
      parent: "P1.SS1.SH1",
      title: `Task ${n}`,
      status,
      desc: "",
      ref: n,
      after: [],
      priority,
    }) as PlanItem;

  test("the document validates, with decisions, in flight, queued and recent", async () => {
    const lvl = (id: string, level: PlanItem["level"], parent: string | null) =>
      ({ id, level, parent, title: id, status: "doing", desc: "" }) as PlanItem;
    const plan: Plan = {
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
        task(1, "doing"),
        task(2, "todo", "low"),
        task(3, "todo", "urgent"),
        task(4, "done"),
      ],
    };
    mkdirSync(join(repo, ".fleet", "ledger"), { recursive: true });
    writeFileSync(planPath(repo), `${JSON.stringify(plan, null, 1)}\n`);
    process.env.FLEET_HOME = fleetHome;
    registerSpacedock({ fleetHome, spacedock: { name: "repo", path: repo } });

    const held = await run(
      "hold",
      "P1.SS1.SH1.T1",
      "--root",
      repo,
      "--prompt",
      "Which store?",
      "--option",
      "sqlite",
      "--option",
      "files",
      "--reasons",
      "one file",
    );
    expect(held.code).toBe(0);

    const r = await run("bearings", "--json");
    expect(r.code).toBe(0);
    const doc = JSON.parse(r.out);
    expect(validateBearings(doc)).toEqual([]);
    expect(doc.decisions[0].holds[0]).toMatchObject({
      recommendation: "sqlite",
      options: ["sqlite", "files"],
      reasons: "one file",
    });
    const w = doc.work[0];
    expect(w.inFlight.map((x: { id: string }) => x.id)).toEqual([
      "P1.SS1.SH1.T1",
    ]);
    expect(w.queued.map((x: { id: string }) => x.id)).toEqual([
      "P1.SS1.SH1.T3",
      "P1.SS1.SH1.T2",
    ]);
    expect(w.recent.map((x: { id: string }) => x.id)).toEqual([
      "P1.SS1.SH1.T4",
    ]);
  });

  test("the schema printed by the command accepts the empty document and rejects bad ones", async () => {
    const s = await run("bearings", "--schema");
    expect(JSON.parse(s.out).required).toEqual(["decisions", "work"]);
    expect(validateBearings({ decisions: [], work: [] })).toEqual([]);
    expect(validateBearings({ decisions: [] })).toContain('$: missing "work"');
    expect(validateBearings({ decisions: {}, work: [], extra: 1 })).toEqual([
      "$.decisions: expected array, got object",
      '$: unexpected "extra"',
    ]);
    const bad = {
      decisions: [
        {
          spacedock: "a",
          path: "b",
          holds: [
            {
              id: "x",
              prompt: "q",
              options: [],
              choices: [{ text: "o", recommended: true, reason: "r" }],
              multi: false,
              recommendation: "o",
              reasons: "r",
              state: "closed",
              gates: { id: "i", title: "t", status: "s" },
            },
          ],
        },
      ],
      work: [],
    };
    expect(validateBearings(bad)).toEqual([
      "$.decisions[0].holds[0].options: needs at least 1 item(s)",
      '$.decisions[0].holds[0].state: must be one of "open", "deferred"',
    ]);
  });
});

describe("skill lint", () => {
  test("every built-in skill passes, with LF and with CRLF line endings", async () => {
    const r = await run("lint", "skills", skillsDir);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.out.split("\n")).toHaveLength(10);
    for (const name of [
      "ahoy",
      "bearings",
      "stow",
      "decisions",
      "adr-verbatim",
      "risky-changes",
      "create-loop",
      "setup-help",
      "file-tree",
      "self-archive",
    ]) {
      const text = readFileSync(join(skillsDir, name, "SKILL.md"), "utf8");
      expect(lintSkillText(text.replace(/\r?\n/g, "\r\n"), name)).toEqual([]);
      if (["ahoy", "bearings", "stow"].includes(name))
        expect(text).toContain("fleetctl");
    }
    for (const name of ["ahoy", "bearings"])
      expect(readFileSync(join(skillsDir, name, "SKILL.md"), "utf8")).toContain(
        "fleetctl bearings --json",
      );
  });

  test("the lint catches bad front matter and missing commands", () => {
    const msgs = (t: string, f = "x") =>
      lintSkillText(t, f).map((p) => p.message);
    expect(msgs("no front matter")).toEqual([
      "front matter must start on the first line with ---",
    ]);
    expect(msgs("---\nname: x\n")).toEqual([
      "front matter is not closed with ---",
    ]);
    expect(msgs("---\nname: y\ndescription: d\n---\nbody")).toEqual([
      'name "y" does not match its folder "x"',
    ]);
    expect(msgs("---\nname: x\n---\nbody")).toEqual([
      "front matter needs a description",
    ]);
    expect(msgs("---\nname: x\ndescription: d\n---\n")).toEqual([
      "the skill has no body",
    ]);
    expect(
      msgs(
        "---\nname: x\ndescription: d\n---\nRun `fleetctl frob` and `fleetctl hold zap`.",
      ),
    ).toEqual([
      "fleetctl frob: no such command",
      "fleetctl hold zap: no such command",
    ]);
    expect(
      msgs(
        "---\nname: x\ndescription: d\n---\nRun `fleetctl lint skills` and `fleetctl bearings --json`.",
      ),
    ).toEqual([]);
  });

  test("a bad file makes the command fail", async () => {
    const dir = join(base, "bad", "x");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), "---\nname: x\n---\nbody\n");
    const r = await run("lint", "skills", join(base, "bad"));
    expect(r.code).toBe(1);
    expect(r.err).toContain("front matter needs a description");
    expect((await run("lint", "skills", join(base, "nope"))).code).toBe(1);
  });
});
