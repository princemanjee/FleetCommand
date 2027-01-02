// Task P32.SS1.SH2.T51: one count of agents, in the same words on every page. The owner's window (1 Jan 2027) said "3 working,
// of 15 running" on the Dashboard and "14 running" on the Agents page: finished and waiting agents were called running.
import { afterAll, describe, expect, it } from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { allText } from "../src/screen-check-host.ts";
import { UNDER } from "../src/window-check.ts";
import {
  resetSharedStore,
  setRecordElements,
  setTerminalsList,
  sharedStore,
} from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
type Any = any;
const load = (file: string): Promise<Any> =>
  import(
    pathToFileURL(join(import.meta.dir, "..", "mods", "fleet-view", file)).href
  );
const status = await load("status.js");
const dash = await load("dashboard.js");
const agentsview = await load("agentsview.js");
const side = await load("sidebar.js");
const G = globalThis as Any;
const theme = new Proxy({}, { get: () => "#888888" });

const LINE = "3 working · 2 waiting for orders · 10 finished · 8 asleep";
// In an order that is not the one they are shown in.
const KINDS = [
  ...Array<string>(10).fill("finished"),
  ...Array<string>(2).fill("waiting"),
  ...Array<string>(3).fill("working"),
];
const NAMES = KINDS.map((k, i) => `cmd-${k}-${i}`);

const terminals = KINDS.map((k, i) => ({
  address: `t${i}`,
  name: NAMES[i],
  state: "live",
  status: k === "working" ? "working" : "idle",
  argv: ["claude"],
  cwd: "/w",
  labels: {
    "fleet.class": "claude-code",
    "fleet.role": "commander",
    "fleet.task": `T${i}`,
    "fleet.spacedock": "Harbor",
    "fleet.model": "sonnet",
  },
}));
const project = {
  name: "Harbor",
  slug: "local:Harbor",
  fleet: "local",
  local: true,
  machines: [],
  tasks: KINDS.map((k, i) => ({
    id: `T${i}`,
    title: `task ${i}`,
    status: k === "finished" ? "review" : "doing",
  })),
  agents: [
    ...KINDS.map((_, i) => ({
      name: NAMES[i],
      address: `t${i}`,
      task: `T${i}`,
      commander: true,
      role: "commander",
      class: "claude-code",
    })),
    // Eight asleep, and one whose Task is done: that one is over, not asleep.
    ...Array.from({ length: 9 }, (_, i) => ({
      name: `cmd-asleep-${i}`,
      address: `t9${i}`,
      task: `A${i}`,
      commander: true,
      role: "commander",
      class: "claude-code",
      asleep: true,
      asleepSince: "2026-12-28T10:00:00Z",
    })),
  ],
};
project.tasks.push({ id: "A8", title: "over", status: "done" });

async function show() {
  setRecordElements(true);
  setTerminalsList(terminals);
  await Bun.sleep(1); // the window's lists are read once per turn
  G.__fvLastAll.list = [project];
  sharedStore.set("mp.project", project.slug);
}
afterAll(() => {
  setRecordElements(false);
  setTerminalsList([]);
  G.__fvLastAll.list = [];
  resetSharedStore();
});

const said = (e: unknown) => allText(e as Any);
const ws = () => ({ width: 1300, navMark: (el: unknown) => el }) as Any;
const explorer = (sec: string, open = false) =>
  Object.assign(new side.Sidebar(), {
    projects: [project],
    q: "",
    openNodes: {},
    expanded: new Set([project.slug]),
    isOpen: (k: string) => open || /\/agents$/.test(k),
  }).build(theme, {}, sec);

