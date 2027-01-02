import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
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
import { BERTH_PREFIX } from "../src/berth.ts";
import { commission } from "../src/commission.ts";
import { DISPATCH_EVENT } from "../src/dispatch.ts";
import { appendEvent } from "../src/ledger.ts";
import { importPlan, type Plan } from "../src/plan-store.ts";
import { report } from "../src/report.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-dp-rules-")));
afterAll(() => {
  try {
    rmSync(base, { recursive: true, force: true, maxRetries: 5 });
  } catch {
    // left for the system's temp cleanup
  }
});

const gitEnv: Record<string, string | undefined> = {
  ...process.env,
  GIT_CONFIG_COUNT: "0",
};

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: gitEnv });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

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

function trialConfig(): { kind: string; line: string } {
  const src = readFileSync(
    join(import.meta.dir, "dispatch-proof.test.ts"),
    "utf8",
  );
  const kindMatch = /dispatchTask\([\s\S]*?kind:\s*"([^"]+)"/.exec(src);
  const lineMatch = /report\(\s*\{\s*state:\s*"done",\s*line:\s*"([^"]+)"/.exec(
    src,
  );
  if (kindMatch?.[1] === undefined)
    throw new Error(
      "could not find dispatchTask kind in dispatch-proof.test.ts",
    );
  if (lineMatch?.[1] === undefined)
    throw new Error(
      "could not find report done line in dispatch-proof.test.ts",
    );
  return { kind: kindMatch[1], line: lineMatch[1] };
}

let seq = 0;
async function makeTrial(kind: string): Promise<{
  home: string;
  repo: string;
  berth: string;
}> {
  const id = `t${seq++}`;
  const home = join(base, `home-${id}`);
  mkdirSync(home, { recursive: true });
  const repo = join(home, "dock");
  mkdirSync(repo);
  git(repo, "init", "-q");
  git(repo, "config", "user.email", "t@example.invalid");
  git(repo, "config", "user.name", "t");
  writeFileSync(join(repo, "a.txt"), "a\n");
  writeFileSync(join(repo, ".gitignore"), ".fleet/\n");
  git(repo, "add", "a.txt", ".gitignore");
  git(repo, "commit", "-q", "-m", "init");
  commission(repo);
  await importPlan(repo, JSON.stringify(PLAN), { home });

  const berth = join(repo, ".fleet", "spacedock", `${BERTH_PREFIX}E1.F1.S1.T1`);
  mkdirSync(join(repo, ".fleet", "spacedock"), { recursive: true });
  git(repo, "worktree", "add", "-q", "-b", "fleet/cmd/E1.F1.S1.T1", berth);

  await appendEvent(
    repo,
    {
      kind: DISPATCH_EVENT,
      data: {
        task: "E1.F1.S1.T1",
        ship: "E1.F1.S1",
        spacedock: "dock",
        class: "claude-code",
        kind,
        berth,
        branch: "fleet/cmd/E1.F1.S1.T1",
      },
    },
    { home, mirrorDir: null },
  );
  return { home, repo, berth };
}

describe("dispatch-proof.test.ts against the report and proof rules", () => {
  test("the trial's own done report goes through the real report command", async () => {
    const { kind, line } = trialConfig();
    const t = await makeTrial(kind);
    const res = await report(
      { state: "done", line },
      {
        cwd: t.berth,
        home: t.home,
        fleetHome: t.home,
        mirrorDir: null,
        push: false,
        pane: null,
        transcripts: null,
        heredocScan: null,
      },
    );
    expect(res.record.data?.state).toBe("done");
    expect(res.record.data?.line).toBe(line);
    expect(res.ready).toBe("E1.F1.S1.T1");
  });

  test("a build Task with a change and no proof is still refused", async () => {
    const t = await makeTrial("build");
    writeFileSync(join(t.berth, "b.txt"), "b\n");
    git(t.berth, "add", "b.txt");
    git(t.berth, "config", "user.email", "t@example.invalid");
    git(t.berth, "config", "user.name", "t");
    git(t.berth, "commit", "-q", "-m", "work");
    await expect(
      report(
        { state: "done", line: "proof run finished" },
        {
          cwd: t.berth,
          home: t.home,
          fleetHome: t.home,
          mirrorDir: null,
          push: false,
          pane: null,
          transcripts: null,
          heredocScan: null,
        },
      ),
    ).rejects.toThrow(
      "E1.F1.S1.T1 is a build Task and this done report has no proof",
    );
  });
});
