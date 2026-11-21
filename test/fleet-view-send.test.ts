import { beforeEach, describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { type ExecResult, setExecHandler } from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
const load = (f: string) => import(pathToFileURL(joinPath(p, modDir, f)).href);

interface Call {
  command: string;
  args: string[];
  options?: Record<string, unknown>;
}
const calls: Call[] = [];
beforeEach(() => {
  calls.length = 0;
  setExecHandler(async (command, args, options) => {
    calls.push({ command, args: args ?? [], options });
    return { code: 0, stdout: "", stderr: "" } as ExecResult;
  });
  // lib.js keeps the map it first saw: fill that one, so the test also works when another file loaded it first.
  const g = globalThis as Record<string, unknown>;
  if (!g.__fvSpacedocks) g.__fvSpacedocks = new Map();
  const cache = g.__fvSpacedocks as Map<string, unknown>;
  cache.clear();
  cache.set("local:demo", {
    slug: "local:demo",
    name: "demo",
    fleet: "local",
    path: joinPath(p, "work", "demo"),
  });
});

describe("V24: say has fleetctl's shape", () => {
  it("sends `say <to> <text> --from <human> --root <path>`", async () => {
    const lib = await load("lib.js");
    await lib.say("local:demo", "alice", "need review");
    expect(calls[0]?.args).toEqual([
      "say",
      "alice",
      "need review",
      "--from",
      lib.HUMAN_NAME,
      "--root",
      joinPath(p, "work", "demo"),
    ]);
  });
  it("uses --task (never --thread, which takes a message id) for a task and `all` when nobody is named", async () => {
    const lib = await load("lib.js");
    await lib.say("local:demo", undefined, "hi", 12);
    const a = calls[0]?.args ?? [];
    expect(a.slice(0, 3)).toEqual(["say", "all", "hi"]);
    expect(a).not.toContain("--thread");
    expect(a[a.indexOf("--task") + 1]).toBe("12");
    for (const bad of ["--to", "--as", "--p"]) expect(a).not.toContain(bad);
  });
  it("goes to another fleet with --fleet before the verb", async () => {
    const lib = await load("lib.js");
    (
      (globalThis as Record<string, unknown>).__fvSpacedocks as Map<
        string,
        unknown
      >
    ).set("box:x", { slug: "box:x", name: "x", fleet: "box", path: "/r" });
    await lib.say("box:x", "bob", "yo");
    expect(calls[0]?.args.slice(0, 4)).toEqual([
      "--fleet",
      "box",
      "say",
      "bob",
    ]);
  });
  it("no screen calls say with the old shape", () => {
    for (const f of readdirSync(modDir).filter((n) => n.endsWith(".js"))) {
      const src = readFileSync(joinPath(p, modDir, f), "utf8");
      expect(src.includes('hp(["say"')).toBe(false);
      expect(src.includes('hpDo(["say"')).toBe(false);
    }
  });
});

describe("V25: a secret goes on standard input", () => {
  it("hp passes `input` as stdin and never as an argument", async () => {
    const lib = await load("lib.js");
    await lib.hp(
      ["secret", "set", "wiz1", "-"],
      { kind: "github" },
      1000,
      "s3cr3t-value",
    );
    expect(calls[0]?.args).toEqual([
      "secret",
      "set",
      "wiz1",
      "-",
      "--kind",
      "github",
    ]);
    expect(calls[0]?.options?.stdin).toBe("s3cr3t-value");
    expect(JSON.stringify(calls[0]?.args)).not.toContain("s3cr3t-value");
  });
  it("the screens pass no --value", () => {
    for (const f of ["secretwizard.js", "form.js"]) {
      const src = readFileSync(joinPath(p, modDir, f), "utf8");
      expect(src).not.toMatch(
        /\bvalue: (v\.password|r\.password|value \|\| undefined)/,
      );
    }
    const wiz = readFileSync(joinPath(p, modDir, "secretwizard.js"), "utf8");
    // The app's exec has no standard input: the value goes through a file fleetctl reads and deletes.
    expect(wiz).toContain('["secret", "set", name], { "value-file": file,');
    for (const bad of ["provider:", "scopes:", "expires:", "fields:"]) {
      expect(
        wiz.slice(
          wiz.indexOf('["secret", "set", name'),
          wiz.indexOf('["secret", "set", name') + 120,
        ),
      ).not.toContain(bad);
    }
  });
});

describe("V26: supervisor instructions name commands that exist", () => {
  it("none of the texts use hp, --as or --to", async () => {
    const nt = await load("nudgetext.js");
    const texts: string[] = [
      nt.unblockedText({ id: "T1", title: "t" }),
      nt.leaseText({ id: "T1", title: "t" }),
      nt.stuckText(5, "alice"),
      nt.epicText([{ id: "E1", title: "e" }], "E1"),
      nt.newTasksText(["T1"]),
      nt.idleReadyText([{ id: "T1", title: "t" }]),
      nt.planHint([{ id: "E1", title: "e" }]),
      nt.answerHint("alice"),
      nt.restartHint("alice"),
    ];
    for (const t of texts) {
      expect(t).not.toMatch(/\bhp\b/);
      expect(t).not.toMatch(/--as\b|--to\b|--reason\b|--pool\b/);
    }
    const cmds = texts.join("\n").match(/fleetctl (\w+)( \w+)?/g) ?? [];
    expect(cmds.length).toBeGreaterThan(5);
    for (const c of cmds)
      expect(c).toMatch(
        /fleetctl (task (show|list|start|add)|report|say|inbox)/,
      );
  });
  it("supervisor.js types no hp command", () => {
    const src = readFileSync(joinPath(p, modDir, "supervisor.js"), "utf8");
    expect(src).not.toMatch(
      /hc\(\["send"[^\n]*\bhp (task|ready|say|inbox|epic)\b/,
    );
    expect(src).not.toMatch(/hp\(\["say"/);
  });
});
