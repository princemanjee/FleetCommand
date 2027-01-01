// Plan task P1.SS2.SH1.T2: the screen commands that were marked planned in docs/verb-map.json and
// now have a fleetctl command. Each is checked twice: the fleetctl command against the shape the
// verb map gives, and the screens' own call (hp() in mods/fleet-view/lib.js) against the real CLI.
// Everything runs in a throwaway repository and fleet home; no herdr-core is started or reached.
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  setDefaultTimeout,
} from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { commission } from "../src/commission.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import { planPath, validatePlan } from "../src/plan-store.ts";
import {
  listSecrets,
  type SecretBackend,
  storeSecret,
} from "../src/secret-store.ts";
import {
  type ExecResult,
  resetSharedStore,
  setExecHandler,
} from "./herdr-mod-mock.ts";

// Most tests here start the real CLI several times; on a loaded PC "report daily --all" took more
// than Bun's 5 s default when the file ran alone (task P10.SS1.SH1.T161). Same limit as `bun run test`.
setDefaultTimeout(120_000);

interface EngineResult {
  ok: boolean;
  out: string;
  json: unknown;
  err: string;
}
interface Call {
  positional: string[];
  options: Record<string, unknown>;
}
interface Lib {
  hp: (
    positional: unknown[],
    options?: Record<string, unknown>,
  ) => Promise<EngineResult>;
  toFleetctlCalls: (
    positional: unknown[],
    options: Record<string, unknown>,
    resolve: (p: string) => unknown,
  ) => Call[];
  engineHas: (...positional: string[]) => boolean;
  formAvailable: (kind: string) => boolean;
  isReadCall: (positional: string[]) => boolean;
  listProjects: () => Promise<Array<{ slug: string; name: string }>>;
  clearSpacedockCache: () => void;
}
interface VerbRow {
  hp: string;
  status: string;
}

const p = { platform: process.platform as Platform };
const root = joinPath(p, import.meta.dir, "..");
const cliPath = joinPath(p, root, "src", "cli.ts");
const modDir = joinPath(p, root, "mods", "fleet-view");
const verbs = (
  JSON.parse(
    readFileSync(joinPath(p, root, "docs", "verb-map.json"), "utf8"),
  ) as { commands: VerbRow[] }
).commands;

/** A value store that keeps nothing: the tests never touch the operating system's own. */
const noStore: SecretBackend = {
  set: async () => {},
  get: async () => null,
  remove: async () => false,
};

const T1 = "P1.SS1.SH1.T1";
const T2 = "P1.SS1.SH1.T2";
const T3 = "P1.SS1.SH1.T3";

