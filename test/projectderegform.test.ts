// P37.SS11.SH1.T1: the De-register dialog, driven through the real Form class against the real fleetctl in a throwaway
// fleet home and repository. The terminal core is a stand-in on its own socket (it can list agents and start none) and
// GitHub's answer is forced, so no real machine, agent or repository is touched.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { commission } from "../src/commission.ts";
import { readSpacedockRegistry } from "../src/fleet-home.ts";
import { PROTOCOL_GENERATION } from "../src/herdr/types.ts";
import {
  keepModState,
  resetSharedStore,
  setExecHandler,
  setProps,
  setRecordElements,
} from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;

const root = join(import.meta.dir, "..");
const cli = join(root, "src", "cli.ts");
const mod = (f: string) =>
  pathToFileURL(join(root, "mods", "fleet-view", f)).href;
const base: Any = await import(["gpui", "base"].join("-"));
const restore = keepModState();
const made = base.InputState.new;

const ops = (el: Any): [string, Any[]][] => el?.__ops ?? [];
const arg = (el: Any, name: string) =>
  ops(el).find(([n]) => n === name)?.[1]?.[0];
const kids = (el: Any): Any[] =>
  ops(el).flatMap(([n, a]) =>
    n === "child" ? [a[0]] : n === "children" ? a[0] : [],
  );
const all = (el: Any): Any[] => [el, ...kids(el).flatMap(all)];
const button = (f: Any) =>
  all(f.render()).find((e) => arg(e, "id") === "mp-f-ok");
/** Grey: the window's button that is off has no click. */
const grey = (f: Any) => !arg(button(f), "on_click");

