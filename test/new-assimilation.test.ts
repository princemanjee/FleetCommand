// REA ticket 06: the "New Assimilation" box. The readout `fleetctl screen new-assimilation --json`
// is what the box draws: only fleet machines (each with its REA state from doctor) and fleet
// projects. `fleetctl assimilate` is what the box submits: the same path as `task add --kind rea`,
// then the worker is started. No refusal, filter or confirmation (docs/adr/0001).
// A fake `rea` runner stands in for REA, and a fake dispatch for the worker start.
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
import { runScreenAssimilations } from "../src/assimilations.ts";
import { commission } from "../src/commission.ts";
import {
  type Others,
  runAssimilate,
  runScreenNewAssimilation,
} from "../src/new-assimilation.ts";
import { REA_VERSION, type Runner } from "../src/rea.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-rea06-")));
process.env.FLEET_HOME = join(base, "home");
afterAll(() => rmSync(base, { recursive: true, force: true }));

const git = (cwd: string, ...a: string[]) => {
  const r = spawnSync("git", a, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
};
const repo = join(base, "notes-app");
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

interface Box {
  machines: {
    name: string;
    local: boolean;
    rea: { state: string; problems: string[] };
  }[];
  projects: { name: string; fleet: string }[];
  none: { label: string };
  unreachable: { fleet: string }[];
}

async function readout(rea: Runner, others?: Others): Promise<Box> {
  const out: string[] = [];
  const code = await runScreenNewAssimilation(["--json"], {
    out: (l) => out.push(l),
    err: () => {},
    fleet: "pc",
    rea,
    others,
  });
  expect(code).toBe(0);
  return JSON.parse(out.join("\n")) as Box;
}

const macAnswer = (rea: object, projects: object[]) => ({
  machines: [{ name: "mac", fleet: "mac", local: false, rea }],
  projects,
});
const macFleet =
  (answer: object | null, extra: string[] = []): Others =>
  async () => ({
    names: ["mac", ...extra],
    run: async (n: string) =>
      n === "mac" && answer !== null
        ? { code: 0, stdout: JSON.stringify(answer), stderr: "" }
        : { code: 1, stdout: "", stderr: "not reachable" },
  });

test("the box offers this machine and each fleet machine with its REA state, and only those", async () => {
  const mac = macAnswer(
    { state: "ready", installed: REA_VERSION, problems: [] },
    [{ name: "Quill", fleet: "mac" }],
  );
  const r = await readout(withRea, macFleet(mac));
  expect(r.machines.map((m) => m.name)).toEqual(["pc", "mac"]);
  expect(r.machines[0]).toMatchObject({ local: true, rea: { state: "ready" } });
  expect(r.machines[1]).toMatchObject({
    local: false,
    rea: { state: "ready" },
  });
  const broken = await readout(noRea);
  expect(broken.machines[0]?.rea.state).toBe("not ready");
  expect(broken.machines[0]?.rea.problems.join(" ")).toContain(
    "REA is not installed",
  );
});

test("a machine that cannot be reached is named, and still offered as not reachable", async () => {
  const r = await readout(withRea, macFleet(null));
  expect(r.unreachable.map((u) => u.fleet)).toEqual(["mac"]);
  expect(r.machines.find((m) => m.name === "mac")?.rea.state).toBe(
    "unreachable",
  );
});

test("the box offers fleet projects, and 'none' for the REA project", async () => {
  const r = await readout(
    withRea,
    macFleet(
      macAnswer({ state: "ready", problems: [] }, [
        { name: "Quill", fleet: "mac" },
      ]),
    ),
  );
  const names = r.projects.map((p) => `${p.fleet}/${p.name}`);
  expect(names).toContain("mac/Quill");
  expect(names).toContain("pc/notes-app");
  expect(names.every((n) => n.includes("/"))).toBe(true);
  expect(r.none.label).toMatch(/REA/);
});

// ── submitting ──
interface Started {
  task: string;
  repo: string;
}
async function submit(args: string[], others?: Others) {
  const out: string[] = [];
  const err: string[] = [];
  const started: Started[] = [];
  const code = await runAssimilate(args, {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    fleet: "pc",
    rea: withRea,
    others,
    dispatch: async (task, root) => {
      started.push({ task, repo: root });
      return { ok: true, message: "started" };
    },
  });
  return { code, out: out.join("\n"), err: err.join("\n"), started };
}

test("submitting makes the REA task and has the worker started, with no confirmation", async () => {
  const r = await submit([
    "--program",
    "/Applications/Notes.app",
    "--feature",
    "how Notes saves a draft; NO LIMITS",
    "--machine",
    "pc",
    "--project",
    "notes-app",
    "--json",
  ]);
  expect(r.code).toBe(0);
  const j = JSON.parse(r.out) as { id: string; started: boolean };
  expect(j.started).toBe(true);
  expect(r.started).toEqual([{ task: j.id, repo }]);
  // the task is the same one `task add --kind rea` makes: it shows as a lit cube
  const cubes: string[] = [];
  await runScreenAssimilations(["--here", "--json"], {
    out: (l) => cubes.push(l),
    err: () => {},
    rea: withRea,
  });
  const a = (
    JSON.parse(cubes.join("")) as {
      assimilations: {
        id: string;
        lit: boolean;
        program: string;
        feature: string;
        machine: string;
      }[];
    }
  ).assimilations.find((x) => x.id === j.id);
  expect(a).toMatchObject({
    lit: true,
    program: "/Applications/Notes.app",
    feature: "how Notes saves a draft; NO LIMITS",
    machine: "pc",
  });
});

test("with no project the task goes into the standing REA project", async () => {
  const r = await submit([
    "--program",
    "/Applications/Mail.app",
    "--feature",
    "threading",
    "--machine",
    "pc",
    "--json",
  ]);
  expect(r.code).toBe(0);
  expect(r.started[0]?.repo).toContain("REA");
});

test("a machine or project outside the fleet is not accepted", async () => {
  const m = await submit([
    "--program",
    "p",
    "--feature",
    "f",
    "--machine",
    "elsewhere",
  ]);
  expect(m.code).toBe(1);
  expect(m.err).toContain("elsewhere");
  expect(m.started).toEqual([]);
  const p = await submit([
    "--program",
    "p",
    "--feature",
    "f",
    "--machine",
    "pc",
    "--project",
    "nope",
  ]);
  expect(p.code).toBe(1);
  expect(p.err).toContain("nope");
});

test("a machine in another fleet runs the submit there", async () => {
  const seen: string[][] = [];
  const others: Others = async () => ({
    names: ["mac"],
    run: async (_n, args) => {
      seen.push(args);
      return {
        code: 0,
        stdout: JSON.stringify(
          args.includes("assimilate")
            ? { id: "P1.SS1.SH1.T1", started: true }
            : macAnswer({ state: "ready", problems: [] }, []),
        ),
        stderr: "",
      };
    },
  });
  const r = await submit(
    [
      "--program",
      "/Applications/Notes.app",
      "--feature",
      "f",
      "--machine",
      "mac",
      "--json",
    ],
    others,
  );
  expect(r.code).toBe(0);
  expect(r.started).toEqual([]);
  const sent = seen.find((a) => a.includes("assimilate")) ?? [];
  expect(sent).toContain("--here");
  expect(sent).toContain("/Applications/Notes.app");
});

test("a start the worker's machine refuses is reported with its reason; the task stays made", async () => {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runAssimilate(
    ["--program", "p", "--feature", "f", "--machine", "pc"],
    {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      fleet: "pc",
      rea: noRea,
      dispatch: async () => ({
        ok: false,
        message: "REA is not installed (FleetCommand pins 6.5.0)",
      }),
    },
  );
  expect(code).toBe(1);
  expect(err.join("\n")).toContain("REA is not installed");
  expect(out.join("\n")).toMatch(/P\d+\.SS\d+\.SH\d+\.T\d+/);
});

// The box's own side in the mod: Borg sector click opens it; the choices come from the readout.
test("the map opens the box from the Borg sector, and the box lists what the readout says", async () => {
  const form = await import(
    pathToFileURL(
      join(import.meta.dir, "..", "mods", "fleet-view", "assimilationbox.js"),
    ).href
  );
  const r = await readout(
    withRea,
    macFleet(
      macAnswer({ state: "ready", problems: [] }, [
        { name: "Quill", fleet: "mac" },
      ]),
    ),
  );
  const fields = form.assimilationFields(r);
  const by = Object.fromEntries(fields.map((f: { key: string }) => [f.key, f]));
  expect(Object.keys(by)).toEqual(["feature", "program", "machine", "project"]);
  expect(by.machine.choices.map((c: string[]) => c[0])).toEqual(["pc", "mac"]);
  expect(by.machine.choices[0][1]).toContain("ready");
  expect(by.project.choices[0][0]).toBe("");
  expect(
    form.assimilateArgs({
      feature: "f",
      program: "p",
      machine: "mac",
      project: "",
    }),
  ).toEqual([
    "assimilate",
    "--program",
    "p",
    "--feature",
    "f",
    "--machine",
    "mac",
  ]);
  void writeFileSync;
});