describe("screen commands that were planned (plan task P1.SS2.SH1.T2)", () => {
  let base: string;
  let home: string;
  let repo: string;
  let lib: Lib;
  let slug: string;
  const calls: string[][] = [];

  const fleetctl = (args: string[]): ExecResult => {
    const r = spawnSync(process.execPath, [cliPath, ...args], {
      encoding: "utf8",
      env: { ...process.env, FLEET_HOME: home, FLEET_AGENT: "" },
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
  const git = (dir: string, ...a: string[]) => {
    const r = spawnSync(
      "git",
      [
        "-C",
        dir,
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@example.invalid",
        ...a,
      ],
      { encoding: "utf8" },
    );
    if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const task = (id: string): Record<string, unknown> => {
    const list = JSON.parse(must(["task", "list", "--json"])) as Array<
      Record<string, unknown>
    >;
    return list.find((x) => x.id === id) ?? {};
  };

  beforeAll(async () => {
    base = realpathSync(mkdtempSync(joinPath(p, tmpdir(), "fc-screen-cmd-")));
    home = joinPath(p, base, "fleet");
    repo = joinPath(p, base, "app");
    mkdirSync(repo, { recursive: true });
    git(repo, "init", "-q", "-b", "main");
    writeFileSync(joinPath(p, repo, "a.txt"), "one\n");
    git(repo, "add", "a.txt");
    git(repo, "commit", "-q", "-m", "i");
    commission(repo, { fleetHome: home });
    must(["plan", "init"]);
    must(["plan", "add", "--level", "epic", "--title", "e"]);
    must([
      "plan",
      "add",
      "--level",
      "feature",
      "--parent",
      "P1",
      "--title",
      "f",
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
    ]);
    must(["task", "add", "--title", "first", "--parent", "P1.SS1.SH1"]);
    must([
      "task",
      "add",
      "--title",
      "second",
      "--parent",
      "P1.SS1.SH1",
      "--after",
      T1,
    ]);
    must(["task", "add", "--title", "third", "--parent", "P1.SS1.SH1"]);
    must(["agent", "join", "alice"]);
    must(["agent", "join", "bob"]);

    lib = (await import(
      pathToFileURL(joinPath(p, modDir, "lib.js")).href
    )) as Lib;
    resetSharedStore();
    lib.clearSpacedockCache();
    setExecHandler(async (_cmd, args = []) => {
      calls.push([...args]);
      if (args[0] === "fleet" && args[1] === "ls")
        return { code: 1, stdout: "", stderr: "no core" }; // never touch a live core
      return fleetctl(args);
    });
    slug = (await lib.listProjects()).find((s) => s.name === "app")?.slug ?? "";
    expect(slug).not.toBe("");
  });

  afterAll(() => {
    rmSync(base, { recursive: true, force: true });
  });

  it("the verb map marks them implemented", () => {
    const status = (hp: string) => verbs.find((r) => r.hp === hp)?.status;
    for (const hp of [
      "approve",
      "reject",
      "usage",
      "report daily",
      "secret unshare",
      "task note",
      "task assign",
      "task handoff",
      "task rm",
      "project attach",
      "project detach",
      "worktree diff",
    ])
      expect(`${hp}: ${status(hp)}`).toBe(`${hp}: implemented`);
  });

  it("the rows left planned keep their controls hidden", () => {
    for (const [a, b] of [
      ["vm", "add"],
      ["vm", "set"],
      ["vm", "sudo"],
      ["vm", "password"],
      ["vm", "trust"],
      ["mr", "show"],
      ["mr", "approve"],
      ["mr", "comment"],
    ] as const) {
      expect(`${a} ${b}: ${lib.engineHas(a, b)}`).toBe(`${a} ${b}: false`);
      expect(verbs.find((r) => r.hp === `${a} ${b}`)?.status).toBe("planned");
    }
    expect(lib.engineHas("maintain")).toBe(false);
    expect(verbs.find((r) => r.hp === "maintain")?.status).toBe("planned");
    for (const kind of [
      "vm-add",
      "vm-import",
      "vm-edit",
      "vm-sudo",
      "vm-password",
    ])
      expect(lib.formAvailable(kind)).toBe(false);
  });

  it("task note: `ok`, and the note is kept on the task with its time and author", async () => {
    expect(
      must(["task", "note", T1, "from the command", "--by", "alice"]),
    ).toBe("ok");
    const r = await lib.hp(["task", "note", T1, "Comment on a.txt:1: why?"], {
      p: slug,
      as: "ty",
    });
    expect(r.err).toBe("");
    // The owner's own note also says what became of it: no herdr-core runs here (task P21.SS2.SH1.T2).
    expect(r.out).toMatch(/^ok\nnot sent: could not see whether an agent/);
    const notes = task(T1).notes as Array<Record<string, string>>;
    expect(notes.map((n) => [n.by, n.text])).toEqual([
      ["alice", "from the command"],
      ["ty", "Comment on a.txt:1: why?"],
    ]);
    for (const n of notes)
      expect(Number.isNaN(Date.parse(n.ts ?? ""))).toBe(false);
    // Without --by and with no agent known it is refused (task P32.SS1.SH2.T25).
    const unsigned = fleetctl(["task", "note", T3, "plain"]);
    expect(unsigned.code).toBe(1);
    expect(unsigned.stderr).toContain("--by <name>");
    const bad = fleetctl(["task", "note", "P1", "x", "--by", "alice"]);
    expect(bad.code).toBe(1);
    expect(bad.stderr).toContain("not a task");
    expect(fleetctl(["task", "note", T1, "--by", "alice"]).code).toBe(1);
  });

  it("a stored plan with a malformed agent or note is refused", () => {
    const plan = JSON.parse(readFileSync(planPath(repo), "utf8")) as {
      items: Array<Record<string, unknown>>;
    };
    expect(validatePlan(plan)).toEqual([]);
    const t = plan.items.find((i) => i.id === T1) as Record<string, unknown>;
    t.assignee = "";
    t.notes = [{ ts: "", by: "alice", text: "x" }, "nope"];
    expect(validatePlan(plan)).toEqual([
      `${T1}.assignee: expected a non-empty string`,
      `${T1}.notes[0]: expected { ts, by, text } with a time, an agent name and a text`,
      `${T1}.notes[1]: expected { ts, by, text } with a time, an agent name and a text`,
    ]);
    const epic = plan.items.find((i) => i.id === "P1") as Record<
      string,
      unknown
    >;
    delete t.assignee;
    delete t.notes;
    epic.assignee = "alice";
    expect(validatePlan(plan)).toEqual([
      "P1.assignee: only a task has this key",
    ]);
  });

  it("task assign: `ok`, the task carries its agent, and --clear takes it off", async () => {
    expect(lib.engineHas("task", "assign")).toBe(true);
    expect(lib.formAvailable("task-assign")).toBe(true);
    const r = await lib.hp(["task", "assign", T1], {
      p: slug,
      as: "ty",
      for: "alice",
    });
    expect(r.err).toBe("");
    // The Reassign form is `task set --assignee` (plan task 164); `task assign` is the command-line form.
    expect(r.out).toBe(`updated ${T1}: assignee`);
    expect(task(T1).assignee).toBe("alice");
    expect(must(["task", "assign", T1, "--clear"])).toBe("ok");
    expect(task(T1).assignee).toBeUndefined();
    expect(fleetctl(["task", "assign", T1]).code).toBe(1);
    expect(fleetctl(["task", "assign", T1, "--for", "a b"]).stderr).toContain(
      "not an agent name",
    );
    expect(must(["task", "assign", T1, "--for", "alice"])).toBe("ok");
  });

  it("task handoff: assigns, messages the new owner and keeps the line on the task", async () => {
    const r = await lib.hp(["task", "handoff", T1], {
      p: slug,
      to: "bob",
      as: "ty",
      note: "Handed over from alice by the human (Agent map).",
    });
    expect(r.err).toBe("");
    expect(r.out).toBe(`handed over ${T1} to bob`);
    expect(task(T1).assignee).toBe("bob");
    const inbox = must(["mailbox", "inbox", "bob"]);
    expect(inbox).toContain(
      `Task ${T1} (first) is handed over to you from alice`,
    );
    expect(inbox).toContain("ty -> bob");
    const notes = task(T1).notes as Array<Record<string, string>>;
    expect(notes.at(-1)?.text).toContain("Handed over to bob");
    expect(fleetctl(["task", "handoff", T1]).code).toBe(1);
  });

  it("task rm: `removed <id>`; a task something depends on stays", async () => {
    const held = fleetctl(["task", "rm", T1]);
    expect(held.code).toBe(1);
    expect(held.stderr).toContain(`must be done before ${T2}`);
    const r = await lib.hp(["task", "rm", T2], { p: slug });
    expect(r.err).toBe("");
    expect(r.out).toBe(`removed ${T2}`);
    expect(task(T2).id).toBeUndefined();
    expect(fleetctl(["task", "rm", T2]).code).toBe(1);
    const parent = fleetctl(["plan", "rm", "P1"]);
    expect(parent.code).toBe(1);
    expect(parent.stderr).toContain("has a child");
    expect(fleetctl(["task", "rm", "P1.SS1.SH1"]).stderr).toContain(
      "not a task",
    );
  });

  it("berth diff: the shape the review screen reads, with committed, uncommitted and untracked work", async () => {
    must(["berth", "get", T1]);
    const berth = (
      JSON.parse(must(["berth", "ls", "--json"])) as Array<{
        task: string;
        path: string;
      }>
    ).find((b) => b.task === T1)?.path as string;
    writeFileSync(joinPath(p, berth, "a.txt"), "one\ntwo\n");
    writeFileSync(joinPath(p, berth, "gone.txt"), "x\n");
    git(berth, "add", "a.txt", "gone.txt");
    git(berth, "commit", "-q", "-m", "two");
    writeFileSync(joinPath(p, berth, "a.txt"), "one\ntwo\nthree\n");
    writeFileSync(joinPath(p, berth, "new.txt"), "n1\nn2\n");

    // A task with a berth is not removed.
    const kept = fleetctl(["task", "rm", T1]);
    expect(kept.code).toBe(1);
    expect(kept.stderr).toContain("has a berth");

    const r = await lib.hp(["worktree", "diff", T1], {
      p: slug,
      as: "ty",
      json: true,
    });
    expect(r.err).toBe("");
    const d = r.json as Record<string, unknown>;
    expect(Object.keys(d)).toEqual([
      "task",
      "branch",
      "target",
      "source",
      "machine",
      "path",
      "pruned",
      "merged",
      "scope",
      "base",
      "ahead",
      "behind",
      "dirty",
      "files",
    ]);
    expect(d).toMatchObject({
      task: T1,
      branch: `fleet/cmd/${T1}`,
      target: "main",
      source: "",
      machine: "",
      path: berth,
      pruned: false,
      merged: false,
      scope: "all",
      ahead: 1,
      behind: 0,
      dirty: 2,
    });
    expect(d.base).toBe(git(repo, "rev-parse", "--short", "main"));
    const files = d.files as Array<Record<string, unknown>>;
    for (const f of files)
      expect(Object.keys(f)).toEqual([
        "path",
        "status",
        "additions",
        "deletions",
        "truncated",
        "diff",
        "loadMode",
      ]);
    expect(
      files.map((f) => [f.path, f.status, f.additions, f.deletions]),
    ).toEqual([
      ["a.txt", "modified", 2, 0],
      ["gone.txt", "added", 1, 0],
      ["new.txt", "untracked", 2, 0],
    ]);
    // The diff starts at its first hunk: the screen numbers lines from the @@ header.
    expect(files[0]?.diff).toBe("@@ -1 +1,3 @@\n one\n+two\n+three");
    expect(files[2]?.diff).toBe("@@ -0,0 +1,2 @@\n+n1\n+n2");

    const u = await lib.hp(["worktree", "diff", T1], {
      p: slug,
      as: "ty",
      json: true,
      scope: "uncommitted",
    });
    const ud = u.json as {
      scope: string;
      files: Array<Record<string, unknown>>;
    };
    expect(ud.scope).toBe("uncommitted");
    expect(ud.files.map((f) => [f.path, f.status, f.additions])).toEqual([
      ["a.txt", "modified", 1],
      ["new.txt", "untracked", 2],
    ]);

    const one = JSON.parse(
      must(["berth", "diff", T1, "--file", "gone.txt", "--json"]),
    ) as { files: Array<{ path: string }> };
    expect(one.files.map((f) => f.path)).toEqual(["gone.txt"]);
    expect(must(["berth", "diff", T1]).split(/\r?\n/)[0]).toContain(
      "1 ahead, 0 behind, 2 uncommitted",
    );
    // It reads only: the berth is as it was.
    expect(git(berth, "status", "--porcelain")).toBe("M a.txt\n?? new.txt");
    expect(lib.isReadCall(["berth", "diff", T1])).toBe(true);

    // The berth gone, the branch kept: the same view from the branch.
    git(berth, "add", "-A");
    git(berth, "commit", "-q", "-m", "three");
    // Returned, the berth folder stays (free for the next task) and still shows the work.
    must(["berth", "return", T1]);
    const free = JSON.parse(must(["berth", "diff", T1, "--json"])) as {
      pruned: boolean;
      branch: string;
      ahead: number;
    };
    expect(free).toMatchObject({
      pruned: false,
      branch: `fleet/cmd/${T1}`,
      ahead: 2,
    });
    must(["berth", "return", T1, "--discard"]);
    expect(existsSync(berth)).toBe(false);
    const gone = JSON.parse(must(["berth", "diff", T1, "--json"])) as {
      pruned: boolean;
      path: string;
      ahead: number;
      dirty: number;
      files: Array<{ path: string; status: string }>;
    };
    expect(gone).toMatchObject({ pruned: true, path: "", ahead: 2, dirty: 0 });
    expect(gone.files.map((f) => [f.path, f.status])).toEqual([
      ["a.txt", "modified"],
      ["gone.txt", "added"],
      ["new.txt", "added"],
    ]);
    const none = fleetctl(["berth", "diff", T3]);
    expect(none.code).toBe(1);
    expect(none.stderr).toContain("no berth and no branch");
    expect(fleetctl(["berth", "diff", T1, "--scope", "x"]).code).toBe(1);
  });

  it("spacedock attach and detach: the spacedock lists its machines", async () => {
    const a = await lib.hp(["project", "attach", "web-01"], { p: slug });
    expect(a.err).toBe("");
    expect(a.out).toBe("attached web-01");
    expect(must(["spacedock", "attach", "web-01"])).toBe(
      "already attached web-01",
    );
    must(["spacedock", "attach", "db.internal", "--spacedock", "app"]);
    const machines = () =>
      (
        JSON.parse(must(["spacedock", "ls", "--json"])) as Array<{
          name: string;
          machines?: string[];
        }>
      ).find((s) => s.name === "app")?.machines;
    expect(machines()).toEqual(["web-01", "db.internal"]);
    const d = await lib.hp(["project", "detach", "web-01"], { p: slug });
    expect(d.err).toBe("");
    expect(d.out).toBe("detached web-01");
    expect(must(["spacedock", "detach", "web-01"])).toBe(
      "web-01 was not attached",
    );
    expect(must(["spacedock", "detach", "db.internal"])).toBe(
      "detached db.internal",
    );
    expect(machines()).toBeUndefined();
    const bad = fleetctl(["spacedock", "attach", "bad name"]);
    expect(bad.code).toBe(1);
    expect(bad.stderr).toContain("not a sector name");
    expect(
      fleetctl(["spacedock", "attach", "m", "--spacedock", "nope"]).code,
    ).toBe(1);
    expect(lib.formAvailable("vm-attach")).toBe(true);
  });

  it("secret unshare: takes one agent out of the sharing and leaves the value alone", async () => {
    const opts = { fleetHome: home, backend: noStore };
    await storeSecret("deploy-token", "v", { ...opts, agent: "alice" });
    must(["secret", "share", "deploy-token", "--with", "bob"]);
    must(["secret", "share", "deploy-token", "--with", "carol"]);
    expect(must(["secret", "unshare", "deploy-token", "--with", "bob"])).toBe(
      "unshared deploy-token from bob",
    );
    expect(must(["secret", "unshare", "deploy-token", "--with", "bob"])).toBe(
      "deploy-token was not shared with bob",
    );
    expect(listSecrets(opts)[0]?.shared_with).toEqual(["carol"]);
    const none = fleetctl(["secret", "unshare", "nope", "--with", "bob"]);
    expect(none.code).toBe(1);
    expect(none.stderr).toContain("no secret nope");
    expect(fleetctl(["secret", "unshare", "deploy-token"]).code).toBe(1);
    // The screens unshare with a spacedock (plan task 164): every call names the spacedock, and
    // running them leaves the secret shared with nobody there.
    const sd = {
      name: "app",
      path: repo,
      fleet: "local",
      agents: [{ name: "carol" }, { name: "bob" }],
    };
    const out = lib.toFleetctlCalls(
      ["secret", "unshare", "deploy-token"],
      { p: slug },
      () => sd,
    );
    expect(out.length).toBeGreaterThan(0);
    for (const c of out) {
      expect(c.positional).toEqual(["secret", "unshare", "deploy-token"]);
      const flags = Object.entries(c.options).flatMap(([k, v]) => [
        `--${k}`,
        String(v),
      ]);
      expect(fleetctl([...c.positional, ...flags]).code).toBe(0);
    }
    must(["secret", "unshare", "deploy-token", "--with", "carol"]);
    expect(listSecrets(opts)[0]?.shared_with).toEqual([]);
  });

  it("approve and reject: the screens' call answers an approval request", async () => {
    const ask = (prompt: string): string =>
      (
        JSON.parse(must(["ask", prompt, "--from", "alice", "--json"])) as {
          id: string;
        }
      ).id;
    const yes = ask("deploy to staging?");
    const a = await lib.hp(["approve", yes], { p: slug, as: "ty" });
    expect(a.err).toBe("");
    expect(a.out).toBe("approved");
    const no = ask("drop the table?");
    const r = await lib.hp(["reject", no], {
      p: slug,
      as: "ty",
      note: "use a migration",
    });
    expect(r.err).toBe("");
    expect(r.out).toBe("rejected");
    const waited = fleetctl(["wait-approval", no, "--timeout", "5"]);
    expect(waited.stdout).toContain("rejected");
    expect(waited.stdout).toContain("use a migration");
    expect(calls.find((c) => c[0] === "reject")).toEqual([
      "reject",
      no,
      "--root",
      repo,
      "--note",
      "use a migration",
    ]);
  });

  it("report daily --all: one line for each spacedock", async () => {
    const r = await lib.hp(["report", "daily"], { all: true });
    expect(r.err).toBe("");
    const lines = r.out.split(/\r?\n/);
    expect(lines.length).toBe(1);
    expect(lines[0]).toMatch(/^app: 2 tasks, 0 reported done, /);
    const j = JSON.parse(
      must(["report", "daily", "--all", "--json"]),
    ) as Array<{
      name: string;
      tasks: { total: number };
    }>;
    expect(j.map((x) => [x.name, x.tasks.total])).toEqual([["app", 2]]);
    const both = fleetctl(["report", "daily", "--all", "--repo", repo]);
    expect(both.code).toBe(1);
    expect(both.stderr).toContain("--repo or --all");
  });

  it("a new task takes the agent picked in the form", async () => {
    const form = (await import(
      pathToFileURL(joinPath(p, modDir, "form.js")).href
    )) as {
      createTaskInSpacedock: (
        sd: Record<string, unknown>,
        values: Record<string, unknown>,
        extra?: Record<string, unknown>,
      ) => Promise<{ ok: boolean; id?: string; err?: string }>;
    };
    const sd = { name: "app", path: repo, fleet: "local", tasks: [] };
    const made = await form.createTaskInSpacedock(
      sd,
      { title: "for alice", for: "alice", parent: "P1.SS1.SH1" },
      {},
    );
    expect(made.err).toBeUndefined();
    expect(task(made.id as string).assignee).toBe("alice");
    const any = await form.createTaskInSpacedock(
      sd,
      { title: "for anyone", for: "team", parent: "P1.SS1.SH1" },
      {},
    );
    expect(any.ok).toBe(true);
    expect(task(any.id as string).assignee).toBeUndefined();
    // The form names no template, so the suggested one is recorded (task P23.SS1.SH1.T7).
    expect(task(any.id as string).agent).toBe("builder");
  });
});
