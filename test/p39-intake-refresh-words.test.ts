// The Grilling & Spec tab's Refresh button words (task P39.SS2.SH1.T5): "Reading…" only after a press of it,
// until that read is in. A refresh the page makes by itself changes no word. The state read is what the real
// `fleetctl project intake --json` prints for a throwaway project.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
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
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { writeSpacedockRegistry } from "../src/fleet-home.ts";
import {
  keepModState,
  type RecordedElement,
  type RecordedOp,
  setExecHandler,
  setRecordElements,
} from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
const view: any = await import(
  pathToFileURL(
    join(import.meta.dir, "..", "mods", "fleet-view", "projectintake.js"),
  ).href
);

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-intakewords-")));
const dir = join(base, "demo");
const proj = { slug: "demo", name: "demo", path: dir, fleet: "local" };
const savedHome = process.env.FLEET_HOME;
const restore = keepModState();
let printed = "";

beforeAll(async () => {
  const home = join(base, "home");
  mkdirSync(home, { recursive: true });
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(home, "settings.json"), '{"sector":"here"}');
  const git = (...a: string[]) =>
    expect(
      spawnSync("git", ["-C", dir, ...a], { windowsHide: true }).status,
    ).toBe(0);
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.invalid");
  git("config", "user.name", "t");
  git("config", "commit.gpgsign", "false");
  writeFileSync(join(dir, ".gitignore"), "/.fleet/\n");
  git("add", ".");
  git("commit", "-q", "-m", "first");
  process.env.FLEET_HOME = home;
  commission(dir);
  writeSpacedockRegistry(home, [{ name: "demo", path: dir }]);
  const out: string[] = [];
  const code = await main(
    ["project", "intake", dir, "--json"],
    (l) => out.push(l),
    () => {},
  );
  expect(code).toBe(0);
  printed = out.join("\n");
}, 60_000);

afterAll(() => {
  if (savedHome === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = savedHome;
  view.resetIntake();
  setRecordElements(false);
  restore();
  rmSync(base, { recursive: true, force: true });
});

// The reads the page started, and the one answer they all wait for.
let started: Promise<void>[] = [];
let answer = () => {};

/** A page not yet read, its reads waiting for `answer`. */
function fresh() {
  view.resetIntake();
  setRecordElements(true);
  started = [];
  const gate = new Promise<void>((done) => {
    answer = done;
  });
  setExecHandler(async () => {
    await gate;
    return { code: 0, stdout: printed, stderr: "" };
  });
}
beforeEach(fresh);

const cx = {
  spawn: (fn: (c: unknown) => Promise<void>) => {
    started.push(fn(cx));
  },
  notify: () => {},
};
const theme = new Proxy({}, { get: () => "#000000" });
const draw = () => view.projectIntake({}, theme, proj, cx);

const ops = (e: unknown): RecordedOp[] =>
  (e as RecordedElement | undefined)?.__ops ?? [];
const kids = (e: unknown): unknown[] =>
  ops(e)
    .filter(([name]) => name === "child" || name === "children")
    .flatMap(([name, a]) =>
      name === "children" ? (a[0] as unknown[]) : [a[0]],
    );
const words = (e: unknown): string[] =>
  typeof e === "string" ? [e] : kids(e).flatMap(words);
const find = (e: unknown, id: string): unknown => {
  if (!e || (typeof e !== "object" && typeof e !== "function")) return null;
  if (ops(e).some(([name, a]) => name === "id" && a[0] === id)) return e;
  for (const k of kids(e)) {
    const hit = find(k, id);
    if (hit) return hit;
  }
  return null;
};
const button = () => find(draw(), "mp-intake-refresh");
const press = () => {
  const click = ops(button()).find(([name]) => name === "on_click");
  (click?.[1][0] as (e: unknown, c: unknown) => void)({}, cx);
};
const state = () =>
  (globalThis as unknown as { __fvIntake: Map<string, { at: number }> })
    .__fvIntake;

/** The first read, answered: the page is filled. */
async function filled() {
  draw();
  answer();
  await Promise.all(started);
  started = [];
  const gate = new Promise<void>((done) => {
    answer = done;
  });
  setExecHandler(async () => {
    await gate;
    return { code: 0, stdout: printed, stderr: "" };
  });
}
/** Makes what is on the page old, so the next draw reads again by itself. */
const age = () => {
  for (const s of state().values()) s.at = 0;
};

test("Refresh says Reading… only for a press, until that read is in, and never for the page's own", async () => {
  // A first read, with nothing on the page yet, says that it reads.
  expect(find(draw(), "mp-intake-loading")).not.toBeNull();

  // A refresh the page makes by itself changes no word.
  fresh();
  await filled();
  age();
  draw();
  expect(started).toHaveLength(1);
  expect(words(button())).toEqual(["Refresh"]);
  answer();
  await Promise.all(started);
  expect(words(button())).toEqual(["Refresh"]);

  // After a press, until the answer is in.
  fresh();
  await filled();
  press();
  expect(started).toHaveLength(1);
  expect(words(button())).toEqual(["Reading…"]);
  answer();
  await Promise.all(started);
  expect(words(button())).toEqual(["Refresh"]);

  // A press while the page is reading by itself.
  fresh();
  await filled();
  age();
  draw();
  press();
  expect(words(button())).toEqual(["Reading…"]);
  answer();
  await Promise.all(started);
  expect(words(button())).toEqual(["Refresh"]);
});
