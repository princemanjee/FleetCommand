// Child program of test/fleet-view-t183-projects-plan.test.ts (task P10.SS1.SH1.T183): the Projects page drawn by the
// center view while fleetctl's fleet listing never answers (as `screen fleet --snapshots` took 20 s and more on the
// Mac) and one machine, the ROG, is offline. The fleet home names the plan home ("pc", reached through herdr-core) and
// lists this machine's copies; each plan file is read with `hc file read [--on pc]`. Prints as JSON how long until
// every card showed its plan's count, what the cards said, which programs ran and what a restart drew first.
//   MODE=fresh   nothing saved: the page from the plan files
//   MODE=saved   a saved page in the shared store and plan files that never answer: drawn at once, "as of"
//   MODE=offline the saved copies include the ROG's (offline) and a test container's: one card, the ROG's row offline
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { allText, hostShared, idOf, walk } from "../src/screen-check-host.ts";
import { headlessCx, loadFleetView } from "../src/screen-check-render.ts";

// biome-ignore lint/suspicious/noExplicitAny: the FleetView mod is plain JS
type Mod = any;
const MODE = process.env.MODE ?? "fresh";
const norm = (p: string) => p.replace(/\\/g, "/");
const task = (id: string, status: string, parent = "P1.SS1.SH1") => ({
  id,
  level: "task",
  parent,
  title: `Work ${id}`,
  status,
});
const planOf = (done: number, total: number) =>
  JSON.stringify({
    title: "plan",
    items: [
      {
        id: "P1",
        level: "epic",
        parent: null,
        title: "Phase",
        status: "doing",
      },
      {
        id: "P1.SS1",
        level: "feature",
        parent: "P1",
        title: "Station",
        status: "doing",
      },
      {
        id: "P1.SS1.SH1",
        level: "sprint",
        parent: "P1.SS1",
        title: "Ship one",
        status: "doing",
      },
      ...Array.from({ length: total }, (_, i) =>
        task(`P1.SS1.SH1.T${i + 1}`, i < done ? "done" : "todo"),
      ),
      // A decision kept in the plan is not a Task.
      {
        id: "P1.SS1.SH1.T1.D1",
        level: "task",
        parent: "P1.SS1.SH1",
        title: "a decision",
        status: "todo",
        hold: { state: "open" },
      },
    ],
  });

// This machine's copies (its fleet home's registry) and the plan home's copies (on "pc", through herdr-core).
const HERE = "/mac/code";
const PCDIR = "W:/Code/Github";
const homeProjects: Record<string, [number, number]> = {
  Lantern: [3, 4],
  Orchard: [7, 10],
  Beacon: [0, 2],
};
const localOnly: Record<string, [number, number]> = { Harbor: [5, 5] };
const fleetHome = (() => {
  // lib.js defaultFleetHome for this platform under the host's home().
  const h = norm(homedir());
  if (process.platform === "win32") return `${h}/AppData/Local/FleetCommand`;
  if (process.platform === "darwin")
    return `${h}/Library/Application Support/FleetCommand`;
  return `${h}/.local/share/fleetcommand`;
})();
// MODE=repohome: the fleet home is in the FleetCommand repository under the projects root (as on the PC); the old
// place names only that root, with no plan home and no spacedocks.
const repoHome = `${norm(homedir())}/Documents/GitHub/FleetCommand/.fleet/home`;
const where = MODE === "repohome" ? repoHome : fleetHome;
const files: Record<string, string> = {
  [`${where}/settings.json`]: JSON.stringify({ plan_home_sector: "pc" }),
  [`${where}/spacedocks.json`]: JSON.stringify(
    [...Object.keys(homeProjects), ...Object.keys(localOnly)].map((n) => ({
      name: n,
      path: `${HERE}/${n}`,
    })),
  ),
};
if (MODE === "repohome")
  files[`${fleetHome}/settings.json`] = JSON.stringify({
    projects_root: `${norm(homedir())}/Documents/GitHub`,
  });
// This machine's plan files hold an older count than the plan home's: the home's must win.
for (const n of Object.keys(homeProjects))
  files[`${HERE}/${n}/.fleet/ledger/plan.json`] = planOf(0, 1);
