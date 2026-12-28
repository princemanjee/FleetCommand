// Task P30.SS1.SH1.T120: the status bar and the Dashboard show what `fleetctl limits --json` read, and say why a limit
// was not read instead of asking for a login nobody needs. The readings are made up.
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  resetSharedStore,
  setExecHandler,
  sharedStore,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const dir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
const url = (f: string) => pathToFileURL(joinPath(p, dir, f)).href;
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;

let lib: Any;
let side: Any;
let limits: Any;
beforeAll(async () => {
  resetSharedStore();
  lib = await import(url("lib.js"));
  side = await import(url("sidebar.js"));
  limits = await import(url("limitstext.js"));
});
beforeEach(() => {
  resetSharedStore();
  lib.resetReads();
});
afterAll(() => {
  resetSharedStore();
  setExecHandler(null as Any);
});

const NOW = Date.now();
const at = (ms: number) => new Date(ms).toISOString();
const DAY = 86_400_000;
const week = (used: number) => ({
  used,
  left: 100 - used,
  resets_at: at(NOW + 2 * DAY),
});
const READ = {
  claude: {
    ok: true,
    five_hour: null,
    seven_day: week(84),
    models: [{ name: "Fable", ...week(90) }],
    at: at(NOW - 30_000),
  },
  codex: {
    ok: false,
    err: "Codex is signed in with an API key, which has no usage windows.",
  },
};

describe("the pages read the limits (P30.SS1.SH1.T120)", () => {
  const load = async () => {
    const jobs: Promise<unknown>[] = [];
    const cx = {
      notify: () => {},
      spawn: (f: (cx: Any) => Promise<unknown>) => jobs.push(f(cx)),
    };
    side.Sidebar.prototype.loadLimits.call({}, cx);
    await Promise.all(jobs);
  };

  it("asks fleetctl for them and shows what it read", async () => {
    const calls: string[][] = [];
    setExecHandler(async (_cmd, args) => {
      calls.push((args ?? []).map(String));
      return { code: 0, stdout: JSON.stringify(READ), stderr: "" };
    });
    await load();
    expect(calls.filter((c) => c.includes("limits"))).toEqual([
      ["limits", "--json"],
    ]);
    const [claude, codex] = side
      .limitRows(NOW)
      .map((r: Any) => side.limitText(r, NOW));
    expect(claude.text).toBe("Claude week 16% left");
    expect(claude.tip).toContain("Fable week: 10% left");
    expect(codex.text).toBe("Codex limit: not read");
    expect(codex.tip).toContain("API key");
    expect(codex.signedOut).toBe(false);
  });

  it("reads nothing for demo data or another layout", async () => {
    const calls: unknown[] = [];
    setExecHandler(async (_cmd, args) => {
      calls.push(args);
      return { code: 0, stdout: JSON.stringify(READ), stderr: "" };
    });
    sharedStore.set("mp.demo", true);
    await load();
    sharedStore.delete("mp.demo");
    sharedStore.set("layout", "someone-elses");
    await load();
    expect(calls).toEqual([]);
    expect(sharedStore.get("mp.limits")).toBeUndefined();
  });

  it("a read that failed keeps the last figure, which says its age", async () => {
    const old = {
      ...READ,
      claude: { ...READ.claude, at: at(NOW - 3 * 3_600_000) },
    };
    sharedStore.set("mp.limits", old);
    setExecHandler(async () => ({ code: 1, stdout: "", stderr: "no" }));
    await load();
    expect(side.limitText(side.limitRows(NOW)[0], NOW).text).toBe(
      "Claude week 16% left, read 3 h ago",
    );
  });
});

describe("what the figures say (P30.SS1.SH1.T120)", () => {
  it("only a signed-out program asks for a login", () => {
    const out = limits.limitPanel(
      {
        claude: { ok: false, err: "Claude Code: no answer in 20 s." },
        codex: { ok: false, err: "Codex is not signed in.", signed_out: true },
      },
      { now: NOW },
    );
    expect(out.rows.map((r: Any) => r.text)).toEqual([
      "Claude limit: not read",
      "Codex log in",
    ]);
    expect(out.rows[0].tip).toContain("no answer in 20 s");
  });

  it("a figure whose age is not known is not shown as new", () => {
    sharedStore.set("mp.limits", {
      ...READ,
      claude: { ...READ.claude, at: null, undated: true },
      checked: NOW,
    });
    const f = side.limitText(side.limitRows(NOW)[0], NOW);
    expect(f.text).toBe("Claude week 16% left, age not known");
    expect(f.stale).toBe(true);
  });

  it("the Dashboard has a bar for each window", () => {
    expect(
      limits
        .limitPanel(READ, { now: NOW })
        .rows.map((r: Any) => r.label ?? r.text),
    ).toEqual(["Claude week", "Claude Fable week", "Codex limit: not read"]);
  });
});
