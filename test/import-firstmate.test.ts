// Plan task 57: import firstmate projects as spacedocks. Runs against throwaway firstmate homes
// and git repositories in a temporary directory, and a fake transport for a home on a Sector.
// The same command on macOS and Windows: bun test test/import-firstmate.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/cli.ts";
import type { HcTransport } from "../src/herdr/client.ts";
import {
  parseBacklog,
  parseProjects,
  platformOfPath,
  runImportCommand,
} from "../src/import-firstmate.ts";
import { readPlan } from "../src/plan-store.ts";

setDefaultTimeout(60_000);

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-imp-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const PROJECTS = `# Projects

- Alpha [local-only] - first project (upstream x/alpha, read-only) (added 2026-11-12)
- Beta Two [no-mistakes +yolo branch=x] - second (added 2026-11-13)
- Gamma - legacy line without a mode (added 2026-11-14)
`;

const BACKLOG = `# Backlog

## In flight
- [ ] a-one - Alpha: do the thing (see (note)) (repo: Alpha) (kind: ship) (since 2026-11-17)
## Queued
- [ ] b-held - Beta Two: decide (repo: Beta Two) (since 2026-11-13) (hold: fm-hold-v1:${Buffer.from("which way?").toString("base64")}) (hold-kind: captain)
  Captain hold set: 2026-11-13T11:21:16Z

  A note line.
- [ ] z-orphan - Nobody's task (repo: Elsewhere) (since 2026-11-13)
## Done
- [x] a-done - Alpha: finished (repo: Alpha) (merged 2026-11-16)
`;

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

let n = 0;
function makeHome(): string {
  const home = join(base, `home${++n}`);
  mkdirSync(join(home, "data"), { recursive: true });
  writeFileSync(join(home, "data", "projects.md"), PROJECTS);
  writeFileSync(join(home, "data", "backlog.md"), BACKLOG);
  // Alpha and Beta Two are repositories; Gamma has no folder.
  for (const name of ["Alpha", "Beta Two"]) {
    const dir = join(home, "projects", name);
    mkdirSync(dir, { recursive: true });
    git(dir, "init", "-q");
    git(dir, "config", "user.email", "t@example.com");
    git(dir, "config", "user.name", "t");
    git(dir, "commit", "-q", "--allow-empty", "-m", "init");
  }
  return home;
}

async function run(
  args: string[],
): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const prev = process.env.FLEET_HOME;
  process.env.FLEET_HOME = join(base, "fleet-home");
  try {
    const code = await main(
      args,
      (l) => out.push(l),
      (l) => err.push(l),
    );
    return { code, out, err };
  } finally {
    if (prev === undefined) delete process.env.FLEET_HOME;
    else process.env.FLEET_HOME = prev;
  }
}

describe("parsing", () => {
  test("projects.md names, modes and descriptions", () => {
    const p = parseProjects(PROJECTS);
    expect(p.map((x) => x.name)).toEqual(["Alpha", "Beta Two", "Gamma"]);
    expect(p.map((x) => x.mode)).toEqual(["local-only", "no-mistakes", null]);
    expect(p[0]?.description).toBe(
      "first project (upstream x/alpha, read-only)",
    );
    expect(p[0]?.added).toBe("2026-11-12");
  });

  test("backlog keeps open rows, with fields, holds and notes", () => {
    const rows = parseBacklog(BACKLOG);
    expect(rows.map((r) => r.id)).toEqual(["a-one", "b-held", "z-orphan"]);
    expect(rows[0]).toMatchObject({
      title: "Alpha: do the thing (see (note))",
      repo: "Alpha",
      kind: "ship",
      since: "2026-11-17",
      section: "in-flight",
      hold: null,
    });
    expect(rows[1]?.hold).toBe("which way?");
    expect(rows[1]?.notes).toBe("A note line.");
  });

  test("path style of a home on another Sector", () => {
    expect(platformOfPath("C:\\Users\\x\\fm")).toBe("win32");
    expect(platformOfPath("/Users/x/fm")).toBe("linux");
  });
});

