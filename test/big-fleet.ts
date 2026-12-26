// A made-up fleet of the size of a real big one (task P30.SS1.SH1.T62): 10 machines, 12 projects, 300 listed agents of which
// 40 run, 2,500 Tasks. For what a draw costs when there is much to draw: 50 ms is all a view has (docs/development.md).

// biome-ignore lint/suspicious/noExplicitAny: rows for the untyped mod
type Any = any;
const PROJECTS = 12;
const AGENTS = 300;
const RUNNING = 40;
const TASKS = 2500;

export const machineNames = [
  "local",
  ...Array.from({ length: 9 }, (_, i) => `box-${i + 1}`),
];
const NAMES =
  "Harbor Lantern Orchard Quarry Meadow Beacon Compass Anvil Lagoon Summit Thicket Ferry".split(
    " ",
  );

export function bigFleet(): { projects: Any[]; terminals: Any[] } {
  const terminals: Any[] = [];
  const projects = Array.from({ length: PROJECTS }, (_, n) => {
    const name = NAMES[n] as string;
    const fleet = machineNames[n % machineNames.length] as string;
    const tasks = Array.from(
      { length: Math.ceil((TASKS - n) / PROJECTS) },
      (_, i) => ({
        id: `P${1 + (i % 9)}.SS1.SH${1 + (i % 7)}.T${i + 1}`,
        level: "task",
        title: `Work ${i + 1} of ${name}`,
        status: ["doing", "review", "todo", "backlog"][i % 4],
      }),
    );
    return {
      name,
      slug: `${fleet}:${name}`,
      fleet,
      local: fleet === "local",
      path: `/w/${name}`,
      agents: [] as Any[],
      tasks,
      planItems: tasks,
      planAt: "2026-12-25T09:00:00Z",
      machines: [],
    };
  });
  for (let i = 0; i < AGENTS; i++) {
    const p = projects[i % PROJECTS] as Any;
    const at = (p.fleet === "local" ? "" : `${p.fleet}/`) + `t${i + 1}`;
    const task = p.tasks[Math.floor(i / PROJECTS)].id;
    const name = `cmd-${task.toLowerCase()}`;
    p.agents.push({
      name,
      address: at,
      task,
      commander: true,
      role: "commander",
      class: "claude-code",
      ...(i >= RUNNING && i % 2
        ? { asleep: true, asleepSince: "2026-12-21T09:00:00Z" }
        : {}),
    });
    if (i < RUNNING)
      terminals.push({
        address: at,
        name,
        state: "live",
        cwd: p.path,
        argv: ["claude"],
        status: i % 3 ? "working" : "idle",
        labels: {
          "fleet.class": "claude-code",
          "fleet.role": "commander",
          "fleet.task": task,
          "fleet.spacedock": p.name,
        },
      });
  }
  return { projects, terminals };
}
