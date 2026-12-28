// Task P29.SS1.SH1.T1 (D32): FleetView's ask box on the Dashboard sends the owner's words to `fleetctl ask` as typed, and
// starts nothing. The call it makes is run through the real command on a made-up project.
import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { isApprovalAsk, runAskCommand } from "../src/ask.ts";
import { commission } from "../src/commission.ts";
import { registerSpacedock } from "../src/fleet-home.ts";
import { requirePlan } from "../src/plan-store.ts";
import { type ExecResult, setExecHandler } from "./herdr-mod-mock.ts";

const dir = join(import.meta.dir, "..", "mods", "fleet-view");
const load = (f: string) => import(pathToFileURL(join(dir, f)).href);

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-ask-view-")));
const wasHome = process.env.FLEET_HOME;
const fleetHome = join(base, "home");
process.env.FLEET_HOME = fleetHome;
afterAll(() => {
  if (wasHome === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = wasHome;
  rmSync(base, { recursive: true, force: true });
});

const calls: string[][] = [];
let answer: ExecResult;
beforeEach(() => {
  calls.length = 0;
  answer = { code: 0, stdout: '{"task":"P1.SS1.SH1.T1"}', stderr: "" };
  setExecHandler(
    async (_command, args) => {
      const a = args ?? [];
      if (a.includes("ask")) {
        calls.push(a);
        return answer;
      }
      return { code: 0, stdout: "{}", stderr: "" } as ExecResult;
    },
    { raw: true },
  );
});

const sd = {
  slug: "local:demo",
  name: "demo",
  fleet: "local",
  path: "/w/demo",
};

describe("the ask box", () => {
  it("sends the words as typed, to the project's machine, as a small ask or a new goal", async () => {
    const d = await load("dashboard.js");
    expect(d.askCall(sd, "  fix the typo ", false)).toEqual({
      fleet: "local",
      positional: ["ask"],
      options: { text: "  fix the typo ", project: "demo", json: true },
    });
    expect(d.askCall({ ...sd, fleet: "macos" }, "a", true)).toMatchObject({
      fleet: "macos",
      options: { "new-planet": true },
    });
    expect(await d.sendAsk(sd, "fix the typo", false)).toBe(true);
    expect(calls).toHaveLength(1);
    const a = calls[0] as string[];
    expect(a.slice(a.indexOf("ask"))).toEqual([
      "ask",
      "--text",
      "fix the typo",
      "--project",
      "demo",
      "--json",
    ]);
  });

  it("keeps the words when nothing was asked: no words, no project, or a refusal", async () => {
    const d = await load("dashboard.js");
    expect(await d.sendAsk(sd, "  ", false)).toBe(false);
    expect(await d.sendAsk(null, "x", false)).toBe(false);
    expect(calls).toHaveLength(0);
    answer = { code: 1, stdout: "", stderr: "no project demo" };
    expect(await d.sendAsk(sd, "x", false)).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it("asks in the project picked, else the one in view, else FleetCommand", async () => {
    const d = await load("dashboard.js");
    const list = [
      sd,
      { ...sd, slug: "local:FleetCommand", name: "FleetCommand" },
      { ...sd, slug: "local:other", name: "other" },
      { ...sd, slug: "local:loose", name: "loose", loose: true },
    ];
    expect(d.askProject(list, "local:other", "local:demo").name).toBe("other");
    expect(d.askProject(list, null, "local:demo").name).toBe("demo");
    expect(d.askProject(list, null, null).name).toBe("FleetCommand");
    expect(d.askProject(list, "local:loose", null).name).toBe("FleetCommand");
    expect(d.askProject([], null, null)).toBeNull();
  });

  it("aims at a real machine's FleetCommand, never at a test container's, and lists the containers last", async () => {
    const d = await load("dashboard.js");
    // biome-ignore lint/suspicious/noExplicitAny: the page's own state
    const store = (globalThis as any).__fvStore;
    const was = store.fleet.val;
    store.fleet.val = {
      fleets: {
        fleets: [
          { name: "local", local: true },
          { name: "macos" },
          { name: "rog" },
          { name: "fc-arch", hosted: true },
          { name: "fc-debian", via: "macos" },
        ],
      },
    };
    const on = (fleet: string, name: string) => ({
      ...sd,
      slug: `${fleet}:${name}`,
      name,
      fleet,
    });
    const arch = on("fc-arch", "FleetCommand");
    const debian = on("fc-debian", "FleetCommand");
    const rog = on("rog", "FleetCommand");
    const mac = on("macos", "FleetCommand");
    const macOther = on("macos", "Other");
    const here = on("local", "FleetCommand");
    const hereDemo = on("local", "demo");
    const slugs = (l: { slug: string }[]) => l.map((p) => p.slug);
    // biome-ignore lint/suspicious/noExplicitAny: plain JS answers
    const aim = (l: any[], picked: string | null = null, view: any = null) =>
      d.askProject(l, picked, view)?.slug;
    try {
      const all = [arch, debian, rog, macOther, mac, hereDemo, here];
      const given = slugs(all);
      expect(slugs(d.askProjects(all))).toEqual([
        "local:demo",
        "local:FleetCommand",
        "macos:Other",
        "macos:FleetCommand",
        "rog:FleetCommand",
        "fc-arch:FleetCommand",
        "fc-debian:FleetCommand",
      ]);
      expect(slugs(all)).toEqual(given); // the page's own list keeps its order
      expect(aim(all)).toBe("local:FleetCommand");
      expect(aim([arch, rog, hereDemo])).toBe("rog:FleetCommand");
      expect(aim([arch, macOther, hereDemo])).toBe("local:demo");
      expect(aim([arch, macOther])).toBe("macos:Other");
      expect(aim([debian, arch])).toBe("fc-arch:FleetCommand");
      // Chosen by hand, or in view, a container's project is asked in.
      expect(aim(all, arch.slug, mac.slug)).toBe(arch.slug);
      expect(aim(all, null, arch.slug)).toBe(arch.slug);
      // On the live store the fleet list may not be read: the containers are known by their names.
      store.fleet.val = null;
      expect(aim([arch, debian, rog, macOther, mac])).toBe(
        "macos:FleetCommand",
      );
      expect(slugs(d.askProjects([arch, rog, here]))).toEqual([
        "local:FleetCommand",
        "rog:FleetCommand",
        "fc-arch:FleetCommand",
      ]);
    } finally {
      store.fleet.val = was;
    }
  });

  it("makes its input and moves the cursor from a timer, never in the draw, and keeps unsent words", async () => {
    // Herdr throws when either is done while a page is drawn; the whole Dashboard then stays on its last picture.
    const d = await load("dashboard.js");
    const lib = await load("lib.js");
    const { InputState } = await import("gpui-base" as string);
    const { setShared } = await import("herdr" as string);
    // Another test file in this process may have drawn the box: start with none.
    // biome-ignore lint/suspicious/noExplicitAny: the page's own state
    Object.assign((globalThis as any).__fvAsk, {
      input: null,
      text: "",
      due: false,
      focused: 0,
    });
    setShared("mp.askFocus", 0);
    const real = InputState.new;
    let drawing = false;
    let made = 0;
    let focused = 0;
    let released = false;
    const change: (() => void)[] = [];
    const values: string[] = [];
    InputState.new = (o: { value?: string }) => {
      if (drawing)
        throw new Error("InputState.new(...) cannot run during render");
      made++;
      released = false;
      let value = o.value ?? "";
      values.push(value);
      return {
        value: () => {
          if (released) throw new Error("this input state has been released");
          return value;
        },
        set_value: (v: string) => {
          value = v;
          for (const f of change) f();
        },
        on: (e: string, f: () => void) => {
          if (e === "change") change.push(f);
        },
        focus: () => {
          if (drawing) throw new Error("focus() cannot run during render");
          focused++;
        },
      };
    };
    const timers: ((cx: unknown) => void)[] = [];
    const cx = {
      notify: () => {},
      timer: {
        after: (_ms: number, f: (cx: unknown) => void) => timers.push(f),
      },
    };
    const draw = () => {
      drawing = true;
      try {
        d.askBox({}, cx);
      } finally {
        drawing = false;
      }
      for (const f of timers.splice(0)) f(cx);
    };
    try {
      draw();
      draw();
      expect(made).toBe(1);
      expect(focused).toBe(0);
      setShared("mp.askFocus", 5);
      draw();
      draw();
      expect(focused).toBe(1);
      // biome-ignore lint/suspicious/noExplicitAny: the page's own state
      (globalThis as any).__fvAsk.input.set_value("half an ask");
      change.length = 0;
      released = true;
      draw();
      expect(values).toEqual(["", "half an ask"]);
    } finally {
      InputState.new = real;
    }
  });

  it("its call makes an Intake in the real command, whatever the words look like", async () => {
    const root = join(base, "demo");
    mkdirSync(root);
    const git = (...a: string[]) => spawnSync("git", a, { cwd: root });
    git("init", "-q", "-b", "main");
    commission(root);
    registerSpacedock({ fleetHome, spacedock: { name: "demo", path: root } });
    const d = await load("dashboard.js");
    const lib = await load("lib.js");
    for (const words of ["--from the About page, drop the typo", "--task"]) {
      const c = d.askCall(sd, words, false);
      const args = lib.buildEngineArgs(c.positional, c.options).slice(1);
      expect(
        isApprovalAsk(args, { cwd: base, env: { FLEET_COMMANDER_TASK: "T" } }),
      ).toBe(false);
      const err: string[] = [];
      const code = await runAskCommand(args, {
        out: () => {},
        err: (l) => err.push(l),
        cwd: base,
      });
      expect(err).toEqual([]);
      expect(code).toBe(0);
      const task = requirePlan(root)
        .items.filter((i) => i.level === "task")
        .at(-1);
      expect(task?.detail?.ask).toBe(words);
    }
  });
});
