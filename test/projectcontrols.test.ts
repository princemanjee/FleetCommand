// P34.SS8.SH1.T1: a project card's De-register and Pause or Resume, pressed as drawn. Pause and Resume write to a
// throwaway fleet home through the real fleetctl; the registry it writes is what the next draw is given.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  keepModState,
  openOverlayCalls,
  setExecHandler,
  setRecordElements,
} from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
const mod = (f: string) =>
  new URL(`../mods/fleet-view/${f}`, import.meta.url).href;
const lib: Any = await import(mod("lib.js"));
const form: Any = await import(mod("form.js"));
const controls: Any = await import(mod("projectcontrols.js"));

const root = join(import.meta.dir, "..");
const tmp = mkdtempSync(join(tmpdir(), "p34-controls-"));
const repo = join(tmp, "demo");
const env = { ...process.env, FLEET_HOME: join(tmp, "home") };
const calls: string[][] = [];

async function fleetctl(args: string[]) {
  const p = Bun.spawn(
    [process.execPath, join(root, "src", "cli.ts"), ...args],
    { cwd: repo, env, stdout: "pipe", stderr: "pipe" },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(p.stdout).text(),
    new Response(p.stderr).text(),
    p.exited,
  ]);
  return { code, stdout, stderr };
}

// The window's list of projects, as the real registry has it now.
async function list() {
  const r = await fleetctl(["spacedock", "ls", "--json"]);
  const [entry] = JSON.parse(r.stdout);
  const sd = {
    ...entry,
    slug: "local:demo",
    fleet: "local",
    local: true,
    status: entry.status ?? "active",
  };
  lib.cacheSpacedocks([sd]);
  return sd;
}

const t = { accent: "#000000", border: "#111111", hover: "#222222" };
const ops = (el: Any): [string, Any[]][] => el?.__ops ?? [];
const op = (el: Any, name: string) => ops(el).find(([n]) => n === name)?.[1];
const all = (el: Any): Any[] => [
  el,
  ...ops(el)
    .flatMap(([n, a]) =>
      n === "child" ? [a[0]] : n === "children" ? a[0] : [],
    )
    .flatMap(all),
];
const byId = (el: Any, id: RegExp) =>
  all(el).find((e) => id.test(String(op(e, "id")?.[0] ?? "")));
const words = (el: Any) =>
  all(el)
    .filter((e) => typeof e === "string")
    .join(" | ");

const card = { key: "local:/demo", slug: "local:demo", name: "demo" };
const draw = (r: Any = card) => controls.projectControls(null, t, r, null);

// A press and a click on `el` in `row`, as the window sends them: the press rises to the row, the click is the
// control's own. `stopped` counts how often they were kept from the card.
async function press(row: Any, el: Any) {
  let stopped = 0;
  const jobs: Promise<unknown>[] = [];
  const cx: Any = {
    stop_propagation: () => stopped++,
    notify: () => {},
    spawn: (f: Any) => jobs.push(f(cx)),
  };
  op(row, "on_mouse_down")?.[1]({}, cx);
  op(el, "on_click")?.[0]({}, cx);
  await Promise.all(jobs);
  return stopped;
}

declare global {
  var __fvForms: Map<string, unknown> | undefined;
}

const restore = keepModState();
beforeAll(async () => {
  mkdirSync(repo, { recursive: true });
  Bun.spawnSync(["git", "init", "-q"], { cwd: repo });
  const made = await fleetctl(["commission", repo]);
  expect(made.code, made.stderr).toBe(0);
  setExecHandler(async (_command, args = []) => {
    const at = args.findIndex(
      (a, i) => a === "say" || (a === "spacedock" && args[i + 1] === "set"),
    );
    if (at < 0) return { code: 0, stdout: "", stderr: "" };
    calls.push(args.slice(at));
    return args[at] === "spacedock"
      ? fleetctl(args.slice(at))
      : { code: 0, stdout: "", stderr: "" };
  });
  setRecordElements(true);
});
afterAll(() => {
  setRecordElements(false);
  lib.clearSpacedockCache();
  restore();
  rmSync(tmp, { recursive: true, force: true });
});

describe("a project card's controls", () => {
  it("Pause then Resume write the status, show it at once and never open the card", async () => {
    await list();
    let row = draw();
    expect(words(row)).toContain("Pause");
    expect(words(row)).not.toContain("Paused");

    expect(await press(row, byId(row, /-pause$/))).toBe(2);
    // Before the list is read again.
    expect(words(draw())).toContain("Paused");
    expect((await list()).status).toBe("paused");
    row = draw();
    expect(words(row)).toContain("Resume");
    expect(calls.map((c) => c[0])).toEqual(["spacedock", "say"]);

    await press(row, byId(row, /-pause$/));
    expect((await list()).status).toBe("active");
    expect(words(draw())).not.toContain("Paused");
    expect(calls.at(-1)?.join(" ")).toContain("Project resumed");
  }, 60_000);

  it("De-register is greyed, with a tip saying why, while its dialog is not in the build", async () => {
    await list();
    globalThis.__fvForms?.delete("project-deregister");
    const row = draw();
    const button = byId(row, /-dereg$/);
    // Its click ends on it: nothing opens, neither a dialog nor the project.
    const opened = openOverlayCalls.length;
    expect(await press(row, button)).toBe(2);
    expect(openOverlayCalls).toHaveLength(opened);
    expect(op(button, "tooltip")?.[0]).toContain("not in this build");
  });

  it("De-register opens its dialog and never opens the card", async () => {
    await list();
    form.declareForm("project-deregister", { spec: () => ({ fields: [] }) });
    const before = calls.length;
    const row = draw();
    expect(await press(row, byId(row, /-dereg$/))).toBe(2);
    expect(openOverlayCalls.at(-1)).toMatchObject({
      props: {
        role: "form",
        kind: "project-deregister",
        project: "local:demo",
      },
    });
    expect(calls.length).toBe(before);
    globalThis.__fvForms?.delete("project-deregister");
  }, 60_000);

  it("offers no Pause before the project's entry is listed, and nothing without a project", () => {
    lib.clearSpacedockCache();
    expect(byId(draw(), /-pause$/)).toBeUndefined();
    expect(byId(draw(), /-dereg$/)).toBeDefined();
    expect(draw({ key: "k", name: "x", slug: null })).toBeNull();
  });
});
