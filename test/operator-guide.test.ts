// Plan task 102 ("Operator guide"): verifies docs/operator-guide.md, RECIPE.md, and runs
// the fresh-account onboarding checklist end to end (fresh FLEET_HOME, fresh HERDR_APP_HOME,
// fresh git repository, and a private herdr-core session so the default core is untouched).
// Cross-platform: argument lists only, paths through src/paths.ts, skips the live core steps
// cleanly where `hc` is not installed.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { standInClass } from "../dev/dev-gate.ts";
import { commitGateWork } from "../dev/gate-work.ts";
import { listAgents } from "../src/adapters.ts";
import { dispatchTask } from "../src/dispatch.ts";
import { createHcClient } from "../src/herdr/client.ts";
import { findHerdrApp } from "../src/install.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import { scanFiles } from "../src/secrets-check.ts";
import { selfCommand } from "../src/self-command.ts";
import { getVersion } from "../src/version.ts";
import { findHc, startPrivateCore } from "./private-core.ts";

setDefaultTimeout(240_000);

const here = dirname(fileURLToPath(import.meta.url));
const p = { platform: process.platform as Platform };
const repoRoot = joinPath(p, here, "..");
const guidePath = joinPath(p, repoRoot, "docs", "operator-guide.md");
const recipePath = joinPath(p, repoRoot, "RECIPE.md");

let tempBase = "";
afterAll(() => {
  if (tempBase) {
    try {
      rmSync(tempBase, { recursive: true, force: true, maxRetries: 5 });
    } catch {
      // temporary folder left for OS cleanup if a handle lingers briefly on Windows
    }
  }
});
tempBase = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-opguide-")));

interface RunOut {
  code: number;
  out: string;
  err: string;
}

function runCmd(
  program: string,
  args: string[],
  opts: { cwd?: string; env?: Record<string, string | undefined> } = {},
): RunOut {
  const r = spawnSync(program, args, {
    cwd: opts.cwd,
    env: opts.env,
    encoding: "utf8",
    windowsHide: true,
    timeout: 120_000,
  });
  return {
    code: r.status ?? 1,
    out: (r.stdout ?? "").trim(),
    err: (r.stderr ?? "").trim(),
  };
}

function runFleetctl(
  args: string[],
  opts: { cwd?: string; env?: Record<string, string | undefined> } = {},
): RunOut {
  const [program, ...lead] = selfCommand();
  return runCmd(program as string, [...lead, ...args], opts);
}

/** A stand-in herdr-app binary for environments where herdr-app is not installed. */
function makeFakeHerdrApp(dir: string): string {
  mkdirSync(dir, { recursive: true });
  const js = join(dir, "fake-herdr-app.js");
  writeFileSync(
    js,
    [
      `const fs = require("node:fs");`,
      `const path = require("node:path");`,
      `const args = process.argv.slice(2);`,
      `if (args[0] === "check" && fs.existsSync(path.join(args[1] || "", "mod.json"))) {`,
      `  process.stdout.write("check passed: " + args[1] + "\\n");`,
      `  process.exit(0);`,
      `}`,
      `process.stderr.write("fake herdr-app failed\\n");`,
      `process.exit(1);`,
    ].join("\n"),
  );
  const exe = JSON.stringify(process.execPath);
  if (process.platform === "win32") {
    const cmd = join(dir, "herdr-app.cmd");
    writeFileSync(cmd, `@echo off\r\n${exe} "${js}" %*\r\n`);
    return cmd;
  }
  const sh = join(dir, "herdr-app");
  writeFileSync(sh, `#!/bin/sh\nexec ${exe} "${js}" "$@"\n`);
  chmodSync(sh, 0o755);
  return sh;
}

