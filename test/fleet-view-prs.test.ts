import { afterAll, describe, expect, it, setDefaultTimeout } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { getBerth } from "../src/berth.ts";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { appendEvent, ledgerPath, readLedger } from "../src/ledger.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import type { Plan } from "../src/plan-store.ts";
import { readBridgeLog, writeBridgeLog } from "../src/bridge-log.ts";
import { launchShip } from "../src/ship.ts";
import { shipReport } from "../src/ship-report.ts";
import "./herdr-mod-mock.ts";

setDefaultTimeout(120_000);

const platform = process.platform as Platform;
const p = { platform };
const dir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
const data = await import(pathToFileURL(joinPath(p, dir, "prdata.js")).href);
const prs = await import(pathToFileURL(joinPath(p, dir, "prs.js")).href);
const lib = await import(pathToFileURL(joinPath(p, dir, "lib.js")).href);

const base = realpathSync(mkdtempSync(joinPath(p, tmpdir(), "fc-fvpr-")));
const fleetHome = joinPath(p, base, "home");
process.env.FLEET_HOME = fleetHome;
afterAll(() => rmSync(base, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

/**
 * A stateful fake GitHub CLI modeling a scratch pull request on GitHub:
 * - starts as `{ state: "OPEN", reviews: [], mergedHead: null }`
 * - `pr review <url> --approve` records an `APPROVED` review
 * - `pr merge <url> ... --match-head-commit <sha>` changes `state` to `"MERGED"`
 */
function statefulFakeGh(
  folder: string,
  prUrl: string,
): { program: string; stateFile: string } {
  mkdirSync(folder, { recursive: true });
  const stateFile = joinPath(p, folder, "github-pr.json");
  writeFileSync(
    stateFile,
    JSON.stringify({
      url: prUrl,
      state: "OPEN",
      reviews: [],
      mergedHead: null,
      calls: [],
    }),
  );
  const js = joinPath(p, folder, "gh.js");
  writeFileSync(
    js,
    [
      'const fs = require("node:fs");',
      `const file = ${JSON.stringify(stateFile)};`,
      "const args = process.argv.slice(2);",
      'const st = JSON.parse(fs.readFileSync(file, "utf8"));',
      "st.calls.push(args);",
      'if (args[0] === "pr" && args[1] === "review" && args.includes("--approve")) {',
      '  if (args[2] !== st.url) { console.error("unknown PR"); process.exit(1); }',
      '  st.reviews.push({ state: "APPROVED", pr: args[2] });',
      '} else if (args[0] === "pr" && args[1] === "merge") {',
      '  if (args[2] !== st.url) { console.error("unknown PR"); process.exit(1); }',
      '  if (st.state !== "OPEN") { console.error("PR already merged"); process.exit(1); }',
      '  const hi = args.indexOf("--match-head-commit");',
      '  st.state = "MERGED";',
      "  st.mergedHead = hi >= 0 ? args[hi + 1] : null;",
      "} else {",
      '  console.error("unexpected gh command: " + args.join(" "));',
      "  process.exit(1);",
      "}",
      "fs.writeFileSync(file, JSON.stringify(st, null, 2));",
    ].join("\n"),
  );
  const exe = JSON.stringify(process.execPath);
  let program: string;
  if (process.platform === "win32") {
    program = joinPath(p, folder, "gh.cmd");
    writeFileSync(program, `@echo off\r\n${exe} "${js}" %*\r\n`);
  } else {
    program = joinPath(p, folder, "gh");
    writeFileSync(program, `#!/bin/sh\nexec ${exe} "${js}" "$@"\n`);
    chmodSync(program, 0o755);
  }
  return { program, stateFile };
}

/** Run real `fleetctl` in-process the way FleetView's `hp`/`fleetctlFor` calls it. */
function makeRunner(ghProgram: string) {
  return async (
    positional: string[],
    options: Record<string, unknown> = {},
  ) => {
    const args = lib.buildEngineArgs(positional, options);
    const out: string[] = [];
    const err: string[] = [];
    const prev = process.env.FLEETCTL_GH;
    process.env.FLEETCTL_GH = ghProgram;
    let code: number;
    try {
      code = await main(
        args,
        (l) => out.push(l),
        (l) => err.push(l),
      );
    } finally {
      if (prev === undefined) delete process.env.FLEETCTL_GH;
      else process.env.FLEETCTL_GH = prev;
    }
    return lib.parseEngineResult(
      { code, stdout: out.join("\n"), stderr: err.join("\n") },
      { json: Boolean(options.json) },
    );
  };
}

let repoCount = 0;
function makeScratchRepo(prUrl: string, target: "task" | "ship") {
  const folder = joinPath(p, base, `repo-${++repoCount}`);
  const work = joinPath(p, folder, "work");
  mkdirSync(work, { recursive: true });
  git(work, "init", "-b", "main");
  git(work, "config", "user.email", "t@example.invalid");
  git(work, "config", "user.name", "t");
  writeFileSync(joinPath(p, work, "a.txt"), "a\n");
  git(work, "add", "a.txt");
  git(work, "commit", "-m", "init");
  commission(work);
  writeFileSync(
    joinPath(p, work, ".fleet", "ops.toml"),
    'schema_version = 1\n[merge]\npolicy = "squash"\n[verify]\ncheck = "true"\n',
  );
  const plan: Plan = {
    title: "t",
    project: "p",
    labels: {
      epic: "Planet",
      feature: "Space Station",
      sprint: "Ship",
      task: "Task",
      item: "Target",
    },
    items: [
      {
        id: "P1",
        level: "epic",
        parent: null,
        title: "E",
        status: "doing",
        desc: "",
      },
      {
        id: "P1.SS1",
        level: "feature",
        parent: "P1",
        title: "F",
        status: "doing",
        desc: "",
      },
      {
        id: "P1.SS1.SH1",
        level: "sprint",
        parent: "P1.SS1",
        title: "Scratch Ship",
        status: "doing",
        desc: "",
        ...(target === "ship" ? { pr: prUrl } : {}),
      },
      {
        id: "P1.SS1.SH1.T1",
        level: "task",
        parent: "P1.SS1.SH1",
        title: "Scratch Task",
        status: "review",
        desc: "",
        ref: 1,
        after: [],
        priority: "normal",
        ...(target === "task" ? { pr: prUrl } : {}),
      },
    ],
  };
  writeFileSync(
    joinPath(p, work, ".fleet", "ledger", "plan.json"),
    JSON.stringify(plan),
  );
  return { folder, work };
}

describe("pull request screens data", () => {
  it("reads fleetctl pr list --json rows and shows both machines and officer sign-off", () => {
    const rows = data.parsePrList([
      {
        item: "T1",
        level: "task",
        title: "Do it",
        status: "review",
        url: "https://example.invalid/o/r/pull/7",
        branch: "fleet/cmd/T1",
        head: "abc",
        approved: false,
        merged: false,
        signoff: {
          ship: "SH1",
          officer: "captain",
          signed_off: true,
          line: "ready to land",
        },
        verification: { windows: "pass", macos: "fail" },
      },
      { item: "T2", url: "u", verification: { windows: "weird" } },
      { nope: true },
    ]);
    expect(rows).toHaveLength(2);
    expect(data.verificationLine(rows[0])).toBe(
      "Windows passed · macOS failed",
    );
    expect(data.overall(rows[0])).toBe("failing");
    expect(data.officerSignoffText(rows[0])).toBe(
      "Captain signed off — ready to land",
    );
    expect(data.officerSignoffText(rows[1])).toBe(
      "Commanding officer — not yet",
    );
    expect(rows[1].verification).toEqual({ windows: "none", macos: "none" });
    expect(data.overall(rows[1])).toBe("waiting");
    expect(data.prRef(rows[0])).toBe("#7");
    expect(data.parsePrList(null)).toEqual([]);
  });

  it("builds plain argument lists for list, approve and merge, with no shell", () => {
    expect(data.prListArgs("/x y")).toEqual({
      positional: ["pr", "list"],
      options: { json: true, root: "/x y" },
    });
    expect(data.prListArgs(undefined).options).toEqual({ json: true });
    expect(data.prApproveArgs({ item: "T1", level: "task" }, "/x y")).toEqual({
      positional: ["pr", "approve"],
      options: { task: "T1", root: "/x y" },
    });
    expect(
      data.prApproveArgs({ item: "SH1", level: "sprint" }, "/x y", "LGTM"),
    ).toEqual({
      positional: ["pr", "approve"],
      options: { ship: "SH1", root: "/x y", body: "LGTM" },
    });
    expect(data.prMergeArgs({ item: "SH1", level: "sprint" }, "/x y")).toEqual({
      positional: ["pr", "merge"],
      options: { ship: "SH1", root: "/x y" },
    });
  });

  it("opens a link with the program of the running system", () => {
    expect(data.openArgv("win32", "u")).toEqual(["explorer.exe", ["u"]]);
    expect(data.openArgv("darwin", "u")).toEqual(["open", ["u"]]);
    expect(data.openArgv("linux", "u")).toEqual(["xdg-open", ["u"]]);
  });

  it("the screens use no grep, status-line file, GitHub check state or macOS-only open", () => {
    for (const f of ["prs.js", "prdata.js"]) {
      const src = readFileSync(joinPath(p, dir, f), "utf8");
      expect(src).not.toMatch(
        /grep|statusline|status-line|gh pr|check_runs|checkRuns/i,
      );
    }
    const task = readFileSync(joinPath(p, dir, "taskpanel.js"), "utf8");
    expect(task).not.toContain('exec("open"');
  });
});

describe("sign off and merge from the panel (plan task 98)", () => {
  it("approves through the forge review API beside a Captain's sign-off, keeps two-step merge, changes PR state on GitHub and writes two ledger records", async () => {
    const PR = "https://github.com/scratch/demo/pull/42";
    const { folder, work } = makeScratchRepo(PR, "ship");
    const gh = statefulFakeGh(joinPath(p, folder, "fake-gh"), PR);
    const run = makeRunner(gh.program);

    await launchShip(work, "P1.SS1.SH1", { captain: true });
    const head = git(
      work,
      "rev-parse",
      "refs/heads/fleet/ship/sprint-P1.SS1.SH1",
    );

    // Two-Sector verification passes recorded in the ledger.
    for (const sector of ["windows", "macos"]) {
      await appendEvent(work, {
        kind: "pr.verify",
        actor: "watcher",
        data: {
          pr: PR,
          item: "P1.SS1.SH1",
          head,
          sector,
          result: "pass",
          detail: "",
        },
      });
    }
    // Ship's commanding officer (Captain) records sign-off.
    await shipReport(
      { state: "done", line: "Ship verified and ready", ship: "P1.SS1.SH1" },
      { cwd: work },
    );

    const beforeCount = readLedger(ledgerPath(work)).records.length;

    // Load the panel rows via fleetctl pr list --json.
    const listCall = data.prListArgs(work);
    const listRes = await run(listCall.positional, listCall.options);
    expect(listRes.ok).toBe(true);
    const rows = data.parsePrList(listRes.json);
    expect(rows).toHaveLength(1);
    const row = rows[0];
    expect(data.officerSignoffText(row)).toBe(
      "Captain signed off — Ship verified and ready",
    );
    expect(row.approved).toBe(false);
    expect(row.merged).toBe(false);

    const state = data.createPrPanelState();

    // Merge before approval is blocked; GitHub state stays OPEN.
    const blocked = await data.clickMergePr(state, row, work, run);
    expect(blocked.step).toBe("blocked");
    expect(blocked.reason).toMatch(/Approve/i);

    // Step 1: Fleet Admiral clicks Approve in the panel.
    const approved = await data.approvePr(state, row, work, run);
    expect(approved.ok).toBe(true);
    expect(row.approved).toBe(true);

    let ghState = JSON.parse(readFileSync(gh.stateFile, "utf8")) as {
      state: string;
      reviews: Array<{ state: string; pr: string }>;
      mergedHead: string | null;
    };
    expect(ghState.state).toBe("OPEN");
    expect(ghState.reviews).toEqual([{ state: "APPROVED", pr: PR }]);

    // Step 2a: First click on Merge only arms confirmation (does not merge yet).
    const firstMergeClick = await data.clickMergePr(state, row, work, run);
    expect(firstMergeClick.step).toBe("armed");
    expect(state.mergeArmed).toBe("P1.SS1.SH1");
    ghState = JSON.parse(readFileSync(gh.stateFile, "utf8"));
    expect(ghState.state).toBe("OPEN");
    expect(readLedger(ledgerPath(work)).records.length).toBe(beforeCount + 1);

    // Cancel disarms confirmation cleanly.
    data.cancelMergePr(state, "P1.SS1.SH1");
    expect(state.mergeArmed).toBeNull();

    // Step 2b: Re-arm, then second click confirms and merges.
    expect((await data.clickMergePr(state, row, work, run)).step).toBe("armed");
    const confirmed = await data.clickMergePr(state, row, work, run);
    expect(confirmed.ok).toBe(true);
    expect(confirmed.step).toBe("merged");
    expect(row.merged).toBe(true);
    expect(state.mergeArmed).toBeNull();

    // GitHub PR state changed to MERGED at the exact head commit.
    ghState = JSON.parse(readFileSync(gh.stateFile, "utf8"));
    expect(ghState.state).toBe("MERGED");
    expect(ghState.mergedHead).toBe(head);

    // Exactly two ledger records written by approve + merge: pr.approve and pr.merge.
    const added = readLedger(ledgerPath(work)).records.slice(beforeCount);
    expect(added.map((r) => r.kind)).toEqual(["pr.approve", "pr.merge"]);
    expect(added[0]?.actor).toBe("fleet-admiral");
    expect(added[0]?.data).toMatchObject({ pr: PR, item: "P1.SS1.SH1", head });
    expect(added[1]?.data).toMatchObject({ pr: PR, item: "P1.SS1.SH1", head });

    // Reloading the panel reflects approved + merged + Captain sign-off.
    const afterList = await run(listCall.positional, listCall.options);
    const afterRow = data.parsePrList(afterList.json)[0];
    expect(afterRow.approved).toBe(true);
    expect(afterRow.merged).toBe(true);
    expect(afterRow.signoff.signedOff).toBe(true);
    expect(data.overall(afterRow)).toBe("merged");

    // Rendering prDetail in GPUI mock succeeds for both unmerged and merged rows.
    const theme = {
      foreground: "#fff",
      muted: "#aaa",
      dim: "#777",
      accent: "#48f",
      accent_foreground: "#fff",
      border: "#333",
      surface: "#222",
      raised: "#282828",
      hover: "#333",
      background: "#111",
    };
    expect(
      prs.prDetail(theme, afterRow, { slug: "local:p", path: work }, state),
    ).toBeTruthy();
  });

  it("shows a small Ship's commanding Commander sign-off beside Fleet Admiral approval", async () => {
    const PR = "https://github.com/scratch/demo/pull/43";
    const { folder, work } = makeScratchRepo(PR, "task");
    const gh = statefulFakeGh(joinPath(p, folder, "fake-gh"), PR);
    const run = makeRunner(gh.program);

    await launchShip(work, "P1.SS1.SH1");
    // A Ship launched before decision D18, when a small Ship had no Captain: a Commander commands it.
    {
      const old = readBridgeLog(work, "P1.SS1.SH1");
      if (old === undefined) throw new Error("no log");
      writeBridgeLog(work, {
        ...old,
        commanding_officer: { rank: "commander" },
      });
    }
    const berth = getBerth(work, "P1.SS1.SH1.T1", { ship: "P1.SS1.SH1" }).berth
      .path;
    const head = git(work, "rev-parse", "refs/heads/fleet/cmd/P1.SS1.SH1.T1");
    for (const sector of ["windows", "macos"]) {
      await appendEvent(work, {
        kind: "pr.verify",
        actor: "watcher",
        data: {
          pr: PR,
          item: "P1.SS1.SH1.T1",
          head,
          sector,
          result: "pass",
          detail: "",
        },
      });
    }
    await shipReport(
      { state: "done", line: "small ship signed off" },
      { cwd: berth },
    );

    const listCall = data.prListArgs(work);
    const listRes = await run(listCall.positional, listCall.options);
    const row = data.parsePrList(listRes.json)[0];
    expect(data.officerSignoffText(row)).toBe(
      "Commander (P1.SS1.SH1.T1) signed off — small ship signed off",
    );

    const beforeCount = readLedger(ledgerPath(work)).records.length;
    const state = data.createPrPanelState();
    expect((await data.approvePr(state, row, work, run)).ok).toBe(true);
    expect((await data.clickMergePr(state, row, work, run)).step).toBe("armed");
    expect((await data.clickMergePr(state, row, work, run)).step).toBe(
      "merged",
    );

    const added = readLedger(ledgerPath(work)).records.slice(beforeCount);
    expect(added.map((r) => r.kind)).toEqual(["pr.approve", "pr.merge"]);
  });
});
