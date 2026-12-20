// The fixed fleet the screen check tests draw FleetView from (task P10.SS1.SH1.T60): two fleets, this PC "local"
// with the spacedock Lantern and the Mac "b60-mac" with Orchard, their holds and plans, and the fleetctl answers
// the pages read. Shared by test/screen-check-render-child.ts and test/dashboard-draws-child.ts (P4.SS1.SH1.T13).
import { tmpdir } from "node:os";
import { join } from "node:path";

export const MAC = "b60-mac";
const PC_DOCK = join(tmpdir(), "b60-pc", "Lantern");
const MAC_DOCK = "/b60/mac/Orchard";
const item = (
  id: string,
  level: string,
  parent: string | null,
  extra = {},
) => ({
  id,
  level,
  parent,
  // Outward work: a blocked task with only the fixed options is listed only then (task P10.SS1.SH1.T74).
  title: `Release ${id}`,
  status: "doing",
  desc: "",
  ...extra,
});
const plan = (tasks: Record<string, string>) => [
  item("P1", "epic", null),
  item("P1.SS1", "feature", "P1"),
  item("P1.SS1.SH1", "sprint", "P1.SS1"),
  ...Object.entries(tasks).map(([id, status]) =>
    item(id, "task", "P1.SS1.SH1", { status }),
  ),
];
const snap = (tasks: Record<string, string>) => ({
  plan: plan(tasks),
  show: {},
  agents: [],
  ships: [],
  berths: [],
  holds: [],
  health: null,
  reservations: [],
});
const hold = (id: string, state: string, extra = {}) => ({
  id,
  prompt: `${id}?`,
  options: ["Yes", "No"],
  reasons: "",
  state,
  ...extra,
});
const PC_TASKS = {
  "P1.SS1.SH1.T1": "blocked",
  "P1.SS1.SH1.T2": "blocked",
  "P1.SS1.SH1.T4": "review",
  "P1.SS1.SH1.T5": "doing",
};
const MAC_TASKS = {
  "P1.SS1.SH1.T1": "blocked",
  "P1.SS1.SH1.T4": "review",
  "P1.SS1.SH1.T5": "doing",
};
const fleets = {
  fleets: [
    { name: "local", local: true, reachable: true, compatible: true },
    { name: MAC, local: false, reachable: true, compatible: true },
  ],
  unreachable: [],
};
const group = (fleet: string, name: string, path: string, open: string) => ({
  fleet,
  ok: true,
  err: "",
  spacedocks: [{ name, path }],
  agents: [],
  bearings: {
    decisions: [
      {
        spacedock: name,
        path,
        holds: [
          hold(open, "open"),
          hold(`${open}9`, "deferred", { until: "2026-12-31" }),
        ],
      },
    ],
    answered: [
      {
        spacedock: name,
        path,
        holds: [hold(`${open}8`, "answered", { option: "Yes" })],
      },
    ],
    work: [],
  },
});
const fleetJson = {
  fleets,
  groups: [
    group("local", "Lantern", PC_DOCK, "P9.D1"),
    group(MAC, "Orchard", MAC_DOCK, "P8.D1"),
  ],
  snapshots: {
    local: { [PC_DOCK]: snap(PC_TASKS) },
    [MAC]: { [MAC_DOCK]: snap(MAC_TASKS) },
  },
  terminals: [],
};

export const ok = (j: unknown) => ({
  code: 0,
  stdout: JSON.stringify(j),
  stderr: "",
});

/** The fixture's fleetctl: every call is recorded in `calls`; reads get the fixed fleet's answers. */
export function fixtureExec(calls: string[][]) {
  return async (_command: unknown, args: unknown[] = []) => {
    const a = args.map(String);
    calls.push(a);
    if (a.includes("screen") && a.includes("fleet")) return ok(fleetJson);
    if (a[0] === "fleet" && a[1] === "ls") return ok(fleets);
    if (a[0] === "spacedock" && (a[1] === "ls" || a[1] === "list"))
      return ok([{ name: "Lantern", path: PC_DOCK }]);
    if (a[0] === "task" && a[1] === "list")
      return ok(plan(PC_TASKS).filter((x) => x.level === "task"));
    if (a[0] === "agent") return ok([]);
    // `fleetctl [--fleet <f>] status --json` (the Projects page, P4.SS1.SH1.T16): no reports on file.
    const verb = a.filter(
      (x, i) => !x.startsWith("--") && a[i - 1] !== "--fleet",
    )[0];
    if (verb === "status") return ok([]);
    // `fleetctl [--fleet <f>] bearings --json` (the Projects page, P10.SS1.SH1.T183): that fleet's decisions.
    if (verb === "bearings") {
      const at = a.indexOf("--fleet");
      const fleet = at >= 0 ? a[at + 1] : "local";
      return ok(fleetJson.groups.find((g) => g.fleet === fleet)?.bearings);
    }
    if (a.includes("snapshot")) return ok(snap(PC_TASKS));
    return { code: 0, stdout: "null", stderr: "" };
  };
}
