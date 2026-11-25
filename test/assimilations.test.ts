// REA ticket 05: Assimilations on the map. The screen readout `fleetctl screen assimilations --json`
// is what the map's Borg sector and an Assimilation's screen draw, so these tests drive that readout
// from outside: cubes per Assimilation (both fleets), lit or dimmed, the "Planned" wording, the
// report or "no report yet", and agreement with `fleetctl task list`. A stub stands in for REA.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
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
import { pathToFileURL } from "node:url";
import "./herdr-mod-mock.ts";
import {
  type Assimilation,
  runScreenAssimilations,
} from "../src/assimilations.ts";
import { commission } from "../src/commission.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import { REA_VERSION, type Runner } from "../src/rea.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-rea05-")));
process.env.FLEET_HOME = join(base, "home");
afterAll(() => rmSync(base, { recursive: true, force: true }));

const git = (cwd: string, ...a: string[]) => {
  const r = spawnSync("git", a, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
};
const repo = join(base, "proj");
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

const withRea: Runner = (cmd) =>
  cmd === "rea"
    ? { status: 0, stdout: REA_VERSION, stderr: "" }
    : cmd === "node"
      ? { status: 0, stdout: "v24.12.0", stderr: "" }
      : { status: 0, stdout: "10.0.0", stderr: "" };
const noRea: Runner = (cmd) => (cmd === "rea" ? null : withRea(cmd, []));

async function plan(group: "plan" | "task", args: string[]) {
  const out: string[] = [];
  const code = await runPlanCommand(group, args, {
    out: (l) => out.push(l),
    err: () => {},
    cwd: repo,
  });
  return { code, out: out.join("\n") };
}
async function readout(
  rea: Runner,
  others?: Parameters<typeof runScreenAssimilations>[1]["others"],
) {
  const out: string[] = [];
  const code = await runScreenAssimilations(["--json"], {
    out: (l) => out.push(l),
    err: () => {},
    rea,
    others,
  });
  expect(code).toBe(0);
  return JSON.parse(out.join("\n")) as {
    rea: { installed: boolean };
    sector: { meaning: string };
    assimilations: Assimilation[];
    unreachable: { fleet: string }[];
  };
}

const REA_ARGS = [
  "--kind",
  "rea",
  "--program",
  "/Applications/Notes.app",
  "--feature",
  "search",
  "--machine",
  "mac",
  "--root",
  repo,
];

test("one cube per Assimilation, lit while it runs, dimmed once its report is in", async () => {
  await plan("task", ["add", ...REA_ARGS, "Notes search"]);
  await plan("task", ["add", ...REA_ARGS, "Notes sync"]);
  await plan("task", ["add", "--root", repo, "An ordinary task"]);
  let r = await readout(withRea);
  expect(r.assimilations.map((a) => a.title).sort()).toEqual([
    "Notes search",
    "Notes sync",
  ]);
  expect(r.assimilations.every((a) => a.lit && a.report === null)).toBe(true);
  // the report lands in the project at .scratch/assimilations/<name>/report.md
  const dir = join(repo, ".scratch", "assimilations", "notes-search");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "report.md"), "# Summary\nIt indexes.\n");
  r = await readout(withRea);
  const search = r.assimilations.find(
    (a) => a.title === "Notes search",
  ) as Assimilation;
  const sync = r.assimilations.find(
    (a) => a.title === "Notes sync",
  ) as Assimilation;
  expect(search).toMatchObject({
    lit: false,
    state: "report in",
    program: "/Applications/Notes.app",
    feature: "search",
    machine: "mac",
  });
  expect(search.report).toContain("It indexes.");
  expect(sync).toMatchObject({ lit: true, report: null });
});

test("the screen and `task list` agree on every status", async () => {
  const listed = await plan("task", ["list", "--json", "--root", repo]);
  const items = JSON.parse(listed.out) as {
    id: string;
    status: string;
    kind?: string;
  }[];
  const r = await readout(withRea);
  for (const a of r.assimilations)
    expect(items.find((i) => i.id === a.id)?.status).toBe(a.status);
  const id = r.assimilations.find((a) => a.title === "Notes sync")
    ?.id as string;
  await plan("task", ["set", id, "--status", "blocked", "--root", repo]);
  const b = (await readout(withRea)).assimilations.find(
    (a) => a.id === id,
  ) as Assimilation;
  expect(b).toMatchObject({ status: "blocked", state: "blocked", lit: true });
});

test("'Planned · coming later' goes once REA is installed here", async () => {
  expect((await readout(noRea)).sector.meaning).toBe("Planned · coming later");
  const r = await readout(withRea);
  expect(r.rea.installed).toBe(true);
  expect(r.sector.meaning).not.toContain("Planned");
});

test("the other fleet's Assimilations show too; an unreachable fleet is named", async () => {
  const theirs: Assimilation = {
    fleet: "mac",
    project: "REA",
    id: "P1.SS1.SH1.T1",
    title: "Their cube",
    program: "p",
    feature: "f",
    machine: "mac",
    status: "doing",
    state: "running",
    lit: true,
    report: null,
    reportPath: null,
  };
  const r = await readout(withRea, async () => ({
    names: ["mac", "down"],
    run: async (n) =>
      n === "mac"
        ? {
            code: 0,
            stdout: JSON.stringify({ assimilations: [theirs] }),
            stderr: "",
          }
        : { code: 1, stdout: "", stderr: "not reachable" },
  }));
  expect(
    r.assimilations.some((a) => a.fleet === "mac" && a.title === "Their cube"),
  ).toBe(true);
  expect(r.unreachable.map((u) => u.fleet)).toEqual(["down"]);
});

// The map's own side: the sector label and an Assimilation's screen rows come from the same readout.
test("the map says 'Planned' until the readout says REA is installed, and its screen rows carry the fields", async () => {
  const map = await import(
    pathToFileURL(
      join(import.meta.dir, "..", "mods", "fleet-view", "mapview.js"),
    ).href
  );
  expect(map.reaMeaning(null)).toContain("Planned");
  const r = await readout(noRea);
  const installed = await readout(withRea);
  expect(map.reaMeaning(r)).toContain("Planned");
  expect(map.reaMeaning(installed)).not.toContain("Planned");
  const a = installed.assimilations[0] as Assimilation;
  const rows = Object.fromEntries(map.assimilationRows(a));
  expect(rows.Program).toBe(a.program);
  expect(rows.Feature).toBe(a.feature);
  expect(rows.Project).toBe(a.project);
  expect(rows.State).toContain(a.state);
});