describe("the De-register dialog", () => {
  let dir: string;
  let home: string;
  let repo: string;
  let server: net.Server;
  let form: Any;
  let pure: Any;
  let env: NodeJS.ProcessEnv;
  let waiting: Promise<unknown>[] = [];
  const calls: string[][] = [];

  const cx: Any = {
    notify: () => {},
    spawn: (f: Any) => {
      waiting.push(Promise.resolve(f(cx)));
    },
    focus_handle: () => ({}),
    timer: { after: () => {}, every: () => ({ cancel() {} }) },
  };
  const settle = async () => {
    while (waiting.length) await Promise.all(waiting.splice(0));
  };

  const run = (command: string, args: string[], cwd?: string) =>
    new Promise<{ code: number; stdout: string; stderr: string }>((done) => {
      const p = spawn(command, args, {
        cwd,
        env,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      p.stdout.on("data", (d) => {
        stdout += d;
      });
      p.stderr.on("data", (d) => {
        stderr += d;
      });
      p.on("close", (code) => done({ code: code ?? 1, stdout, stderr }));
    });
  const fleetctl = (args: string[]) => run(process.execPath, [cli, ...args]);

  const git = (...args: string[]) => {
    const r = spawnSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args],
      { cwd: repo, encoding: "utf8" },
    );
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  };

  beforeAll(async () => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "fc-dereg-form-")));
    home = join(dir, "home");
    repo = join(dir, "demo");
    mkdirSync(repo);
    const socket =
      process.platform === "win32"
        ? `\\\\.\\pipe\\dereg-form-${process.pid}`
        : join("/tmp", `dereg-form-${process.pid}.sock`);
    server = net.createServer((s) => {
      s.on("error", () => {});
      let had = "";
      s.on("data", (d) => {
        had += d;
        const lines = had.split("\n");
        had = lines.pop() as string;
        for (const l of lines) {
          const { id, method } = JSON.parse(l);
          const result =
            method === "terminal.list"
              ? {
                  terminals: [
                    {
                      address: "t1",
                      name: "cmd-P1.SS1.SH1.T1",
                      state: "running",
                      status: { state: "working" },
                      created_ms: 0,
                      turn: 1,
                      cwd: "/nowhere",
                      labels: {
                        "fleet.class": "claude-code",
                        "fleet.task": "P1.SS1.SH1.T1",
                        "fleet.spacedock": "demo",
                      },
                    },
                  ],
                }
              : method === "hello"
                ? { generation: PROTOCOL_GENERATION }
                : null;
          const answer = result
            ? { result }
            : { error: { code: -1, message: "the stand-in starts nothing" } };
          s.write(`${JSON.stringify({ jsonrpc: "2.0", id, ...answer })}\n`);
        }
      });
    });
    await new Promise<void>((ready) => server.listen(socket, ready));
    env = {
      ...process.env,
      FLEET_HOME: home,
      HC_SOCKET: socket,
      FLEETCTL_REPO_VISIBILITY: "public",
      FLEET_AGENT: "",
    };

    git("init", "-q", "-b", "main");
    writeFileSync(join(repo, "a.txt"), "a");
    git("add", "a.txt");
    git("commit", "-q", "-m", "first");
    git("switch", "-q", "-c", "fleet/cmd/P9.T9");
    writeFileSync(join(repo, "b.txt"), "b");
    git("add", "b.txt");
    git("commit", "-q", "-m", "second");
    git("switch", "-q", "main");
    commission(repo, { fleetHome: home });

    resetSharedStore();
    setExecHandler(
      async (_c, args = []) => {
        calls.push([...args]);
        return fleetctl(args);
      },
      { raw: true },
    );
    base.InputState.new = (o: Any = {}) => {
      let value = String(o.value ?? "");
      const on: Record<string, Any> = {};
      return {
        value: () => value,
        set_value: (x: string) => {
          value = x;
          on.change?.(null, cx);
        },
        on: (name: string, f: Any) => {
          on[name] = f;
        },
        focus: () => {},
        set_masked: () => {},
      };
    };
    setRecordElements(true);
    form = await import(mod("form.js"));
    pure = await import(mod("projectderegform.js"));
  });

  afterAll(() => {
    base.InputState.new = made;
    setRecordElements(false);
    setExecHandler(async () => ({ code: 0, stdout: "", stderr: "" }));
    restore();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });

  async function open() {
    const f = new form.Form();
    setProps({ kind: "project-deregister", project: "local:demo" });
    f.init(cx);
    return f;
  }
  const field = (f: Any, key: string) =>
    f.spec.fields.find((x: Any) => x.key === key);

  it("reads the lines of --check, and nothing else as a check", () => {
    expect(
      pure.parseCheck(
        "demo: /x\nrepository: not known to be private (no GitHub origin)\nagents at work: not known (no core)\nMissions in progress: 1\n  P1.T1  The login page\nfinished branches not on main: 0",
      ),
    ).toEqual({
      repository: "not known to be private (no GitHub origin)",
      agents: "not known: no core",
      missions: ["P1.T1 · The login page"],
      branches: [],
    });
    expect(pure.parseCheck("usage: fleetctl project")).toBeNull();
  });

  it("is grey while checking, then shows what was found and what will happen", async () => {
    const f = await open();
    expect(f.spec.title).toBe("De-register demo");
    expect(field(f, "found").text).toBe("Checking the project…");
    f.inputs.name.set_value("demo");
    expect(grey(f)).toBe(true);
    f.inputs.name.set_value("");
    await settle();
    expect(field(f, "repo").label).toBe("Repository: public");
    expect(field(f, "repo").text).toContain(
      "will NOT be pushed without your answer",
    );
    const found = field(f, "found").text;
    expect(found).toContain("Agents at work: 1\n  • cmd-P1.SS1.SH1.T1");
    expect(found).toContain(
      "Finished branches not on main: 1\n  • fleet/cmd/P9.T9",
    );
    expect(field(f, "steps").text).toContain(
      "2. Each agent is told to commit and stop",
    );
    expect(field(f, "kept").text).toContain("leaves this window completely");
  });

  it("turns Confirm on for the exact name only, and Enter does nothing until then; a form with no load and no ready is as it was", async () => {
    const f = await open();
    await settle();
    for (const typed of ["", "dem", "Demo", "demo ", "demo2"]) {
      f.inputs.name.set_value(typed);
      expect(grey(f)).toBe(true);
    }
    calls.length = 0;
    f.submit(cx);
    await settle();
    expect(calls.filter((a) => a.includes("--confirm"))).toEqual([]);
    expect(f.error).toBe("");
    f.inputs.name.set_value("demo");
    expect(grey(f)).toBe(false);

    // A declared form with neither hook.
    form.declareForm("dereg-plain", {
      spec: () => ({
        title: "Plain",
        submit: "Save",
        fields: [{ key: "a", label: "A" }],
      }),
    });
    const plain = new form.Form();
    plain.p = { kind: "dereg-plain" };
    plain.values = {};
    plain.inputs = {};
    plain.data = { projects: [], machines: [], secrets: [] };
    plain.build(cx);
    expect(grey(plain)).toBe(false);
    plain.submit(cx);
    expect(plain.error).toBe("Required: A");
    (globalThis as Any).__fvForms.delete("dereg-plain");
  });

  it("Confirm starts the run, which goes to Stopping agents", async () => {
    const f = await open();
    await settle();
    f.inputs.name.set_value("demo");
    calls.length = 0;
    expect(await f.save()).toBeNull();
    expect(calls.find((a) => a.includes("--confirm"))).toEqual([
      "project",
      "deregister",
      "demo",
      "--confirm",
      "demo",
    ]);
    const listed = await fleetctl(["project", "runs", "--json"]);
    const [started] = JSON.parse(listed.stdout).runs;
    expect(started.steps[0]).toMatchObject({ name: "Start", state: "done" });
    expect(started.steps[1].name).toBe("Stopping agents");
    expect(readSpacedockRegistry(home)[0]?.status).toBe("de-registering");
  });
});