describe("operator guide and RECIPE.md structure", () => {
  test("docs/operator-guide.md covers all required topics and has no secrets or home paths", () => {
    expect(existsSync(guidePath)).toBe(true);
    const text = readFileSync(guidePath, "utf8");

    // Required sections from plan task 102
    expect(text).toContain("## 1. Prerequisites and Install");
    expect(text).toContain(
      "## 2. Commissioning a Repository and Dispatching Your First Commander",
    );
    expect(text).toContain("## 3. Daily Use");
    expect(text).toContain("## 4. Commanding Another Fleet");
    expect(text).toContain(
      "## 5. Moving StarFleet Command or Memory Alpha to Another Sector",
    );
    expect(text).toContain("## 6. Recovery");
    expect(text).toContain("## 7. Fresh-Account Onboarding Checklist");

    // Key commands mentioned in the plan
    for (const cmd of [
      "fleetctl install ui",
      "fleetctl commission",
      "fleetctl charter check",
      "fleetctl doctor",
      "fleetctl plan init",
      "fleetctl ship launch",
      "fleetctl dispatch",
      "fleetctl --fleet",
      "fleetctl migrate starfleet-command --to",
      "fleetctl migrate --undo",
      "fleetctl migrate --finish",
      "fleetctl memory backup",
      "fleetctl recover",
    ]) {
      expect(text).toContain(cmd);
    }

    // No secrets, private keys, or absolute home-folder paths
    expect(scanFiles([guidePath])).toEqual([]);
  });

  test("RECIPE.md follows the exact six-part mod guide order and references real files", () => {
    expect(existsSync(recipePath)).toBe(true);
    const text = readFileSync(recipePath, "utf8");

    const headings = [
      "# FleetView",
      "![FleetView](preview.png)",
      "## What you see",
      "## How it behaves",
      "## Built from",
      "## Watch out",
      "## Done when",
    ];
    let prev = -1;
    for (const h of headings) {
      const idx = text.indexOf(h);
      expect(idx).toBeGreaterThan(prev);
      prev = idx;
    }

    // References the real layout, mod, themes, keys, and preview image
    for (const rel of [
      "preview.png",
      "layouts/fleet-view.json",
      "mods/fleet-view/",
      "mods/fleet-view/keys.json",
      "themes/hyper-view-dark.json",
      "themes/hyper-view-light.json",
    ]) {
      expect(text).toContain(rel);
      const full = joinPath(p, repoRoot, ...rel.replace(/\/$/, "").split("/"));
      expect(existsSync(full)).toBe(true);
    }

    // Agent statuses covered
    for (const status of ["working", "blocked", "done", "idle"]) {
      expect(text).toContain(status);
    }

    expect(scanFiles([recipePath])).toEqual([]);
  });
});

