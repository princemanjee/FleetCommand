// Task P30.SS1.SH1.T17: a Commander cannot write the installed mod folder (herdr-app's home) or the
// fleet home. The rules, the hook for edit tools and shell commands, and doctor's finding for an
// installed mod file that holds a berth's unaccepted copy.
//   bun test test/write-guard.test.ts
import { afterAll, describe, expect, test } from "bun:test";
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
import { installGuard, runGuardHook } from "../src/command-guard-hook.ts";
import { commission } from "../src/commission.ts";
import { findDoctorFindings } from "../src/doctor.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-wguard-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const fresh = (what: string) => {
  const d = join(base, what);
  mkdirSync(d, { recursive: true });
  return d;
};
const git = (cwd: string, ...a: string[]) => {
  const r = Bun.spawnSync(
    ["git", "-c", "user.name=t", "-c", "user.email=t@example.com", ...a],
    { cwd, stdout: "pipe", stderr: "pipe" },
  );
  if (r.exitCode !== 0) throw new Error(new TextDecoder().decode(r.stderr));
};

const slash = (s: string) => s.replace(/\\/g, "/");

describe("the hook refuses writes outside the Berth", () => {
  const home = fresh("home");
  const fleetHome = fresh("fleet-home");
  const herdr = join(home, ".config", "herdr-app");
  const mod = join(herdr, "mods", "fleet-view");
  const repo = fresh("repo");
  git(repo, "init", "-q");
  commission(repo, { home });
  const berth = fresh("repo/.fleet/spacedock/cmd-T1");
  const ledger = { home, mirrorDir: null };
  const o = { repo, task: "T1", harness: "claude-code" };
  const deps = { home, fleetHome, env: {}, ledger };

  const run = (tool_name: string, tool_input: object, cwd = berth) =>
    runGuardHook(JSON.stringify({ tool_name, tool_input, cwd }), o, deps);

  test.each([
    ["Write", { file_path: join(mod, "lib.js") }],
    ["Edit", { file_path: `${slash(mod)}/lib.js` }],
    ["MultiEdit", { file_path: "~/.config/herdr-app/mods/fleet-view/a.js" }],
    ["NotebookEdit", { notebook_path: join(fleetHome, "n.ipynb") }],
    ["Write", { file_path: join(fleetHome, "settings.json") }],
    [
      "apply_patch",
      { command: `*** Begin Patch\n*** Update File: ${mod}/lib.js\n` },
    ],
  ])("%s %j is refused", async (tool, input) => {
    const r = await run(tool, input);
    expect(r.code).toBe(2);
    expect(r.message).toContain("outside your berth");
  });

  test.each([
    ["Write", { file_path: join(berth, "mods", "fleet-view", "lib.js") }],
    ["Edit", { file_path: "src/x.ts" }],
    ["Write", { file_path: join(base, "scratch", "n.txt") }],
    ["Read", { file_path: join(mod, "lib.js") }],
    [
      "apply_patch",
      { command: "*** Begin Patch\n*** Add File: a.sh\n+rm -rf /\n" },
    ],
  ])("%s %j is let through", async (tool, input) => {
    expect((await run(tool, input)).code).toBe(0);
  });

  const M = slash(mod);
  test.each([
    `cp mods/fleet-view/lib.js ${M}/lib.js`,
    `cp -r mods/fleet-view/. "${M}/"`,
    `cp mods/fleet-view/lib.js ~/.config/herdr-app/mods/fleet-view/`,
    `cp a $HOME/.config/herdr-app/mods/fleet-view/a`,
    `echo x > ${M}/lib.js`,
    `echo x>>${M}/lib.js`,
    `cat a | tee ${M}/lib.js`,
    `rm ${M}/lib.js`,
    `sed -i s/a/b/ ${M}/lib.js`,
    `cd ${M} && cp /tmp/a lib.js`,
    `D=${M}; cp a "$D/lib.js"`,
    `bash -c 'cp a ${M}/a'`,
    `Copy-Item mods\\fleet-view\\lib.js -Destination "${mod}\\lib.js"`,
    `Copy-Item -Recurse -Force mods/fleet-view/* ${M}`,
    `$d = "${M}"; Set-Content -Path "$d/lib.js" -Value x`,
    `powershell -Command "Remove-Item ${M}/lib.js"`,
    `node -e "require('fs').writeFileSync('${M}/lib.js','x')"`,
    "fleetctl install ui",
    "bun run fleetctl install ui --force",
    "fleetctl upgrade",
    "bun run upgrade",
  ])("shell: %s is refused", async (command) => {
    const r = await run("Bash", { command });
    expect(r.code).toBe(2);
    expect(r.refusal?.rule).toBe("write-outside-berth");
  });

  test.each([
    "cp a b",
    "echo x > out.txt 2>&1",
    `cp ${M}/lib.js ./installed-lib.js`,
    `cat ${M}/lib.js`,
    `diff -r mods/fleet-view ${M}`,
    `git commit -m "never cp into ${M}"`,
    `git commit -F - <<'EOF'\ncp a ${M}/a\nEOF`,
    "HERDR_APP_HOME=/tmp/h fleetctl install ui",
    "fleetctl report done ok",
    "bun run check",
  ])("shell: %s is let through", async (command) => {
    expect((await run("Bash", { command })).code).toBe(0);
  });

  test("a refusal is recorded in the ledger", () => {
    const rules = readLedger(ledgerPath(repo, ledger))
      .records.filter((r) => r.kind === "guard.refused")
      .map((r) => (r.data as { rule: string }).rule);
    expect(rules).toContain("write-outside-berth");
  });

  test("the Claude Code hook also runs before the edit tools", () => {
    const b = fresh("berth-install");
    installGuard({
      berth: b,
      repo,
      task: "T1",
      harness: "claude-code",
      program: ["fleetctl-test"],
    });
    const doc = JSON.parse(
      readFileSync(join(b, ".claude", "settings.local.json"), "utf8"),
    );
    expect(doc.hooks.PreToolUse[0].matcher.split("|")).toEqual([
      "Bash",
      "PowerShell",
      "Write",
      "Edit",
      "MultiEdit",
      "NotebookEdit",
    ]);
  });
});

