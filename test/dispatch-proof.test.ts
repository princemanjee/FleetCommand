// Plan task 45, proof run: dispatch a trivial Task to a real Claude Code Commander in a
// private herdr-core, with the cheapest model, and watch it work and go idle; then check
// the labels `hc get` shows and tear it down (plan task 46). A real launch costs model tokens, so this
// runs only when FLEET_PROOF_LAUNCH is set (`1`, or a list that includes `claude-code`),
// and only where `claude` is installed. Codex is not proven (docs/ship-classes.md).
// The same command on macOS and Windows:
//   FLEET_PROOF_LAUNCH=1 bun test --timeout 300000 test/dispatch-proof.test.ts
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeAgent, findShipClass, listAgents } from "../src/adapters.ts";
import { listBerths } from "../src/berth.ts";
import { commission } from "../src/commission.ts";
import { dispatchTask } from "../src/dispatch.ts";
import { createHcClient } from "../src/herdr/client.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { fsIsFile, type Platform, resolveProgram } from "../src/paths.ts";
import { importPlan, type Plan } from "../src/plan-store.ts";
import { report } from "../src/report.ts";
import { teardownTask } from "../src/teardown.ts";
import { findHc, type PrivateCore, startPrivateCore } from "./private-core.ts";

let base = "";
const platform = process.platform as Platform;
const want = process.env.FLEET_PROOF_LAUNCH ?? "";
const hc = findHc();
const selected = want === "1" || want.split(",").includes("claude-code");
const installed =
  resolveProgram("claude", {
    platform,
    pathEnv: process.env.PATH ?? "",
    isFile: fsIsFile(platform),
  }) !== undefined;

const PLAN: Plan = {
  title: "Proof",
  project: "proof",
  labels: {
    epic: "Planet",
    feature: "Space Station",
    sprint: "Ship",
    task: "Task",
    item: "Target",
  },
  items: [
    {
      id: "E1",
      level: "epic",
      parent: null,
      title: "Proof",
      status: "backlog",
      desc: "",
    },
    {
      id: "E1.F1",
      level: "feature",
      parent: "E1",
      title: "Proof",
      status: "backlog",
      desc: "",
    },
    {
      id: "E1.F1.S1",
      level: "sprint",
      parent: "E1.F1",
      title: "Proof",
      status: "backlog",
      desc: "",
    },
    {
      id: "E1.F1.S1.T1",
      level: "task",
      parent: "E1.F1.S1",
      title: "Say ready",
      status: "backlog",
      ref: 1,
      after: [],
      priority: "normal",
      desc: "This is a proof run. Reply with the single word ready. Do not run any command, read any file or change anything.",
    },
  ],
};

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

describe.skipIf(!selected || !installed || hc === undefined)(
  "dispatch with real Claude Code (opt-in: FLEET_PROOF_LAUNCH)",
  () => {
    let core: PrivateCore;
    let session: HcSession | undefined;
    beforeAll(() => {
      core = startPrivateCore(hc as string);
      base = realpathSync(mkdtempSync(join(tmpdir(), "fc-dp-")));
    });
    afterAll(() => {
      session?.close();
      core?.stop();
      try {
        // The folder is temporary: a program that was just closed may still hold it.
        if (base !== "")
          rmSync(base, { recursive: true, force: true, maxRetries: 5 });
      } catch {
        // left for the system's temp cleanup
      }
    });

    test("the Commander works, then idles, under the labels hc get shows", async () => {
      const repo = join(base, "dock");
      mkdirSync(repo);
      git(repo, "init", "-q");
      git(repo, "config", "user.email", "t@example.invalid");
      git(repo, "config", "user.name", "t");
      writeFileSync(join(repo, "a.txt"), "a\n");
      writeFileSync(join(repo, ".gitignore"), ".fleet/\n");
      git(repo, "add", "a.txt", ".gitignore");
      git(repo, "commit", "-q", "-m", "init");
      commission(repo);
      await importPlan(repo, JSON.stringify(PLAN), { home: base });

      session ??= await core.connect(60_000);
      const client = createHcClient(session);
      const cls = findShipClass("claude-code");
      const r = await dispatchTask(
        client,
        {
          task: "E1.F1.S1.T1",
          repo,
          kind: "build",
          shipClass: cls,
          model: cls.cheapModel,
          readyTimeoutMs: 120_000,
        },
        { home: base, ledger: { home: base, mirrorDir: null } },
      );
      const seen: string[] = [];
      try {
        const deadline = Date.now() + 180_000;
        for (;;) {
          const row = (await listAgents(client)).find(
            (x) => x.address === r.address,
          );
          const state = row?.state ?? "gone";
          if (seen.at(-1) !== state) seen.push(state);
          if (seen.includes("working") && state === "idle") break;
          if (state === "exited" || state === "error" || state === "gone")
            break;
          if (Date.now() > deadline) break;
          await new Promise((x) => setTimeout(x, 500));
        }
        const got = JSON.parse(
          spawnSync(hc as string, ["get", r.address, "--json"], {
            env: core.env,
            encoding: "utf8",
            windowsHide: true,
          }).stdout,
        ) as Terminal;
        console.log(
          `proof dispatch claude-code ${platform}: ${seen.join(" -> ")}; labels ${JSON.stringify(got.labels)}`,
        );
        expect(got.labels).toMatchObject({
          "fleet.task": "E1.F1.S1.T1",
          "fleet.ship": "E1.F1.S1",
          "fleet.spacedock": "dock",
          "fleet.space": "dock",
          "fleet.tab": "dock:E1.F1.S1.T1",
        });
        // Headless (task P10.SS1.SH1.T171): no window label.
        expect(got.labels?.["herdr.space"]).toBeUndefined();
      } catch (e) {
        // A failed check still closes the live harness.
        await closeAgent(client, r.address).catch(() => undefined);
        throw e;
      }
      // The Commander reports done, then the real teardown closes the live harness and
      // removes its berth (plan task 46).
      try {
        await report(
          { state: "done", line: "proof run finished" },
          { cwd: r.berth.path, home: base, mirrorDir: null },
        );
        await teardownTask(
          client,
          { task: "E1.F1.S1.T1", repo },
          { home: base, ledger: { home: base, mirrorDir: null } },
        );
      } catch (e) {
        await closeAgent(client, r.address).catch(() => undefined);
        throw e;
      }
      expect(seen).toContain("working");
      expect(seen.at(-1)).toBe("idle");
      expect(await listAgents(client, { all: true })).toEqual([]);
      expect(listBerths(repo)).toEqual([]);
    }, 300_000);
  },
);