for (const [n, [d, t]] of Object.entries(localOnly))
  files[`${HERE}/${n}/.fleet/ledger/plan.json`] = planOf(d, t);
const remote: Record<string, string> = {};
for (const [n, [d, t]] of Object.entries(homeProjects))
  remote[`${PCDIR}/${n}/.fleet/ledger/plan.json`] = planOf(d, t);

const hcCalls: string[][] = [];
const calls: string[][] = [];
const never = new Promise<never>(() => {});
const ok = (j: unknown) => ({
  code: 0,
  stdout: typeof j === "string" ? j : JSON.stringify(j),
  stderr: "",
});
const fail = (kind: string, message: string) => ({
  code: 3,
  stdout: JSON.stringify({ error: { kind, message } }),
  stderr: "",
});
const saved = MODE === "saved";

const machines = {
  machines: [
    { name: "pc", state: "connected", target: "princ@10.0.0.12" },
    {
      name: "rog",
      state: "unreachable",
      target: "prince@100.1.1.1",
      why: "ssh: connect timed out",
    },
    {
      name: "box-ubuntu",
      state: "connected",
      target: "ssh://fleet@127.0.0.1:2221",
    },
    // Another real machine: it alone holds Quay.
    { name: "mac2", state: "connected", target: "me@10.0.0.20" },
    // A machine still connecting whose fleetctl never answers (the ROG on a core just started): it holds nothing up.
    { name: "slowbox", state: "connecting", target: "me@10.0.0.30" },
  ],
};
const hc = async (args: string[]) => {
  hcCalls.push(args);
  if (args[0] === "machine" && args[1] === "ls") return ok(machines);
  if (args[0] === "file" && args[1] === "read") {
    // The plan files never answer: only the saved page can be drawn.
    if (saved && /\/\.fleet\/ledger\/plan\.json$/.test(norm(args.at(-1) ?? "")))
      return never;
    const on = args.indexOf("--on");
    const path = norm(args[args.length - 1] ?? "");
    if (on > 0) {
      const m = args[on + 1];
      if (m === "rog") return fail("unavailable", "rog is unreachable");
      if (m === "mac2" && path === "/m2/Quay/.fleet/ledger/plan.json")
        return ok(planOf(2, 6));
      if (m !== "pc") return fail("not_found", `no file ${path}`);
      return remote[path] !== undefined
        ? ok(remote[path])
        : fail("not_found", `no file ${path}`);
    }
    return files[path] !== undefined
      ? ok(files[path])
      : fail("not_found", `no file ${path}`);
  }
  return null;
};
// fleetctl: the fleet listing never answers; the plan home's registry and each machine's reports do, at once.
const exec = async (_c: unknown, args: unknown[] = []) => {
  const a = args.map(String);
  calls.push(a);
  const at = a.indexOf("--fleet");
  const fleet = at >= 0 ? a[at + 1] : "local";
  const verb = a.filter(
    (x, i) => !x.startsWith("--") && a[i - 1] !== "--fleet",
  )[0];
  if (fleet === "rog" || fleet === "slowbox") return never; // an offline or stuck machine never answers
  if (verb === "screen") return never;
  if (verb === "fleet") return never;
  if (verb === "spacedock" && fleet === "mac2")
    return ok([{ name: "Quay", path: "/m2/Quay" }]);
  if (verb === "spacedock" && fleet === "pc")
    return ok(
      [...Object.keys(homeProjects), "Lighthouse"].map((n) => ({
        name: n,
        path: `${PCDIR}/${n}`,
      })),
    );
  if (verb === "status") return ok([]);
  // No machine's decisions answer here (about 9 s on the real PC): nothing may wait on them.
  if (verb === "bearings") return never;
  return { code: 0, stdout: "null", stderr: "" };
};
remote[`${PCDIR}/Lighthouse/.fleet/ledger/plan.json`] = planOf(1, 3);