describe("doctor reports a berth write into the installed mod", () => {
  const home = fresh("dhome");
  const root = fresh("droot");
  const mod = join(home, ".config", "herdr-app", "mods", "fleet-view");
  const put = (dir: string, text: string) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "lib.js"), text);
  };
  git(root, "init", "-q", "-b", "main");
  put(join(root, "mods", "fleet-view"), "v1\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "v1");
  commission(root, { home });
  const berth = join(root, ".fleet", "spacedock", "cmd-T9");
  git(root, "worktree", "add", "-q", "-b", "fleet/cmd/T9", berth);
  put(join(berth, "mods", "fleet-view"), "unaccepted\n");
  put(join(root, "mods", "fleet-view"), "v2\n");
  git(root, "commit", "-qam", "v2");

  const found = () =>
    findDoctorFindings(root, { home, env: {} }).filter(
      (f) => f.kind === "berth-write",
    );

  test("the accepted content, old or new, is not reported", () => {
    put(mod, "v2\n");
    expect(found()).toEqual([]);
    put(mod, "v1\r\n");
    expect(found()).toEqual([]);
  });

  test("a berth's unaccepted content is reported with the task", () => {
    put(mod, "unaccepted\n");
    const f = found();
    expect(f).toHaveLength(1);
    expect(f[0]?.line).toContain("T9");
    expect(f[0]?.line).toContain("fleet-view/lib.js");
    expect(f[0]?.fixable).toBe(false);
  });

  // Seen on the Mac on f7301a0f (task P30.SS1.SH1.T86): the main folder had another branch checked
  // out, so a file main has had since its Task was accepted was reported as never on main.
  test("main is asked, not the branch the main folder has checked out", () => {
    git(root, "checkout", "-q", "-b", "feat/other");
    try {
      put(mod, "unaccepted\n");
      expect(found()).toHaveLength(1);
      // The Task lands on main; the main folder stays on its other branch.
      git(berth, "commit", "-qam", "T9");
      git(root, "branch", "-f", "main", "fleet/cmd/T9");
      expect(found()).toEqual([]);
      // Main moves on; what it had before still counts.
      put(join(berth, "mods", "fleet-view"), "newer\n");
      git(berth, "commit", "-qam", "T9 again");
      put(join(berth, "mods", "fleet-view"), "unaccepted\n");
      git(root, "branch", "-f", "main", "fleet/cmd/T9");
      expect(found()).toEqual([]);
      // Landed on origin, and the local main is behind it.
      git(root, "update-ref", "refs/remotes/origin/main", "fleet/cmd/T9");
      git(root, "branch", "-f", "main", "feat/other");
      expect(found()).toEqual([]);
      // On the Task's own branch only: main never had it.
      git(root, "update-ref", "-d", "refs/remotes/origin/main");
      expect(found()).toHaveLength(1);
    } finally {
      git(root, "checkout", "-q", "main");
    }
  });
});