describe("fleetctl import firstmate", () => {
  test("dry run lists the same project names as projects.md and changes nothing", async () => {
    const home = makeHome();
    const before = readFileSync(join(home, "data", "backlog.md"), "utf8");
    const r = await run(["import", "firstmate", home, "--dry-run", "--json"]);
    expect(r.code).toBe(0);
    const plan = JSON.parse(r.out.join("\n"));
    expect(plan.projects.map((p: { name: string }) => p.name)).toEqual(
      parseProjects(PROJECTS).map((p) => p.name),
    );
    const byName = Object.fromEntries(
      plan.projects.map((p: { name: string }) => [p.name, p]),
    );
    expect(byName.Alpha.action).toBe("commission");
    expect(byName.Alpha.tasks.map((t: { id: string }) => t.id)).toEqual([
      "a-one",
    ]);
    expect(byName.Alpha.tasks[0].status).toBe("doing");
    expect(byName["Beta Two"].tasks[0].status).toBe("blocked");
    expect(byName.Gamma.action).toBe("skip");
    expect(plan.unmatched).toEqual([{ id: "z-orphan", repo: "Elsewhere" }]);
    // Nothing was commissioned and the home is unchanged.
    expect(readPlan(byName.Alpha.folder)).toBeUndefined();
    expect(readFileSync(join(home, "data", "backlog.md"), "utf8")).toBe(before);
  });

  test("apply commissions in place, imports the open rows, and repeats safely", async () => {
    const home = makeHome();
    const r = await run(["import", "firstmate", home]);
    expect(r.err).toEqual([]);
    expect(r.code).toBe(0);
    const alpha = join(home, "projects", "Alpha");
    const plan = readPlan(alpha);
    const tasks = plan?.items.filter((i) => i.level === "task") ?? [];
    expect(tasks.map((t) => t.title)).toEqual([
      "Alpha: do the thing (see (note))",
    ]);
    expect(tasks[0]?.status).toBe("doing");
    expect(tasks[0]?.desc.split("\n")[0]).toBe("firstmate: a-one");
    const beta = readPlan(join(home, "projects", "Beta Two"));
    expect(beta?.items.find((i) => i.level === "task")?.status).toBe("blocked");

    const again = await run(["import", "firstmate", home, "--json"]);
    expect(again.code).toBe(0);
    const applied = JSON.parse(again.out.join("\n")).applied;
    expect(applied[0]).toMatchObject({ imported: 0, skipped: 1 });
    expect(
      readPlan(alpha)?.items.filter((i) => i.level === "task").length,
    ).toBe(1);
  });

  test("not a firstmate home is refused", async () => {
    const r = await run([
      "import",
      "firstmate",
      join(base, "nothing"),
      "--dry-run",
    ]);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("not a firstmate home");
  });

  test("a home on a Sector is read through the core, dry run only", async () => {
    const reads: string[] = [];
    const transport: HcTransport = {
      request: async (method, params) => {
        if (method === "hello") return { generation: 1 };
        if (method !== "file.read") throw new Error(`unexpected ${method}`);
        const p = params as { path: string; on: string };
        reads.push(p.path);
        expect(p.on).toBe("win-box");
        const text = p.path.endsWith("projects.md") ? PROJECTS : BACKLOG;
        return { first: 1, last: 1, lines: 1, text };
      },
    };
    const out: string[] = [];
    const err: string[] = [];
    const opts = {
      out: (l: string) => out.push(l),
      err: (l: string) => err.push(l),
      connect: async () => ({
        request: (m: string, p?: Record<string, unknown>) =>
          transport.request(m, p ?? {}),
        close: () => {},
      }),
    };
    const code = await runImportCommand(
      ["firstmate", "C:\\fm", "--on", "win-box", "--dry-run", "--json"],
      opts as never,
    );
    expect(code).toBe(0);
    expect(reads).toEqual([
      "C:\\fm\\data\\projects.md",
      "C:\\fm\\data\\backlog.md",
    ]);
    const plan = JSON.parse(out.join("\n"));
    expect(plan.sector).toBe("win-box");
    expect(plan.projects.map((p: { name: string }) => p.name)).toEqual([
      "Alpha",
      "Beta Two",
      "Gamma",
    ]);
    expect(plan.projects[0].folder).toBe("C:\\fm\\projects\\Alpha");
    const bad = await runImportCommand(
      ["firstmate", "C:\\fm", "--on", "win-box"],
      opts as never,
    );
    expect(bad).toBe(1);
  });
});
