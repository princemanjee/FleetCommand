// Task P10.SS1.SH1.T66: the Security tab shows and copies a secret's value in the window. The value is read
// through `fleetctl secret get` (on the machine that holds it), shown for 30 seconds, copied with the clipboard
// cleared after 30 seconds if it still holds it, and never put in a message, a toast or a command line.
// No fleetctl runs: the exec is intercepted.
import { beforeEach, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { setExecHandler } from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const dir = (f: string) =>
  pathToFileURL(joinPath(p, import.meta.dir, "..", "mods", "fleet-view", f))
    .href;
const lib = await import(dir("lib.js"));
const r = await import(dir("secretreveal.js"));

const VALUE = "sk-throwaway-T66-value";
const calls: string[][] = [];
function answer(
  by: Record<string, { code: number; stdout?: string; stderr?: string }>,
) {
  calls.length = 0;
  setExecHandler(async (_c, args) => {
    const a = (args ?? []).map(String);
    const at = a.indexOf("--fleet");
    const fleet = at < 0 ? "local" : (a[at + 1] as string);
    calls.push(a);
    const x = by[fleet] ?? { code: 1, stderr: "no answer" };
    return { code: x.code, stdout: x.stdout ?? "", stderr: x.stderr ?? "" };
  });
}
function fakeCx() {
  let clip: string | undefined;
  const timers: { ms: number; fn: (cx: unknown) => void }[] = [];
  const cx = {
    notify() {},
    timer: {
      after: (ms: number, fn: (cx: unknown) => void) => timers.push({ ms, fn }),
    },
    write_to_clipboard: (t: string) => {
      clip = t;
    },
    read_from_clipboard: () => clip,
  };
  return { cx, timers, clip: () => clip };
}

beforeEach(() => {
  r.hideAll();
  r._state.missing.clear();
  r._state.problem.clear();
});

describe("readSecretValue reads through fleetctl secret get", () => {
  it("returns the value of a local secret and runs only `secret get <name>`", async () => {
    answer({ local: { code: 0, stdout: `${VALUE}\n` } });
    const v = await lib.readSecretValue("t66", "local");
    expect(v).toEqual({ ok: true, value: VALUE });
    expect(calls.at(-1)?.slice(-3)).toEqual(["secret", "get", "t66"]);
    expect(calls.at(-1)).not.toContain("--fleet");
  });
  it("reads a Mac secret through the Mac (--fleet)", async () => {
    answer({ "mac-studio": { code: 0, stdout: `${VALUE}\n` } });
    const v = await lib.readSecretValue("t66", "mac-studio");
    expect(v.value).toBe(VALUE);
    expect(calls.at(-1)).toContain("--fleet");
    expect(calls.at(-1)).toContain("mac-studio");
  });
  it("says no value stored when the store has none, and never returns stdout on a failure", async () => {
    answer({
      local: {
        code: 1,
        stdout: VALUE,
        stderr:
          "fleetctl secret get: the value for t66 is missing from the operating system's secret store",
      },
    });
    const v = await lib.readSecretValue("t66", "local");
    expect(v).toEqual({ ok: false, missing: true, err: "no value stored" });
    expect(JSON.stringify(v)).not.toContain(VALUE);
  });
  it("a locked store is an error that names the cause, not the value", async () => {
    answer({
      local: {
        code: 1,
        stdout: VALUE,
        stderr:
          "fleetctl secret get: the OS store would not give the value: User interaction is not allowed. (code: -25308)",
      },
    });
    const v = await lib.readSecretValue("t66", "local");
    expect(v.ok).toBe(false);
    expect(v.err).toContain("-25308");
    expect(JSON.stringify(v)).not.toContain(VALUE);
  });
});

describe("Show", () => {
  it("shows the value, then hides it after 30 seconds", async () => {
    answer({ local: { code: 0, stdout: VALUE } });
    const f = fakeCx();
    const s = { name: "t66" };
    expect((await r.showSecret(s, f.cx)).ok).toBe(true);
    expect(r.shownValue(s)).toBe(VALUE);
    expect(f.timers[0]?.ms).toBe(30000);
    f.timers[0]?.fn(f.cx);
    expect(r.shownValue(s)).toBeNull();
  });
  it("hides when the page changes", async () => {
    answer({ local: { code: 0, stdout: VALUE } });
    const f = fakeCx();
    await r.showSecret({ name: "t66" }, f.cx);
    r.hideAll();
    expect(r.shownValue({ name: "t66" })).toBeNull();
  });
  it("a secret with no stored value says so and shows nothing", async () => {
    answer({
      local: {
        code: 1,
        stderr:
          "the value for t66 is missing from the operating system's secret store",
      },
    });
    const s = { name: "t66" };
    const res = await r.showSecret(s, fakeCx().cx);
    expect(res.ok).toBe(false);
    expect(r.hasNoValue(s)).toBe(true);
    expect(r.shownValue(s)).toBeNull();
  });
  it("a Mac secret is read through the Mac and kept apart from a PC secret of the same name", async () => {
    answer({
      "mac-studio": { code: 0, stdout: "mac-value" },
      local: { code: 0, stdout: "pc-value" },
    });
    const f = fakeCx();
    await r.showSecret({ name: "k", fleet: "mac-studio" }, f.cx);
    expect(r.shownValue({ name: "k", fleet: "mac-studio" })).toBe("mac-value");
    expect(r.shownValue({ name: "k" })).toBeNull();
  });
});

describe("Copy", () => {
  it("puts the value on the clipboard and clears it after 30 seconds when it still holds it", async () => {
    answer({ local: { code: 0, stdout: VALUE } });
    const f = fakeCx();
    expect((await r.copySecret({ name: "t66" }, f.cx)).ok).toBe(true);
    expect(f.clip()).toBe(VALUE);
    expect(f.timers[0]?.ms).toBe(30000);
    f.timers[0]?.fn(f.cx);
    expect(f.clip()).toBe("");
  });
  it("leaves the clipboard alone when something else was copied since", async () => {
    answer({ local: { code: 0, stdout: VALUE } });
    const f = fakeCx();
    await r.copySecret({ name: "t66" }, f.cx);
    f.cx.write_to_clipboard("something else");
    f.timers[0]?.fn(f.cx);
    expect(f.clip()).toBe("something else");
  });
  it("copies nothing and reports no value stored for a secret with none", async () => {
    answer({
      local: {
        code: 1,
        stderr:
          "the value for t66 is missing from the operating system's secret store",
      },
    });
    const f = fakeCx();
    const res = await r.copySecret({ name: "t66" }, f.cx);
    expect(res.ok).toBe(false);
    expect(f.clip()).toBeUndefined();
    expect(JSON.stringify(res)).not.toContain(VALUE);
  });
});

describe("the value goes nowhere else", () => {
  it("is never in a command line, a result message or the toast text of the window", async () => {
    answer({ local: { code: 0, stdout: VALUE } });
    const f = fakeCx();
    const a = await r.showSecret({ name: "t66" }, f.cx);
    const b = await r.copySecret({ name: "t66" }, f.cx);
    expect(JSON.stringify([a, b, calls])).not.toContain(VALUE);
  });
});

describe("the edit dialog's value box", () => {
  it("shows the value masked with an eye toggle instead of the word unchanged", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(
      joinPath(
        p,
        import.meta.dir,
        "..",
        "mods",
        "fleet-view",
        "secretwizard.js",
      ),
      "utf8",
    );
    expect(src).not.toContain('"unchanged"');
    expect(src).toContain("readSecretValue(e.name, e.fleet)");
    expect(src).toContain('"eye-off"');
    expect(src).toContain("set_masked");
  });

  it("Show and Copy await the read inside cx.spawn: a cx kept across an await is refused by the window", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(
      joinPath(p, import.meta.dir, "..", "mods", "fleet-view", "secrets.js"),
      "utf8",
    );
    expect(src).toMatch(
      /function doShow\(s, cx\) \{\s*cx\.spawn\(async \(cx\)/,
    );
    expect(src).toMatch(
      /function doCopy\(s, cx\) \{\s*cx\.spawn\(async \(cx\)/,
    );
  });
});
