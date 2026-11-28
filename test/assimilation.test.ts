// P8.SS1.SH1.T63: the Assimilation model and `fleetctl assimilation ...`. An Assimilation is a Planet in
// the target project's plan: Ship 1 holds one Scan (a REA Task) per Species, Ship 2 the grilling, spec
// and tickets Task, Ship 3 the build Tasks, waiting for the owner's Build. A fake dispatch stands in
// for the worker start; nothing here reaches a real Sector.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import "./herdr-mod-mock.ts";
import {
  addTickets,
  findingsPath,
  locate,
  nextModel,
  parseSpecies,
  pickSector,
  setGrillingRounds,
  specPath,
  speciesName,
} from "../src/assimilation.ts";
import {
  type AssimilationIo,
  runAssimilationCommand,
} from "../src/assimilation-cli.ts";
import { renderBrief } from "../src/brief.ts";
import { parseCharter } from "../src/charter.ts";
import { commission } from "../src/commission.ts";
import { appendEvent } from "../src/ledger.ts";
import { type PlanItem, readPlan } from "../src/plan-store.ts";
import { REPORT_KIND, report } from "../src/report.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-t63-")));
process.env.FLEET_HOME = join(base, "home");
afterAll(() => rmSync(base, { recursive: true, force: true }));

const git = (cwd: string, ...a: string[]) => {
  const r = spawnSync("git", a, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
  return r.stdout;
};
function makeRepo(name: string): string {
  const repo = join(base, name);
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(
    repo,
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@x.invalid",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "i",
  );
  commission(repo);
  return repo;
}
const repo = makeRepo("notes-app");
const projects = join(base, "Github");
mkdirSync(projects);

interface Run {
  code: number;
  out: string[];
  err: string[];
  json: () => any;
  dispatched: { task: string; root: string; model?: string }[];
}
async function run(
  args: string[],
  more: Partial<AssimilationIo> = {},
): Promise<Run> {
  const out: string[] = [];
  const err: string[] = [];
  const dispatched: Run["dispatched"] = [];
  const code = await runAssimilationCommand(args, {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    here: "pc",
    sectors: async () => ["pc", "mac"],
    dispatch: async (task, root, model) => {
      dispatched.push({ task, root, model });
      return { ok: true, message: "started" };
    },
    projectsFolder: projects,
    ...more,
  });
  return { code, out, err, json: () => JSON.parse(out.join("\n")), dispatched };
}

const plan = (root = repo) => readPlan(root)?.items ?? [];
const item = (id: string, root = repo) =>
  plan(root).find((i) => i.id === id) as PlanItem;

test("parsing a Species and naming it", () => {
  expect(parseSpecies("C:\\Apps\\Notes.exe@pc")).toEqual({
    path: "C:\\Apps\\Notes.exe",
    sector: "pc",
  });
  expect(parseSpecies("/Applications/Notes.app@mac").sector).toBe("mac");
  expect(() => parseSpecies("/no/sector")).toThrow("<program path>@<sector>");
  expect(speciesName("/Applications/Notes.app", [])).toBe("notes");
  expect(speciesName("C:\\Apps\\Notes.exe", ["notes"])).toBe("notes-2");
});

test("new makes the Planet with three Ships, a Scan per Species, and starts the Scans on this Sector", async () => {
  const r = await run([
    "new",
    "--species",
    "C:\\Apps\\Notes.exe@pc",
    "--species",
    "/Applications/Notes.app@mac",
    "--understand",
    "How notes sync between devices",
    "--outcome",
    "Our app syncs notes the same way",
    "--project",
    "notes-app",
    "--json",
  ]);
  expect(r.err.join("\n")).toContain("the Scan runs on mac");
  expect(r.code).toBe(0);
  const j = r.json();
  expect(j.id).toBe("how-notes-sync-between-devices");
  expect(j.stage).toBe("Scanning");
  expect(j.species.map((s: any) => [s.name, s.sector, s.scan.state])).toEqual([
    ["notes", "pc", "waiting"],
    ["notes-2", "mac", "waiting"],
  ]);
  // Only the Scan on this Sector is started here.
  expect(r.dispatched).toEqual([
    { task: j.species[0].scan.task, root: repo, model: undefined },
  ]);

  const a = locate(j.id).record;
  const planet = item(a.planet);
  expect(planet.level).toBe("epic");
  expect(planet.title).toBe("Assimilation: How notes sync between devices");
  const ships = plan().filter((i) => i.parent === a.station);
  expect(ships.map((s) => [s.level, s.title])).toEqual([
    ["sprint", "Scans"],
    ["sprint", "Grilling, spec and tickets"],
    ["sprint", "Build"],
  ]);
  const scan = item(a.species[0]?.task as string);
  expect(scan.kind).toBe("rea");
  expect(scan.program).toBe("C:\\Apps\\Notes.exe");
  expect(scan.machine).toBe("pc");
  expect(scan.feature).toBe("How notes sync between devices");
  expect(scan.findings).toBe(
    "docs/assimilations/how-notes-sync-between-devices/findings-notes.md",
  );
  const grill = item(a.grillTask as string);
  expect(grill.after).toEqual(a.species.map((s) => s.task));
  const build = item(a.ships.build as string);
  expect(build.status).toBe("blocked");
  expect(build.blocked_reason).toContain("fleetctl assimilation build");
});

test("list and show print exactly the contract's keys", async () => {
  const l = await run(["list", "--json"]);
  expect(l.code).toBe(0);
  const list = l.json();
  expect(Array.isArray(list)).toBe(true);
  const first = list[0];
  expect(Object.keys(first)).toEqual([
    "id",
    "title",
    "project",
    "stage",
    "species",
    "updated",
  ]);
  expect(Object.keys(first.species[0])).toEqual([
    "name",
    "path",
    "sector",
    "scan",
  ]);
  expect(Object.keys(first.species[0].scan)).toEqual(["task", "state"]);
  const s = (await run(["show", first.id, "--json"])).json();
  expect(Object.keys(s)).toEqual([
    "id",
    "title",
    "project",
    "stage",
    "species",
    "updated",
    "understand",
    "outcome",
    "findings",
    "grilling",
    "spec",
    "tickets",
    "paused",
  ]);
  expect(s.grilling).toEqual({ rounds: [] });
  expect(s.spec).toBeNull();
  expect(s.tickets).toEqual([]);
  expect(s.paused).toEqual([]);
  expect((await run(["show", "nope"])).code).toBe(1);
});

test("a failed Scan pauses only itself, with the three choices", async () => {
  const id = "how-notes-sync-between-devices";
  const a = locate(id).record;
  const [one, two] = a.species;
  await appendEvent(repo, {
    kind: REPORT_KIND,
    actor: `cmd-${two?.task}`,
    data: { state: "failed", line: "I will not study this program" },
  });
  const s = (await run(["show", id, "--json"])).json();
  expect(s.stage).toBe("Scanning");
  expect(s.species.map((x: any) => x.scan.state)).toEqual([
    "waiting",
    "paused",
  ]);
  expect(s.paused).toEqual([
    {
      species: "notes-2",
      reason: "I will not study this program",
      choices: [
        { key: "continue", label: "Continue without it" },
        { key: "retry", label: "Retry on another model" },
        { key: "drop", label: "Drop the Species" },
      ],
    },
  ]);
  // A retry on this Sector runs it again on the next model.
  expect(one?.sector).toBe("pc");
  const retryHere = await run(["scan-choice", id, "notes", "retry"]);
  expect(retryHere.code).toBe(1);
  expect(retryHere.err.join(" ")).toContain("not paused");
  const retry = await run(["scan-choice", id, "notes-2", "retry"]);
  expect(retry.code).toBe(0);
  expect(retry.out.join(" ")).toContain("on opus");
  expect(retry.err.join(" ")).toContain("--model opus");
  const after = (await run(["show", id, "--json"])).json();
  expect(after.paused).toEqual([]);
  expect(item(two?.task as string).status).toBe("todo");
});

test("continue goes on without the Scan; drop takes the Species away", async () => {
  const r = await run([
    "new",
    "--species",
    "/bin/a@pc",
    "--species",
    "/bin/b@pc",
    "--species",
    "/bin/c@pc",
    "--understand",
    "How the three tools share a cache",
    "--outcome",
    "One cache",
    "--project",
    "notes-app",
    "--json",
  ]);
  const id = r.json().id as string;
  const a = locate(id).record;
  const bTask = a.species[1]?.task as string;
  const cTask = a.species[2]?.task as string;
  const cont = await run(["scan-choice", id, "b", "continue"]);
  expect(cont.code).toBe(0);
  const drop = await run(["scan-choice", id, "c", "drop"]);
  expect(drop.code).toBe(0);
  const s = (await run(["show", id, "--json"])).json();
  expect(s.species.map((x: any) => [x.name, x.scan.state])).toEqual([
    ["a", "waiting"],
    ["b", "skipped"],
  ]);
  expect(item(a.grillTask as string).after).toEqual([
    a.species[0]?.task as string,
  ]);
  expect(item(bTask).status).toBe("blocked");
  expect(item(cTask).blocked_reason).toBe("the owner dropped the Species");
  expect((await run(["scan-choice", id, "c", "drop"])).code).toBe(1);
  expect((await run(["scan-choice", id, "a", "maybe"])).code).toBe(1);
});

test("the stages run Scanning, Grilling, Spec, Tickets, Awaiting build, Building; stop stops it", async () => {
  const r = await run([
    "new",
    "--species",
    "/bin/tool@pc",
    "--understand",
    "How tool renders",
    "--outcome",
    "Render the same way",
    "--project",
    "notes-app",
    "--json",
  ]);
  const id = r.json().id as string;
  const stage = async () => (await run(["show", id, "--json"])).json().stage;
  expect(await stage()).toBe("Scanning");
  const f = findingsPath(id, "tool");
  mkdirSync(join(repo, "docs", "assimilations", id), { recursive: true });
  writeFileSync(join(repo, f), "# findings\n");
  expect(await stage()).toBe("Grilling");
  const shown = (await run(["show", id, "--json"])).json();
  expect(shown.findings).toEqual({ tool: f });
  expect(shown.species[0].scan.state).toBe("done");

  expect((await run(["build", id])).code).toBe(1);
  await setGrillingRounds(
    repo,
    id,
    [
      {
        n: 1,
        hold: null,
        questions: [
          { q: "Which?", options: ["a", "b"], recommended: "a", answer: "a" },
        ],
        state: "answered",
      },
    ],
    true,
  );
  expect(await stage()).toBe("Spec");
  writeFileSync(join(repo, specPath(id)), "# spec\n");
  expect(await stage()).toBe("Tickets");
  await addTickets(
    locate(id),
    [
      {
        title: "Renderer core",
        after: [],
        tryIt: ["Open a note"],
        only: "mac",
      },
      { title: "Renderer UI", after: [0], tryIt: ["See it drawn"], only: null },
    ],
    [
      { name: "pc", os: "Windows", busy: 0 },
      { name: "mac", os: "macOS", busy: 3 },
    ],
  );
  const sh = (await run(["show", id, "--json"])).json();
  expect(sh.stage).toBe("Awaiting build");
  expect(sh.spec).toBe(specPath(id));
  expect(sh.grilling.rounds[0].questions[0].answer).toBe("a");
  expect(sh.tickets.map((t: any) => [t.title, t.state])).toEqual([
    ["Renderer core", "backlog"],
    ["Renderer UI", "backlog"],
  ]);
  expect(sh.tickets[1].after).toEqual([sh.tickets[0].task]);
  expect(item(sh.tickets[0].task).desc).toContain("Sector: mac");
  expect(item(sh.tickets[0].task).desc).toContain("Try it:\n  1. Open a note");
  expect(item(sh.tickets[1].task).desc).toContain("Sector: pc");

  const b = await run(["build", id]);
  expect(b.code).toBe(0);
  expect(await stage()).toBe("Building");
  const a = locate(id).record;
  expect(item(a.ships.build as string).status).toBe("todo");
  expect(item(sh.tickets[0].task).status).toBe("todo");

  const st = await run(["stop", id]);
  expect(st.code).toBe(0);
  expect(await stage()).toBe("Stopped");
  expect(item(sh.tickets[0].task).status).toBe("blocked");
  expect((await run(["stop", id])).code).toBe(1);
});

test("with no Desired outcome it stops after the findings", async () => {
  const r = await run([
    "new",
    "--species",
    "/bin/solo@pc",
    "--understand",
    "What solo does at start",
    "--project",
    "notes-app",
    "--json",
  ]);
  const j = r.json();
  expect(j.outcome).toBeNull();
  const a = locate(j.id).record;
  expect(a.ships).toEqual({ scan: a.ships.scan, grill: null, build: null });
  expect(plan().filter((i) => i.parent === a.station).length).toBe(1);
  writeFileSync(join(repo, "docs", "assimilations", "x.md"), "unrelated\n");
  mkdirSync(join(repo, "docs", "assimilations", j.id), { recursive: true });
  writeFileSync(join(repo, findingsPath(j.id, "solo")), "# f\n");
  expect((await run(["show", j.id, "--json"])).json().stage).toBe("Done");
  expect((await run(["build", j.id])).err.join(" ")).toContain(
    "no Desired outcome",
  );
});

test("--new-project makes and commissions the project under the projects folder", async () => {
  const r = await run([
    "new",
    "--species",
    "/bin/x@pc",
    "--understand",
    "How x parses",
    "--new-project",
    "x-clone",
    "--json",
  ]);
  expect(r.code).toBe(0);
  const dir = join(projects, "x-clone");
  expect(existsSync(join(dir, ".git"))).toBe(true);
  expect(existsSync(join(dir, ".fleet", "ops.toml"))).toBe(true);
  expect(r.json().project).toBe("x-clone");
  expect(readPlan(dir)?.items.some((i) => i.kind === "rea")).toBe(true);
  const again = await run([
    "new",
    "--species",
    "/bin/x@pc",
    "--understand",
    "y",
    "--new-project",
    "x-clone",
  ]);
  expect(again.code).toBe(1);
  expect(again.err.join(" ")).toContain("--project x-clone");
});

test("a Sector or project outside the fleet is not accepted; the flags are checked", async () => {
  const sector = await run([
    "new",
    "--species",
    "/bin/x@moon",
    "--understand",
    "u",
    "--project",
    "notes-app",
  ]);
  expect(sector.code).toBe(1);
  expect(sector.err.join(" ")).toContain('Sector "moon" is not in the fleet');
  const proj = await run([
    "new",
    "--species",
    "/bin/x@pc",
    "--understand",
    "u",
    "--project",
    "nope",
  ]);
  expect(proj.code).toBe(1);
  expect(proj.err.join(" ")).toContain('project "nope" is not in the fleet');
  const both = await run([
    "new",
    "--species",
    "/bin/x@pc",
    "--understand",
    "u",
    "--project",
    "a",
    "--new-project",
    "b",
  ]);
  expect(both.code).toBe(1);
  expect((await run(["frobnicate"])).code).toBe(1);
});

test("a Scan's brief asks only for the findings report at its path, and done waits for that file", async () => {
  const id = "how-notes-sync-between-devices";
  const a = locate(id).record;
  const p = readPlan(repo);
  if (p === undefined) throw new Error("no plan");
  const scan = item(a.species[0]?.task as string);
  const text = renderBrief({
    kind: "build",
    plan: p,
    item: scan,
    charter: parseCharter("schema_version = 1"),
  });
  expect(text).toContain(`File: ${scan.findings}`);
  expect(text).toContain("change nothing else");
  expect(text).not.toContain("grill-with-docs");

  const berth = join(repo, ".fleet", "spacedock", `cmd-${scan.id}`);
  git(repo, "worktree", "add", "-q", "-b", `fleet/cmd/${scan.id}`, berth);
  await expect(
    report({ state: "done", line: "found it" }, { cwd: berth }),
  ).rejects.toThrow("is a Scan: write the findings report");
  mkdirSync(join(berth, "docs", "assimilations", id), { recursive: true });
  writeFileSync(join(berth, scan.findings as string), "# findings\n");
  const ok = await report({ state: "done", line: "found it" }, { cwd: berth });
  expect(ok.ready).toBe(scan.id);
});

test("pickSector and nextModel", () => {
  const s = [
    { name: "pc", os: "Windows", busy: 2 },
    { name: "mac", os: "macOS", busy: 1 },
  ];
  expect(pickSector("windows", s)).toBe("pc");
  expect(pickSector("mac", s)).toBe("mac");
  expect(pickSector(null, s)).toBe("mac");
  expect(pickSector(null, [])).toBeNull();
  expect(nextModel(["sonnet"])).toBe("opus");
  expect(nextModel(["sonnet", "opus"])).toBe("sonnet");
});
