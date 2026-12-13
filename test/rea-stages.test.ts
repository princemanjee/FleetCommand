// Plan task P9.SS1.SH3.T7: a REA worker runs seven stages in order (analysis, plan,
// grill-with-docs, to-spec, to-tickets, implement, retro), each written to a file and visible
// in its reports. The skills come from the mattpocock-skills plugin; a machine without them
// is named by doctor and install, and the worker says so in a blocked report.
import { afterAll, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BRIEF_TEMPLATES, REA_STAGES, renderBrief } from "../src/brief.ts";
import { parseCharter } from "../src/charter.ts";
import type { Plan } from "../src/plan-store.ts";
import {
  reaLines,
  reaSkillLines,
  reaSkillStatus,
  REA_SKILLS_PLUGIN,
  type ReaStatus,
} from "../src/rea.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-rea-stages-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const ID = "P1.SS1.SH1.T1";
const plan = {
  title: "p",
  project: "T",
  labels: {
    epic: "Planet",
    feature: "Space Station",
    sprint: "Ship",
    task: "Task",
    item: "Target",
  },
  items: [
    {
      id: "P1",
      level: "epic",
      title: "E",
      parent: null,
      status: "backlog",
      desc: "",
    },
    {
      id: ID,
      level: "task",
      title: "Study",
      parent: "P1",
      status: "backlog",
      desc: "words",
      kind: "rea",
      after: [],
    },
  ],
} as unknown as Plan;
const text = () =>
  renderBrief({
    kind: "build",
    plan,
    item: plan.items[1] as never,
    charter: parseCharter("schema_version = 1\n"),
  });

test("the seven stages are named in order, with their skills", () => {
  expect(REA_STAGES.map((s) => s.skill)).toEqual([
    null,
    null,
    "grill-with-docs",
    "to-spec",
    "to-tickets",
    "implement",
    "retro",
  ]);
  expect(REA_STAGES).toHaveLength(7);
});

test("a REA brief lists all seven stages, each with its file, in order", () => {
  const t = text();
  let at = -1;
  for (const s of REA_STAGES) {
    const i = t.indexOf(`.scratch/assimilations/${ID.toLowerCase()}/${s.file}`);
    expect(i).toBeGreaterThan(at);
    at = i;
  }
  for (const w of [
    "grill-with-docs",
    "to-spec",
    "to-tickets",
    "implement",
    "retro",
  ])
    expect(t).toContain(w);
  expect(t).toContain("needs-decision");
  expect(t).toMatch(/blocked/);
  expect(t).toMatch(/real defect/i);
  expect(t).not.toMatch(/change no code/i);
});

test("an ordinary brief has no stages", () => {
  const t = renderBrief({
    kind: "build",
    plan: {
      ...plan,
      items: [plan.items[0], { ...(plan.items[1] as object), kind: undefined }],
    } as never,
    item: { ...(plan.items[1] as object), kind: undefined } as never,
    charter: parseCharter("schema_version = 1\n"),
  });
  expect(t).not.toContain("grill-with-docs");
  expect(t).toContain(BRIEF_TEMPLATES.done.build[0]);
});

function plugin(skills: string[]): string {
  const home = join(base, `h${Math.random().toString(36).slice(2)}`);
  for (const s of skills) {
    const d = join(
      home,
      "plugins/cache/claude-plugins-official",
      REA_SKILLS_PLUGIN,
      "1.3.1/skills/engineering",
      s,
    );
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, "SKILL.md"), "---\nname: x\n---\n");
  }
  mkdirSync(home, { recursive: true });
  return home;
}
const ALL = ["grill-with-docs", "to-spec", "to-tickets", "implement", "retro"];

test("skills present: nothing missing", () => {
  const s = reaSkillStatus(plugin(ALL));
  expect(s.missing).toEqual([]);
  expect(reaSkillLines(s)).toEqual([]);
});

test("skills missing: the plugin and each missing skill are named", () => {
  const s = reaSkillStatus(plugin(["to-spec", "retro"]));
  expect(s.missing).toEqual(["grill-with-docs", "to-tickets", "implement"]);
  const l = reaSkillLines(s).join("\n");
  expect(l).toContain(REA_SKILLS_PLUGIN);
  expect(l).toContain("grill-with-docs");
  expect(l).not.toContain("to-spec");
});

test("doctor's REA lines include the missing skills", () => {
  const st = {
    pinned: "6.5.0",
    installed: "6.5.0",
    mcp: "answers",
    node: "v24.11.0",
    npm: "10",
    problems: [],
    programs: [],
    skills: reaSkillStatus(plugin([])),
    tool: null,
  } as unknown as ReaStatus;
  expect(reaLines(st).join("\n")).toContain(REA_SKILLS_PLUGIN);
});
