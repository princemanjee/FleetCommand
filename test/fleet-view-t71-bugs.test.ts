// Task P8.SS1.SH1.T71: the Bugs view. Its pure logic (bugsview.js) is fed the real `fleetctl bug list --json`
// of a temporary fleet, so the view and the CLI share one contract; the Report a bug form's call is checked to
// be the `bug add` the CLI takes; the wiring (rail icon, palette, header, center view, form) is checked in the
// sources; the icon is checked as a file.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import "./herdr-mod-mock.ts";
import { runBugCommand } from "../src/bugs-cli.ts";
import { commission } from "../src/commission.ts";

const dir = join(import.meta.dir, "..", "mods", "fleet-view");
const src = (f: string) => readFileSync(join(dir, f), "utf8");
// biome-ignore lint/suspicious/noExplicitAny: plain JS module
let V: any;

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-t71v-")));
process.env.FLEET_HOME = join(base, "home");
afterAll(() => rmSync(base, { recursive: true, force: true }));
function makeRepo(name: string): string {
  const repo = join(base, name);
  mkdirSync(repo);
  const git = (...a: string[]) => spawnSync("git", a, { cwd: repo });
  git("init", "-q", "-b", "main");
  git(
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
it("the day a bug was reported is the day here, not UTC's", async () => {
  const m = await import(pathToFileURL(join(dir, "bugsview.js")).href);
  const was = process.env.TZ;
  try {
    process.env.TZ = "America/Chicago";
    expect(m.localDay("2026-12-29T03:00:00.000Z")).toBe("2026-12-28");
    expect(m.localDay("2026-12-29T18:00:00.000Z")).toBe("2026-12-29");
    // A day with no time stays that day.
    expect(m.localDay("2026-12-29")).toBe("2026-12-29");
    expect(m.localDay(undefined)).toBe("");
  } finally {
    if (was === undefined) delete process.env.TZ;
    else process.env.TZ = was;
  }
});
const repo = makeRepo("alpha");
async function cli(here: string, ...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runBugCommand(args, {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    here,
    roots: () => [{ name: "alpha", path: repo }],
  });
  if (code !== 0) throw new Error(err.join("\n"));
  return JSON.parse(out.join("\n"));
}

beforeAll(async () => {
  V = await import(pathToFileURL(join(dir, "bugsview.js")).href);
});

describe("the view reads what fleetctl bug list --json gives", () => {
  it("rows name their machine, sort newest first and filter by project and state", async () => {
    const sd = { name: "alpha", fleet: "local" };
    const first = V.reportCall(sd, {
      title: "Save does nothing",
      happens: "Nothing is saved.",
      should: "It is saved.",
      severity: "high",
    });
    // The form's call is the one the CLI takes.
    expect(first.positional).toEqual(["bug", "add"]);
    const args = (c: {
      positional: string[];
      options: Record<string, string | boolean>;
    }) => [
      ...c.positional.slice(1),
      ...Object.entries(c.options).flatMap(([k, v]) =>
        v === true ? [`--${k}`] : [`--${k}`, String(v)],
      ),
    ];
    const added = await cli("windows", ...args(first));
    expect(added).toMatchObject({ id: "B1", state: "open", severity: "high" });
    await cli(
      "windows",
      ...args(
        V.reportCall(sd, {
          title: "Typo",
          happens: "Teh",
          should: "The",
          steps: "1. look",
          screenshot: "C:/x.png",
        }),
      ),
    );
    const here = await cli("windows", "list", "--json");
    const mac = {
      bugs: [
        {
          ...here.bugs[0],
          id: "B1",
          project: "alpha",
          created: "2026-01-01T00:00:00.000Z",
          state: "closed",
        },
      ],
    };
    const rows = V.mergeBugs([
      ...V.rowsOf(here, "local", "This machine"),
      ...V.rowsOf(mac, "macos", "macos"),
    ]);
    expect(rows.map((r: { key: string }) => r.key)).toEqual([
      "local:alpha:B2",
      "local:alpha:B1",
      "macos:alpha:B1",
    ]);
    expect(rows[0]).toMatchObject({
      task: "P1.SS2.SH1.T1",
      task_status: "todo",
    });
    // Two machines with a project of the same name stay two choices.
    expect(
      V.projectChips(rows).map((g: { key: string; n: number }) => [g.key, g.n]),
    ).toEqual([
      ["local:alpha", 2],
      ["macos:alpha", 1],
    ]);
    expect(V.filterBugs(rows, { project: "macos:alpha" }).length).toBe(1);
    expect(
      V.filterBugs(rows, { state: "closed" }).map(
        (r: { key: string }) => r.key,
      ),
    ).toEqual(["macos:alpha:B1"]);
    expect(
      V.filterBugs(rows, { project: "local:alpha", state: "open" }).length,
    ).toBe(2);
  });

  it("the form says what is missing before anything is sent", () => {
    const sd = { name: "alpha", fleet: "local" };
    expect(V.reportProblem(null, {})).toContain("project");
    expect(V.reportProblem(sd, { happens: "a", should: "b" })).toContain(
      "title",
    );
    expect(V.reportProblem(sd, { title: "t", should: "b" })).toContain(
      "happens",
    );
    expect(V.reportProblem(sd, { title: "t", happens: "a" })).toContain(
      "should",
    );
    expect(V.reportProblem(sd, { title: "t", happens: "a", should: "b" })).toBe(
      null,
    );
    // A project on the other machine is reported there (fleetctl --fleet <machine>).
    expect(V.reportCall({ name: "beta", fleet: "macos" }, {}).fleet).toBe(
      "macos",
    );
    expect(V.reportCall(sd, { title: "t" }).options).not.toHaveProperty(
      "steps",
    );
  });
});

describe("wiring", () => {
  it("the rail shows the Bugs icon and opens the view", () => {
    expect(src("sidebar.js")).toContain(
      '{ id: "bugs", icon: "alert", img: "bugs.png", label: "Bugs", cmd: "bugs" }',
    );
    expect(src("sidebar.js")).toContain(
      'if (mode === "bugs") return go({ kind: "bugs" });',
    );
    expect(src("palette.js")).toMatch(/cmd: "bugs", title: "Bugs"/);
    expect(src("palette.js")).toMatch(
      /cmd: "report-bug".*openForm\("bug-report"/,
    );
    expect(src("toolbar.js")).toContain('case "bugs": return "bugs";');
    expect(src("toolbar.js")).toContain('openForm("bug-report", {})');
    expect(src("workspace.js")).toContain(
      'else if (v.kind === "bugs") body = bugsView(this, t, cx, openForm);',
    );
    expect(src("form.js")).toContain('case "bug-report": return {');
    expect(src("form.js")).toContain(
      "fleetctlFor(c.fleet, c.positional, c.options",
    );
    expect(src("lib.js")).toContain('["bug", "list"]');
  });

  it("the icon is one square transparent picture the size of the other rail pictures", () => {
    const b = readFileSync(join(dir, "icons", "bugs.png"));
    expect(b.subarray(1, 4).toString("latin1")).toBe("PNG");
    const size = [b.readUInt32BE(16), b.readUInt32BE(20)];
    const other = readFileSync(join(dir, "icons", "ships-log.png"));
    expect(size).toEqual([other.readUInt32BE(16), other.readUInt32BE(20)]);
    // Colour type 6: RGBA, so the background can be transparent.
    expect(b[25]).toBe(6);
  });
});