describe("P32.SS1.SH2.T51: one count, one set of words", () => {
  it("the Agents page's heading, the Dashboard's tile and the status bar say the same line", async () => {
    await show();
    const heading = said(agentsview.agentsTab(ws(), theme, project));
    const bar = Object.assign(new status.Status(), {
      machines: [],
      machinesRead: true,
      projects: [project],
      stats: {},
      history: {},
      local: { cpu: [], ram: [], disk: [] },
    });
    const items = bar.items({ dim: "", accent: "" });
    const fleet = items.find((i: Any) => i.id === "fleet");
    const tile = dash.agentsSub([project]);
    expect(heading).toContain("Agents in Harbor");
    expect(heading).toContain(LINE);
    expect(tile).toBe(LINE);
    expect(fleet.text).toBe(LINE);
    expect(items.find((i: Any) => i.id === "wait").text).toBe(
      "2 waiting for orders",
    );
    for (const text of [heading.join("|"), tile, fleet.text, fleet.tip])
      expect(text).not.toContain("running");
  });

  it("the Agents page lists the working ones first and folds the finished and the asleep ones", async () => {
    await show();
    const page = ws();
    const shut = said(agentsview.agentsTab(page, theme, project));
    const listed = shut.filter((w) => NAMES.includes(w));
    expect(listed.map((n) => n.split("-")[1])).toEqual([
      "working",
      "working",
      "working",
      "waiting",
      "waiting",
    ]);
    expect(shut.join("|")).toContain("Finished|10");
    expect(shut.join("|")).toContain("Asleep|8");
    page.agFinished = true;
    const open = said(agentsview.agentsTab(page, theme, project));
    expect(open.filter((w) => NAMES.includes(w))).toHaveLength(15);
  });

  it("the side list counts the working ones beside the project and folds the finished ones", async () => {
    await show();
    const tree = explorer("agents");
    const group = tree.rows.find((r: Any) => r.label === "Harbor" && r.group);
    expect(group.right.count).toBe(3);
    expect(tree.note).toBe("3 working");
    const under = tree.rows
      .filter((r: Any) => r.parent === group.key)
      .map((r: Any) => r.label.split("-")[1]);
    expect(under).toEqual([
      "working",
      "working",
      "working",
      "waiting",
      "waiting",
    ]);
    const keys = tree.rows.filter((r: Any) => r.group).map((r: Any) => r.label);
    expect(keys.slice(-2)).toEqual(["Finished", "Asleep"]);
    expect(
      tree.rows.find((r: Any) => r.key === "agp:*finished").right.count,
    ).toBe(10);
    const projects = explorer("projects");
    const agents = projects.rows.find(
      (r: Any) => r.key === `p:${project.slug}/agents`,
    );
    expect(agents.right.count).toBe(3);
    expect(
      projects.rows.find((r: Any) => r.key.endsWith("/agents/finished")).right
        .count,
    ).toBe(10);
  });

  it("the side list beside Agents counts every machine's copy, as the Agents page's heading does", async () => {
    // One more agent at work, in the second machine's copy of the same project.
    const name = "cmd-away-1";
    const other = {
      ...project,
      slug: "pc:Harbor",
      fleet: "pc",
      local: false,
      machines: ["pc"],
      tasks: [{ id: "T50", title: "task 50", status: "doing" }],
      agents: [
        {
          name,
          address: "pc/t50",
          task: "T50",
          commander: true,
          role: "commander",
          class: "claude-code",
        },
      ],
    };
    await show();
    setTerminalsList([
      ...terminals,
      {
        ...terminals[0],
        address: "pc/t50",
        name,
        status: "working",
        labels: { ...terminals[0]?.labels, "fleet.task": "T50" },
      },
    ]);
    await Bun.sleep(1);
    G.__fvLastAll.list = [project, other];
    const heading = agentsview.projectAgents(ws(), project).counts.working;
    expect(heading).toBe(4);
    const tree = Object.assign(new side.Sidebar(), {
      projects: [project, other],
      q: "",
      openNodes: {},
      expanded: new Set([project.slug, other.slug]),
      isOpen: (k: string) => /\/agents$/.test(k),
    }).build(theme, {}, "projects");
    for (const slug of [project.slug, other.slug]) {
      const key = `p:${slug}/agents`;
      expect(tree.rows.find((r: Any) => r.key === key).right.count).toBe(4);
      const names = tree.rows
        .filter((r: Any) => r.parent === key)
        .map((r: Any) => r.label);
      expect(names).toContain(name);
    }
    expect(new Set(tree.rows.map((r: Any) => r.key)).size).toBe(
      tree.rows.length,
    );
  });

  it("the window check expects the working ones beside a project in the list of agents", () => {
    // The list of Agents: Templates and Agents: Limits is the one tested above, whose number is the working ones.
    for (const name of ["Shop", "Docs", "Site"])
      expect(UNDER[`sidebar:sample-${name.toLowerCase()}`]).toBe(
        `working${name}`,
      );
  });

  it("each chip shows the model the terminal records, and no question mark", async () => {
    await show();
    const page = said(agentsview.agentsTab(ws(), theme, project));
    const at = page.indexOf("cmd-working-12");
    expect(page.slice(at, at + 6)).toContain("Sonnet");
    expect(page.join("|")).not.toMatch(/model unknown|\|\?\||default model/);
  });
});
