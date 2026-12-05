// Child program of test/screen-check-render.test.ts (task P10.SS1.SH1.T60): draws this repo's FleetView pages
// with the screen check's host, from a fixed fleet (two fleets: this PC "local" and the Mac "b60-mac"), and
// prints what the pages showed as JSON. Run in its own process: the host gives the mod its "herdr" module,
// which must not replace the test mocks of the other test files run in the same Bun process.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderPages } from "../src/screen-check-render.ts";

const MAC = "b60-mac";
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
  title: `${id} title`,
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

const ok = (j: unknown) => ({ code: 0, stdout: JSON.stringify(j), stderr: "" });
const calls: string[][] = [];
const result = await renderPages({
  modDir: join(import.meta.dir, "..", "mods", "fleet-view"),
  appHome: mkdtempSync(join(tmpdir(), "b60-app-")),
  pageLimitMs: 30000,
  choices: (process.argv[2] ?? "all,local,b60-mac").split(","),
  exec: async (_command, args = []) => {
    const a = args.map(String);
    calls.push(a);
    if (a.includes("screen") && a.includes("fleet")) return ok(fleetJson);
    if (a[0] === "fleet" && a[1] === "ls") return ok(fleets);
    if (a[0] === "spacedock" && (a[1] === "ls" || a[1] === "list"))
      return ok([{ name: "Lantern", path: PC_DOCK }]);
    if (a[0] === "task" && a[1] === "list")
      return ok(plan(PC_TASKS).filter((x) => x.level === "task"));
    if (a[0] === "agent") return ok([]);
    if (a.includes("snapshot")) return ok(snap(PC_TASKS));
    return { code: 0, stdout: "null", stderr: "" };
  },
});
// A page never writes: no call the pages made changed the fleet.
const writes = calls.filter(
  (a) =>
    ["answer", "decide", "hold", "say", "approve", "merge"].includes(
      a[0] ?? "",
    ) && a[1] !== "list",
);
process.stdout.write(JSON.stringify({ ...result, writes }));
process.exit(0);
