// Tickets 17-19: the one small FleetView page that lists the repos' tasks and the running agents.
// The page's data is a pure function of `fleetctl` JSON (mods/fleet-view/tasksmodel.js); the page
// itself (tasksview.js) is run against the stand-in Herdr (test/herdr-mod-mock.ts), whose `exec`
// runs the real fleetctl against a throwaway repository and fleet home.
// The same command on macOS and Windows: bun test test/tasks-page.test.ts
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { commission } from "../src/commission.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import { acceptItem } from "../src/plan-store.ts";
import {
  type ExecResult,
  resetReadTextFileHandler,
  resetSharedStore,
  setExecHandler,
  setReadTextFileHandler,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const root = joinPath(p, import.meta.dir, "..");
const cliPath = joinPath(p, root, "src", "cli.ts");
const modDir = joinPath(p, root, "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;
const load = (f: string): Promise<Mod> =>
  import(pathToFileURL(joinPath(p, modDir, f)).href);

describe("task states in plain words (ticket 17)", () => {
  let model: Mod;
  beforeAll(async () => {
    model = await load("tasksmodel.js");
  });

  it("names every plan status the way the owner reads it", () => {
    const w = (item: Record<string, unknown>) => model.taskState(item);
    expect(w({ status: "backlog" })).toBe("waiting");
    expect(w({ status: "todo" })).toBe("waiting");
    expect(w({ status: "doing" })).toBe("working");
    expect(w({ status: "blocked" })).toBe("waiting on you");
    expect(w({ status: "todo", hold: { state: "open" } })).toBe(
      "waiting on you",
    );
    expect(w({ status: "review" })).toBe("ready for you");
    expect(
      w({ status: "review", accepted: { words: "ok", at: "2026-11-24" } }),
    ).toBe("accepted");
    expect(
      w({ status: "done", accepted: { words: "ok", at: "2026-11-24" } }),
    ).toBe("done");
  });

  it("makes one row for each task of each repo, in fleetctl's order", () => {
    const rows = model.taskRows([
      {
        name: "app",
        path: "/r/app",
        tasks: [
          { id: "T1", title: "one", status: "doing", level: "task" },
          { id: "T2", title: "two", status: "review", level: "task" },
        ],
      },
    ]);
    expect(rows.map((r: Mod) => [r.repo, r.id, r.title, r.state])).toEqual([
      ["app", "T1", "one", "working"],
      ["app", "T2", "two", "ready for you"],
    ]);
  });
});

describe("the page against the stand-in Herdr and the real fleetctl", () => {
  let base: string;
  let home: string;
  let repo: string;
  let view: Mod;

  const fleetctl = (args: string[]): ExecResult => {
    const r = spawnSync(process.execPath, [cliPath, ...args], {
      encoding: "utf8",
      env: {
        ...process.env,
        FLEET_HOME: home,
        HC_SESSION: "fc-tasks-page-none",
      },
      stdio: ["ignore", "pipe", "pipe"],
      cwd: repo,
    });
    return {
      code: r.status ?? 1,
      stdout: r.stdout ?? "",
      stderr: r.stderr ?? "",
    };
  };
  const must = (args: string[]): string => {
    const r = fleetctl(args);
    if (r.code !== 0)
      throw new Error(`fleetctl ${args.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
  // What the page answers to: the real fleetctl.
  const answer = async (_cmd: string, args: string[] = []) => fleetctl(args);
  // A stand-in for the window's context: spawn runs at once, timers are recorded.
  const timers: number[] = [];
  const spawned: unknown[] = [];
  const cx = {
    spawn: (body: (c: unknown) => unknown) => {
      spawned.push(body(cx));
    },
    notify: () => {},
    timer: {
      after: (ms: number) => {
        timers.push(ms);
      },
    },
  };
  const theme = { foreground: "#fff", dim: "#777", border: "#333" };

  beforeAll(async () => {
    base = realpathSync(mkdtempSync(joinPath(p, tmpdir(), "fc-tasks-page-")));
    home = joinPath(p, base, "fleet");
    repo = joinPath(p, base, "app");
    mkdirSync(repo, { recursive: true });
    const git = (...a: string[]) => {
      const r = spawnSync("git", ["-C", repo, ...a], { encoding: "utf8" });
      if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
    };
    git("init", "-q");
    writeFileSync(joinPath(p, repo, "README.md"), "x\n");
    git("add", "README.md");
    git(
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.invalid",
      "commit",
      "-q",
      "-m",
      "i",
    );
    commission(repo, { fleetHome: home });
    must(["plan", "init", "--root", repo]);
    must(["plan", "add", "--level", "epic", "--title", "e", "--root", repo]);
    must([
      "plan",
      "add",
      "--level",
      "feature",
      "--parent",
      "P1",
      "--title",
      "f",
      "--root",
      repo,
    ]);
    must([
      "plan",
      "add",
      "--level",
      "sprint",
      "--parent",
      "P1.SS1",
      "--title",
      "s",
      "--root",
      repo,
    ]);
    const add = (title: string, status?: string) =>
      must([
        "task",
        "add",
        "--title",
        title,
        "--parent",
        "P1.SS1.SH1",
        ...(status ? ["--status", status] : []),
        "--root",
        repo,
      ]);
    add("waits");
    add("works", "doing");
    add("asks", "blocked");
    add("finished", "review");
    resetSharedStore();
    setReadTextFileHandler(async () => null); // no recorded fleetctl.json: "fleetctl" is run
    view = await load("tasksview.js");
    setExecHandler(answer);
  });

  afterAll(() => {
    resetReadTextFileHandler();
    rmSync(base, { recursive: true, force: true });
  });

  const tasksOf = () =>
    JSON.parse(must(["task", "list", "--json", "--root", repo])) as Array<{
      id: string;
      title: string;
    }>;

  it("shows the same tasks as fleetctl task list --json, with their states", async () => {
    await view.refreshTasksPage();
    const rows = view.tasksPage().tasks;
    const listed = tasksOf();
    expect(listed.length).toBe(4);
    expect(rows.map((r: Mod) => [r.id, r.title])).toEqual(
      listed.map((t) => [t.id, t.title]),
    );
    expect(rows.map((r: Mod) => r.state)).toEqual([
      "waiting",
      "working",
      "waiting on you",
      "ready for you",
    ]);
    expect(view.tasksPage().error).toBeNull();
    // Drawn while the answer is fresh, the page reads nothing and asks to be drawn again within a few seconds.
    const at = view.tasksPage().at as number;
    timers.length = 0;
    spawned.length = 0;
    expect(() => view.tasksView({}, theme, cx, at + 1)).not.toThrow();
    expect(spawned.length).toBe(0);
    expect(timers.length).toBe(1);
    expect(timers[0]).toBeLessThanOrEqual(5000);
  });

  it("shows an accepted task as accepted at its next refresh, a few seconds on", async () => {
    const finished = tasksOf()[3]?.id as string;
    await acceptItem(repo, finished, "looks right");
    const at = view.tasksPage().at as number;
    spawned.length = 0;
    // Drawn once the answer is older than the refresh time, it reads fleetctl again.
    view.tasksView({}, theme, cx, at + view.REFRESH_MS + 1);
    expect(spawned.length).toBe(1);
    await spawned[0];
    const row = view.tasksPage().tasks.find((r: Mod) => r.id === finished);
    expect(row?.state).toBe("accepted");
  });
});
