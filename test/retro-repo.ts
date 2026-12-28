// A made-up project with one build Task T1 in Ship S1, its isolated copy with work committed, for the retro tests.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getBerth } from "../src/berth.ts";
import { commission } from "../src/commission.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import { addItem } from "../src/plan-store.ts";
import { report } from "../src/report.ts";
import type { AskRetro } from "../src/retro.ts";
import { commitBerthWork, proveBerth } from "./berth-work.ts";

export const base = realpathSync(
  mkdtempSync(join(tmpdir(), "fleetctl-retro-")),
);
export const fleetHome = join(base, "home");
process.env.FLEET_HOME = fleetHome;

export function git(cwd: string, ...args: string[]): string {
  const r = spawnSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@x.invalid", ...args],
    { cwd, encoding: "utf8" },
  );
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

let n = 0;
export async function sample() {
  // Set again for each project: another test file in the same run may have set its own since this one was loaded.
  process.env.FLEET_HOME = fleetHome;
  delete process.env.FLEETCTL_NO_RETRO;
  const repo = join(base, `repo${n++}`);
  mkdirSync(repo, { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "README.md"), "r\n");
  git(repo, "add", "README.md");
  git(repo, "commit", "-q", "-m", "init");
  commission(repo);
  const quiet = { out: () => {}, err: () => {} };
  await runPlanCommand("plan", ["init", "--root", repo], quiet);
  await addItem(repo, { level: "epic", id: "P1", title: "E" });
  await addItem(repo, { level: "feature", id: "F1", parent: "P1", title: "F" });
  await addItem(repo, { level: "sprint", id: "S1", parent: "F1", title: "S" });
  await addItem(repo, {
    level: "task",
    id: "T1",
    parent: "S1",
    title: "Add the login page",
    desc: "Build the login page.",
  });
  const berth = getBerth(repo, "T1").berth.path;
  commitBerthWork(berth);
  return { repo, berth };
}

export async function done(berth: string, line = "built it") {
  return await report(
    { state: "done", line, proof: await proveBerth(berth) },
    { cwd: berth, push: false, pane: null, mirrorDir: null },
  );
}

export const reply = (over: Record<string, unknown> = {}): string =>
  JSON.stringify({
    wrong: ["The first test run failed."],
    why: ["The fixture was stale."],
    fixes: [],
    defects: [],
    ...over,
  });

export const standIn =
  (text: string, seen: string[] = []): AskRetro =>
  async (call) => {
    seen.push(call.user);
    return text;
  };
