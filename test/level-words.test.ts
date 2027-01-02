// Ticket P38.SS1.SH1.T1: the plan's fourth level reads Mission in fleetctl and in the window, from one table of
// level words. A plan that still stores the old default reads as Mission and is not rewritten.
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
import { commission } from "../src/commission.ts";
import { LEVEL_WORDS, OLD_LEVEL_WORDS } from "../src/level-words.ts";
import { planPath } from "../src/plan-store.ts";

setDefaultTimeout(60_000);

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
const mod = (f: string) =>
  new URL(`../mods/fleet-view/${f}`, import.meta.url).href;
const mock: Any = await import("./herdr-mod-mock.ts");
const model: Any = await import(mod("planmodel.js"));
const view: Any = await import(mod("planview.js"));

const repoRoot = join(import.meta.dir, "..");
const cli = join(repoRoot, "src", "cli.ts");
const base = realpathSync(mkdtempSync(join(tmpdir(), "level-words-")));
const fleetHome = join(base, "fleet-home");
const restore = mock.keepModState();
mock.setRecordElements(true); // so the drawn page can be read back
afterAll(() => {
  mock.setRecordElements(false);
  restore();
  rmSync(base, { recursive: true, force: true });
});

function fleetctl(cwd: string, ...args: string[]) {
  const r = spawnSync(process.execPath, [cli, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, FLEET_HOME: fleetHome },
  });
  if (r.status !== 0)
    throw new Error(`fleetctl ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

const TASK = "P1.SS1.SH2.T2";

/** A throwaway project holding the sample plan, a file written with the old default labels. */
function project(name: string, taskLabel?: string): string {
  const dir = join(base, name);
  mkdirSync(dir);
  spawnSync("git", ["init", "-q"], { cwd: dir });
  commission(dir, { fleetHome });
  fleetctl(
    dir,
    "plan",
    "import",
    join(import.meta.dir, "fixtures", "plan-sample.json"),
  );
  if (taskLabel !== undefined) {
    const file = planPath(dir);
    const plan = JSON.parse(readFileSync(file, "utf8"));
    plan.labels.task = taskLabel;
    writeFileSync(file, `${JSON.stringify(plan, null, 2)}\n`);
  }
  return dir;
}

const levelLine = (dir: string) =>
  fleetctl(dir, "plan", "show", TASK).split("\n")[1];
const storedLabel = (dir: string) =>
  JSON.parse(readFileSync(planPath(dir), "utf8")).labels.task;

// What the drawn elements say: every text child of the tree.
const texts = (el: Any): string[] => {
  if (typeof el === "string") return [el];
  const ops: [string, Any[]][] = Array.isArray(el?.__ops) ? el.__ops : [];
  return ops.flatMap(([n, a]) =>
    n === "child"
      ? texts(a[0])
      : n === "children"
        ? [...a[0]].flatMap(texts)
        : [],
  );
};

/** The Plan page of the project at `dir`, its programs answered by the real fleetctl. */
async function planPage(dir: string) {
  mock.setExecHandler(
    async (_command: string, args: string[] = []) => {
      const from = args.indexOf("plan");
      if (from < 0) return { code: 1, stdout: "", stderr: "not a plan read" };
      const words = args.slice(from);
      const root = words.indexOf("--root");
      if (root >= 0) words.splice(root, 2);
      return { code: 0, stdout: fleetctl(dir, ...words), stderr: "" };
    },
    { raw: true },
  );
  const host: Any = {};
  const p = { slug: `local:${dir}`, name: "Sample", path: dir };
  const cx: Any = {
    notify() {},
    timer: { after() {} },
    spawn: (f: Any) => f(cx),
  };
  const theme = new Proxy({}, { get: () => "#000000" });
  view.planTab(host, theme, p, cx);
  const until = Date.now() + 40_000;
  while (!host.planStates?.[p.slug]?.model && Date.now() < until)
    await Bun.sleep(50);
  const drawn = texts(view.planTab(host, theme, p, cx)).join("\n");
  return { names: host.planStates[p.slug].model.names, drawn };
}

describe("one table of level words", () => {
  test("fleetctl and the window hold the same words", () => {
    expect(model.DEFAULT_LABELS).toEqual(LEVEL_WORDS);
    expect(model.OLD_LABELS).toEqual(OLD_LEVEL_WORDS);
    expect(LEVEL_WORDS.task).toBe("Mission");
    expect(LEVEL_WORDS.item).toBe("Target");
  });

  test("a new plan is written with the new word", () => {
    const dir = join(base, "new");
    mkdirSync(dir);
    spawnSync("git", ["init", "-q"], { cwd: dir });
    commission(dir, { fleetHome });
    fleetctl(dir, "plan", "init");
    expect(storedLabel(dir)).toBe("Mission");
  });

  test("plan show in a project made before the change reads Mission", () => {
    const dir = project("old-show");
    expect(storedLabel(dir)).toBe("Task");
    const before = readFileSync(planPath(dir));
    expect(levelLine(dir)).toBe("level: task (Mission)");
    expect(readFileSync(planPath(dir)).equals(before)).toBe(true);
  });

  test("the Plan page of an old project reads Mission and leaves its file as it was", async () => {
    const dir = project("old-page");
    const before = readFileSync(planPath(dir));
    const page = await planPage(dir);
    expect(page.names.task).toBe("Mission");
    expect(page.names.item).toBe("Target");
    expect(page.drawn).toContain("Mission");
    expect(readFileSync(planPath(dir)).equals(before)).toBe(true);
  });

  test("a label the owner set is kept by fleetctl and by the window", async () => {
    const dir = project("own-word", "Job");
    expect(levelLine(dir)).toBe("level: task (Job)");
    const page = await planPage(dir);
    expect(page.names.task).toBe("Job");
    expect(page.drawn).toContain("Job");
    expect(page.drawn).not.toContain("Mission");
    expect(storedLabel(dir)).toBe("Job");
  });
});