describe.skipIf(findHc() === undefined)(
  "fresh-account onboarding checklist (guide-only run to a dispatched Commander)",
  () => {
    test("reaches a live dispatched Commander from a fresh FLEET_HOME, fresh HERDR_APP_HOME, and fresh repo", async () => {
      const hc = findHc() as string;
      const runDir = mkdtempSync(join(tempBase, "fresh-account-"));
      const freshFleetHome = join(runDir, "fleet-home");
      const freshHerdrHome = join(runDir, "herdr-home");
      const freshRepo = join(runDir, "sample-repo");
      mkdirSync(freshFleetHome, { recursive: true });
      mkdirSync(freshHerdrHome, { recursive: true });
      mkdirSync(freshRepo, { recursive: true });

      const realHerdrApp =
        process.env.FLEET_UI_TESTS === "1"
          ? findHerdrApp({ includeDefault: true })
          : undefined;
      const herdrAppBin =
        realHerdrApp ?? makeFakeHerdrApp(join(runDir, "fake-bin"));

      const core = startPrivateCore(hc);
      const env: Record<string, string | undefined> = {
        ...core.env,
        FLEET_HOME: freshFleetHome,
        HERDR_APP_HOME: freshHerdrHome,
        HERDR_APP_PATH: herdrAppBin,
        FLEETCTL_UI_DIR: repoRoot,
      };
      const savedFleetHome = process.env.FLEET_HOME;
      process.env.FLEET_HOME = freshFleetHome;

      let session: Awaited<ReturnType<typeof core.connect>> | undefined;
      let berthPath = "";
      const taskId = "P1.SS1.SH1.T1";

      try {
        // 1. Verify fleetctl --version
        const ver = runFleetctl(["--version"], { env });
        expect(ver.code).toBe(0);
        expect(ver.out).toBe(getVersion());

        // 2. Verify herdr-core is reachable
        const hcStatus = runFleetctl(["hc", "status", "--json"], { env });
        expect(hcStatus.code).toBe(0);

        // 3. Install FleetView UI into the fresh Herdr home
        const ui = runFleetctl(["install", "ui", "--home", freshHerdrHome], {
          env,
        });
        expect(ui.code).toBe(0);
        expect(ui.out).toContain("layout fleet-view: installed");
        expect(ui.out).toContain("mod fleet-view: installed");
        expect(
          existsSync(join(freshHerdrHome, "layouts", "fleet-view.json")),
        ).toBe(true);
        expect(existsSync(join(freshHerdrHome, "keys.json"))).toBe(true);

        // 4. Create a fresh git repository with one commit
        expect(runCmd("git", ["init", "-q"], { cwd: freshRepo }).code).toBe(0);
        expect(
          runCmd("git", ["config", "user.email", "operator@example.invalid"], {
            cwd: freshRepo,
          }).code,
        ).toBe(0);
        expect(
          runCmd("git", ["config", "user.name", "Operator"], {
            cwd: freshRepo,
          }).code,
        ).toBe(0);
        writeFileSync(join(freshRepo, "README.md"), "# Sample\n");
        expect(
          runCmd("git", ["add", "README.md"], { cwd: freshRepo }).code,
        ).toBe(0);
        expect(
          runCmd("git", ["commit", "-q", "-m", "initial commit"], {
            cwd: freshRepo,
          }).code,
        ).toBe(0);

        // 5. Commission the repository
        const comm = runFleetctl(["commission"], { cwd: freshRepo, env });
        expect(comm.code).toBe(0);
        expect(existsSync(join(freshRepo, ".fleet", "ops.toml"))).toBe(true);

        // 6. Validate charter and doctor
        const charter = runFleetctl(["charter", "check"], {
          cwd: freshRepo,
          env,
        });
        expect(charter.code).toBe(0);
        expect(charter.out).toContain("charter ok:");

        const doc = runFleetctl(["doctor"], { cwd: freshRepo, env });
        expect(doc.code).toBe(0);
        expect(doc.out).toContain("doctor ok:");

        // 7. Confirm spacedock is registered
        const docks = runFleetctl(["spacedock", "ls", "--json"], {
          cwd: freshRepo,
          env,
        });
        expect(docks.code).toBe(0);
        const dockList = JSON.parse(docks.out) as {
          name: string;
          exists: boolean;
        }[];
        expect(dockList).toHaveLength(1);
        expect(dockList[0]?.name).toBe("sample-repo");
        expect(dockList[0]?.exists).toBe(true);

        // 8. Initialize plan and add Planet -> Space Station -> Ship -> Task
        expect(
          runFleetctl(["plan", "init"], { cwd: freshRepo, env }).code,
        ).toBe(0);
        expect(
          runFleetctl(
            ["plan", "add", "--level", "epic", "--title", "Initial Milestone"],
            { cwd: freshRepo, env },
          ).code,
        ).toBe(0);
        expect(
          runFleetctl(
            [
              "plan",
              "add",
              "--level",
              "feature",
              "--parent",
              "P1",
              "--title",
              "Core Setup",
            ],
            { cwd: freshRepo, env },
          ).code,
        ).toBe(0);
        expect(
          runFleetctl(
            [
              "plan",
              "add",
              "--level",
              "sprint",
              "--parent",
              "P1.SS1",
              "--title",
              "First Ship",
            ],
            { cwd: freshRepo, env },
          ).code,
        ).toBe(0);
        expect(
          runFleetctl(
            [
              "task",
              "add",
              "--parent",
              "P1.SS1.SH1",
              "--title",
              "Verify workspace",
              "--desc",
              "Inspect the repository and confirm tests pass.",
            ],
            { cwd: freshRepo, env },
          ).code,
        ).toBe(0);

        const shown = runFleetctl(["task", "show", taskId], {
          cwd: freshRepo,
          env,
        });
        expect(shown.code).toBe(0);
        expect(shown.out).toContain(taskId);

        // 8a. A new project's build Task waits for its work items and the owner's approval of the spec (P30.SS1.SH1.T40)
        const lacks = () =>
          runFleetctl(["doctor"], { cwd: freshRepo, env })
            .out.split("\n")
            .find((l) => l.startsWith("plan:")) ?? "";
        expect(lacks()).toContain("no spec the owner approved");
        expect(
          runFleetctl(
            [
              "plan",
              "add",
              "--level",
              "item",
              "--parent",
              taskId,
              "--title",
              "Run the tests",
            ],
            { cwd: freshRepo, env },
          ).code,
        ).toBe(0);
        const commit = runCmd("git", ["rev-parse", "--short", "HEAD"], {
          cwd: freshRepo,
        }).out.trim();
        expect(
          runFleetctl(
            [
              "hold",
              taskId,
              "--prompt",
              `Approve the spec README.md at commit ${commit}?`,
              "--option",
              "Approve the spec",
              "--reason",
              "It says what to build",
              "--option",
              "Change it first",
              "--reason",
              "Something is missing",
              "--recommend",
              "1",
            ],
            { cwd: freshRepo, env },
          ).code,
        ).toBe(0);
        // The operator's own terminal: no private core and no window of a test, whose answers are never the owner's.
        const answered = runFleetctl(
          ["answer", `${taskId}.D1`, "--option", "1", "--by", "fleet-admiral"],
          {
            cwd: freshRepo,
            env: { ...process.env, FLEET_HOME: freshFleetHome },
          },
        );
        expect(answered.code).toBe(0);
        // The answer starts this commit of the decision's file by itself, in the background; here it is waited for.
        expect(
          runFleetctl(["hold", "commit", "--no-push"], { cwd: freshRepo, env })
            .code,
        ).toBe(0);
        expect(lacks()).not.toContain("no spec the owner approved");

        // 9. Launch the Ship
        const launched = runFleetctl(["ship", "launch", "P1.SS1.SH1"], {
          cwd: freshRepo,
          env,
        });
        expect(launched.code).toBe(0);
        expect(launched.out).toContain("fleet/ship/sprint-P1.SS1.SH1");

        // 10. Dispatch a Commander (stand-in harness so zero tokens are spent)
        session = await core.connect(60_000);
        const client = createHcClient(session);
        await client.hello();
        const dispatched = await dispatchTask(
          client,
          {
            task: taskId,
            repo: freshRepo,
            kind: "build",
            shipClass: standInClass(),
          },
          { home: undefined },
        );
        berthPath = dispatched.berth.path;
        expect(existsSync(berthPath)).toBe(true);
        expect(berthPath.replaceAll("\\", "/")).toEndWith(
          `/.fleet/spacedock/cmd-${taskId}`,
        );

        // 11. Confirm live Commander in agent ls, berth in-use, and clean working tree
        const agents = await listAgents(client);
        expect(agents.some((a) => a.address === dispatched.address)).toBe(true);

        const agentLs = runFleetctl(["agent", "ls", "--json"], {
          cwd: freshRepo,
          env,
        });
        expect(agentLs.code).toBe(0);
        const agentRows = JSON.parse(agentLs.out) as { address: string }[];
        expect(agentRows.some((a) => a.address === dispatched.address)).toBe(
          true,
        );

        const berthLs = runFleetctl(["berth", "ls", "--json"], {
          cwd: freshRepo,
          env,
        });
        expect(berthLs.code).toBe(0);
        const berthRows = JSON.parse(berthLs.out) as {
          task: string;
          state: string;
        }[];
        expect(
          berthRows.some((b) => b.task === taskId && b.state === "in-use"),
        ).toBe(true);

        const surface = runCmd("git", ["status", "--porcelain"], {
          cwd: freshRepo,
        });
        expect(surface.code).toBe(0);
        expect(surface.out).toBe("");

        // 12. Report done from berth (its work committed and kept) and tear down cleanly
        commitGateWork(berthPath, taskId);
        const proof = runFleetctl(
          [
            "proof",
            "run",
            "--command",
            `bun test ./gate-work/${taskId}.test.ts`,
          ],
          { cwd: berthPath, env },
        );
        expect(proof.code).toBe(0);
        const rep = runFleetctl(
          [
            "report",
            "done",
            "onboarding verified",
            "--proof",
            `.fleet/proof/${taskId}.json`,
          ],
          { cwd: berthPath, env },
        );
        expect(rep.code).toBe(0);

        const td = runFleetctl(["teardown", taskId], { cwd: freshRepo, env });
        expect(td.code).toBe(0);
        expect(td.out).toContain(`tore down ${taskId}`);
        expect(existsSync(berthPath)).toBe(false);
      } finally {
        session?.close();
        core.stop();
        if (savedFleetHome === undefined) delete process.env.FLEET_HOME;
        else process.env.FLEET_HOME = savedFleetHome;
      }
    });
  },
);