const modDir = join(import.meta.dir, "..", "mods", "fleet-view");
if (saved) {
  const at = "2026-12-20T09:15:00.000Z";
  const row = (name: string, done: number, total: number) => ({
    key: `pc:${PCDIR}/${name}`,
    name,
    machine: "pc",
    state: "idle",
    headline: "Idle: nothing running, nothing held",
    progress: { done, total, pct: Math.round((100 * done) / total) },
    ship: null,
    working: [],
    admiral: [],
    other: [],
    next: null,
    blockedByOthers: 0,
    changedAt: at,
    copies: [],
    machines: [{ machine: "pc", hosted: false, reach: "in", why: "" }],
  });
  hostShared.set("mp.projectsLast", {
    v: 1,
    at,
    home: "pc",
    copies: [{ name: "Lantern", fleet: "pc", path: `${PCDIR}/Lantern` }],
    rows: [row("Lantern", 3, 4), row("Orchard", 7, 10)],
  });
}
// MODE=offline: the last start also saw a copy of Lantern on the ROG and a test container's; the ROG is offline now.
if (MODE === "offline")
  hostShared.set("mp.projectsLast", {
    v: 1,
    at: "2026-12-20T09:15:00.000Z",
    home: "pc",
    copies: [
      { name: "Lantern", fleet: "rog", path: "D:/Work/Lantern" },
      { name: "Lantern", fleet: "box-ubuntu", path: "/srv/work/Lantern" },
    ],
    rows: [],
  });
// This is the owner's own window, whose app home is never in a temporary folder: one that were would read no guessed
// fleet home (task P36.SS12.SH1.T2). A made-up folder nothing can create, so the mod's writes under it come to nothing.
const appHome = ["", "Users", "nobody", "t183-app"].join("/");
const { m } = await loadFleetView({
  modDir,
  appHome,
  exec,
  hcProgram: null,
  hc,
  readTextFile: async (p: string) => {
    if (files[norm(p)] !== undefined) return files[norm(p)] ?? null;
    // No fleet home of this machine's, old or in a repository, is ever read.
    if (/\/fleetcommand\/(\.fleet\/home\/)?[^/]+\.json$/i.test(norm(p)))
      return null;
    try {
      return readFileSync(p, "utf8");
    } catch {
      return null;
    }
  },
});
const pv: Mod = await import(
  pathToFileURL(join(modDir, "projectsview.js")).href
);
const h = headlessCx();
const ws: Mod = new m.ws.Workspace();
ws.contentW = () => 1400;
try {
  ws.init(h.cx);
} catch {}
h.markBackground();

const draw = () => {
  const computes = pv.computeCount();
  const t0 = performance.now();
  const tree = ws.render(h.cx);
  const ms = performance.now() - t0;
  return {
    text: allText(tree),
    ids: walk(tree)
      .map(idOf)
      .filter((s) => s.startsWith("mp-pj")),
    computes: pv.computeCount() - computes,
    ms,
  };
};

hostShared.set("mp.view", { kind: "projects-page" });
const t0 = Date.now();
const first = draw();
const want = saved
  ? ["Lantern", "Orchard"]
  : ["Lantern", "Orchard", "Beacon", "Harbor", "Lighthouse", "Quay"];
const counted = (text: string[]) => {
  const all = text.join("\n");
  return (
    want.every((n) => all.includes(n)) &&
    !all.includes("counting…") &&
    !all.includes("Reading its plan")
  );
};
let d = first;
let at = -1;
for (let i = 0; i < 100; i++) {
  if (counted(d.text) && (saved || d.text.join("\n").includes("Lighthouse"))) {
    at = Date.now() - t0;
    break;
  }
  await h.settle(30);
  d = draw();
}
// Let each machine's reports come in, then draw again.
for (let i = 0; i < 20; i++) {
  await h.settle(50);
  d = draw();
}
process.stdout.write(
  JSON.stringify({
    first,
    countedAfterMs: at,
    last: d,
    redraws: Array.from({ length: 5 }, () => draw()),
    calls: calls.map((a) => a.join(" ")),
    hcCalls: hcCalls.map((a) => a.join(" ")),
    saved: hostShared.get("mp.projectsLast") ?? null,
  }),
);
process.exit(0);
