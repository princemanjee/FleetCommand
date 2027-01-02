// P36.SS12.SH1.T2: the faults the Register form's window trial showed. A hidden window (its Herdr home a temporary
// folder) on a throwaway fleet home drew real First Mate chat lines while it loaded; the run line said step 3 of 4 long
// after the run ended; the estimate said "1 files, 1 commits"; and the estimate's timer outlived the dialog.
import { afterAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { main } from "../src/cli.ts";
import { defineWorkflow, startRun } from "../src/project-runs.ts";
import * as mock from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
const mod = (f: string): Promise<Any> =>
  import(new URL(`../mods/fleet-view/${f}`, import.meta.url).href);
const lib = await mod("lib.js");
const line = await mod("projectrunline.js");
const registerForm = await mod("projectregisterform.js");
const formMod = await mod("form.js");

const restore = mock.keepModState();
const base = mkdtempSync(join(tmpdir(), "fc-register-faults-"));
const homeBefore = process.env.FLEET_HOME;
process.env.FLEET_HOME = join(base, "home");
afterAll(() => {
  restore();
  if (homeBefore === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = homeBefore;
  rmSync(base, { recursive: true, force: true });
});

async function cli(args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(
    args,
    (l) => out.push(l),
    (l) => err.push(l),
  );
  return { code, stdout: out.join("\n"), stderr: err.join("\n") };
}

describe("a proof window before fleetctl has named the fleet home", () => {
  const owner = ["", "Users", "nobody"].join("/"); // a made-up Mac home
  const chat = `${JSON.stringify({ type: "message", from: "ty", text: "a real line" })}\n`;

  it("reads nothing of the owner's own fleet home or chat", async () => {
    const asked: string[] = [];
    const answer = (path: string) => {
      asked.push(path);
      if (!path.startsWith(`${owner}/`)) return null; // only the owner's home holds files
      if (path.endsWith("/spacedocks.json"))
        return JSON.stringify([
          { name: "FleetCommand", path: `${owner}/FleetCommand` },
        ]);
      return path.endsWith("/chat.jsonl") ? chat : null;
    };
    mock.setHomes({ home: owner, appHome: "/tmp/fc-proof/app-home" });
    mock.setReadTextFileHandler(async (path) => answer(path));
    mock.setExecHandler(async (_c: string, args: string[] = []) => {
      const text = args[0] === "file" ? answer(String(args.at(-1))) : null;
      return text === null
        ? { code: 1, stdout: "", stderr: "" }
        : { code: 0, stdout: text, stderr: "" };
    });
    lib.resetStore();
    mock.resetSharedStore();
    try {
      expect(await lib.firstMateHomeCopy()).toBeNull();
      expect(await lib.localSpacedockPath("FleetCommand")).toBeNull();
      expect(await lib.localRegistry()).toEqual([]);
      expect(asked.filter((p) => p.startsWith(owner))).toEqual([]);
    } finally {
      mock.setHomes({ home: null, appHome: null });
      mock.resetReadTextFileHandler();
      lib.resetStore();
    }
  });
});

describe("the run line", () => {
  it("asks to be drawn again soon though a later, idle timer is waiting", async () => {
    let go = () => {};
    let held = false;
    defineWorkflow("faults", [
      {
        name: "wait",
        run: async () => {
          held = true;
          await new Promise<void>((r) => {
            go = r;
          });
          return "done";
        },
      },
    ]);
    const spawned: Promise<unknown>[] = [];
    const delays: number[] = [];
    const cx: Any = {
      spawn: (f: (cx: Any) => Promise<unknown>) => spawned.push(f(cx)),
      notify: () => {},
      timer: { after: (ms: number) => delays.push(ms) },
    };
    const draw = async () => {
      line.runLineState().at = 0;
      line.tickRuns(cx);
      await Promise.all(spawned.splice(0));
    };
    mock.setExecHandler((_c: string, args: string[] = []) => cli(args));
    lib.resetStore();
    line.resetRunLines();
    await draw(); // nothing runs: the next look is the idle one
    expect(delays).toEqual([line.IDLE_MS + 50]);

    mkdirSync(join(base, "demo"));
    const run = startRun({
      workflow: "faults",
      project: "demo",
      projectPath: join(base, "demo"),
    });
    for (let i = 0; i < 400 && !held; i++) await Bun.sleep(5);
    await draw();
    expect(delays.at(-1)).toBe(line.ACTIVE_MS + 50);
    go();
    await run;
  });
});

describe("the estimate", () => {
  it("says 1 file and 1 commit", async () => {
    const dir = join(base, "one");
    mkdirSync(dir);
    const git = (...a: string[]) => {
      const r = spawnSync("git", ["-C", dir, ...a], { encoding: "utf8" });
      if (r.status !== 0) throw new Error(r.stderr);
    };
    git("init", "-q");
    writeFileSync(join(dir, "README.md"), "x\n");
    git("add", "README.md");
    git(
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@x.invalid",
      "commit",
      "-qm",
      "i",
    );
    const r = await cli(["project", "scan", dir, "--estimate"]);
    expect(r.stderr).toBe("");
    expect(r.stdout).toContain("Quick (default): 1 file, 1 commit, about");
    expect(r.stdout).toContain("Deep: 1 file, 1 commit, about");
  });
});

describe("the GitHub list on a throwaway fleet home", () => {
  it("never asks the installed gh, so no private name is listed", async () => {
    // A `gh` on PATH stands for the installed one, signed in to an account with a private repository.
    const bin = join(base, "bin");
    mkdirSync(bin, { recursive: true });
    const answer =
      '[{"nameWithOwner":"someone/secret","visibility":"PRIVATE","url":"u"}]';
    writeFileSync(join(bin, "gh"), `#!/bin/sh\necho '${answer}'\n`, {
      mode: 0o755,
    });
    writeFileSync(join(bin, "gh.cmd"), `@echo ${answer}\r\n`);
    const path = process.env.PATH;
    const given = process.env.FLEETCTL_GH;
    process.env.PATH = `${bin}${delimiter}${path}`;
    delete process.env.FLEETCTL_GH;
    try {
      const r = await cli(["project", "candidates", "--github", "--json"]);
      const github = JSON.parse(r.stdout).github;
      expect(github.repositories).toEqual([]);
      expect(github.problem).toBe(
        "not asked: this fleet home is a temporary one",
      );
    } finally {
      process.env.PATH = path;
      if (given !== undefined) process.env.FLEETCTL_GH = given;
    }
  });
});

describe("the Register dialog", () => {
  it("stops its estimate timer when it closes", () => {
    let running = 0;
    const cx: Any = {
      spawn: () => {},
      notify: () => {},
      timer: {
        every: () => {
          running++;
          return {
            cancel: () => {
              running--;
            },
          };
        },
      },
    };
    const form = new formMod.Form();
    form.p = { kind: "project-register" };
    registerForm.declaration.load(form, cx, () => {});
    expect(running).toBe(1);
    form.gone?.();
    expect(running).toBe(0);
  });
});
