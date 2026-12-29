// Task P20.SS3.SH1.T1 (spec #25): `fleetctl agent ls` shows a REPORT column beside STATE,
// read from the latest ship.report for the agent's Task in its spacedock's existing ledger.
import { afterAll, describe, expect, test } from "bun:test";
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
import { runAgentCommand } from "../src/agent-cli.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { appendEvent } from "../src/ledger.ts";

const base = realpathSync(
  mkdtempSync(join(tmpdir(), "fleetctl-agent-report-")),
);
afterAll(() => rmSync(base, { recursive: true, force: true }));
let n = 0;

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

/** A commissioned repository with one commit (no plan needed). */
function repo(): string {
  const root = join(base, `repo${n++}`);
  mkdirSync(root);
  git(root, "init", "-q");
  git(root, "config", "user.email", "t@example.invalid");
  git(root, "config", "user.name", "t");
  writeFileSync(join(root, "a.txt"), "a\n");
  git(root, "add", "a.txt");
  git(root, "commit", "-q", "-m", "init");
  mkdirSync(join(root, ".fleet"), { recursive: true });
  return root;
}

function term(over: Partial<Terminal>): Terminal {
  return {
    address: "t1",
    argv: [],
    cols: 200,
    created_ms: 0,
    cwd: "/work",
    labels: { "fleet.class": "claude-code" },
    rows: 120,
    screen: "exact",
    state: "live",
    ...over,
  };
}

async function ls(terminals: Terminal[], now: Date, json = false) {
  const out: string[] = [];
  const err: string[] = [];
  const session = {
    request: (method: string) => {
      if (method === "hello")
        return Promise.resolve({
          generation: 1,
          core: {},
          features: [],
          methods: [],
        });
      if (method === "terminal.list")
        return Promise.resolve({ terminals, hidden_finished: 0, machines: [] });
      return Promise.resolve({});
    },
    close: () => {},
  } as unknown as HcSession;
  const code = await runAgentCommand(json ? ["ls", "--json"] : ["ls"], {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    connect: async () => session,
    asleep: () => [],
    now: () => now,
  });
  return { code, out, err };
}

describe("agent ls REPORT column", () => {
  test("shows the latest ship.report state and its age beside STATE, from the existing ledger", async () => {
    const root = repo();
    // Earlier records for the same Task are already in the ledger before the agent is listed.
    await appendEvent(
      root,
      {
        kind: "ship.report",
        actor: "cmd-P1.SS1.SH1.T1",
        data: { state: "working", line: "earlier" },
      },
      { mirrorDir: null },
    );
    const rec = (
      await appendEvent(
        root,
        {
          kind: "ship.report",
          actor: "cmd-P1.SS1.SH1.T1",
          data: { state: "blocked", line: "waiting on the tests" },
        },
        { mirrorDir: null },
      )
    ).record;
    // Another Task's report must not leak into this Task's row.
    await appendEvent(
      root,
      {
        kind: "ship.report",
        actor: "cmd-P9.SS9.SH9.T9",
        data: { state: "failed", line: "someone else" },
      },
      { mirrorDir: null },
    );
    const now = new Date(Date.parse(rec.ts) + 5 * 60_000);
    const terminals = [
      term({
        address: "t1",
        name: "a1",
        labels: {
          "fleet.class": "claude-code",
          "fleet.task": "P1.SS1.SH1.T1",
        },
        cwd: root,
        status: { state: "idle" },
      }),
      term({
        address: "t2",
        name: "a2",
        labels: { "fleet.class": "codex", "fleet.task": "P1.SS1.SH1.T2" },
        cwd: root,
        status: { state: "working" },
      }),
      term({
        address: "t3",
        name: "a3",
        labels: { "fleet.class": "codex" },
        cwd: root,
        status: { state: "idle" },
      }),
    ];

    const t = await ls(terminals, now);
    expect(t.code).toBe(0);
    expect(t.err).toEqual([]);
    expect(t.out[0]).toMatch(
      /^ADDRESS\s+NAME\s+CLASS\s+STATE\s+REPORT\s+MODEL\s+TURN\s+CWD$/,
    );
    // REPORT sits between STATE and MODEL; a row with no report shows "-".
    expect(t.out[1]).toMatch(
      /^t1\s+a1\s+claude-code\s+waiting for orders\s+blocked 5m ago\s+-\s+0\s+/,
    );
    // TURN is the turn it is on: a working agent's first reads 1 (ticket D2).
    expect(t.out[2]).toMatch(/^t2\s+a2\s+codex\s+working\s+-\s+-\s+1\s+/);
    expect(t.out[3]).toMatch(
      /^t3\s+a3\s+codex\s+waiting for orders\s+-\s+-\s+0\s+/,
    );

    const j = await ls(terminals, now, true);
    expect(j.code).toBe(0);
    const rows = JSON.parse(j.out.join("\n")) as Record<string, unknown>[];
    expect(rows[0]?.report).toEqual({
      state: "blocked",
      line: "waiting on the tests",
      at: rec.ts,
      age: "5m ago",
    });
    expect("report" in (rows[1] as object)).toBe(false);
    expect("report" in (rows[2] as object)).toBe(false);
  });

  test("a fresh report reads just now; a long-ago one reads hours or days", async () => {
    const root = repo();
    const rec = (
      await appendEvent(
        root,
        {
          kind: "ship.report",
          actor: "cmd-P2.SS1.SH1.T1",
          data: { state: "done", line: "finished" },
        },
        { mirrorDir: null },
      )
    ).record;
    const at = Date.parse(rec.ts);
    const row = (offsetMs: number) =>
      term({
        address: "t1",
        name: "a1",
        labels: {
          "fleet.class": "claude-code",
          "fleet.task": "P2.SS1.SH1.T1",
        },
        cwd: root,
        status: { state: "idle" },
      });
    const early = await ls([row(0)], new Date(at + 10_000));
    expect(early.out[1]).toMatch(
      /^t1\s+a1\s+claude-code\s+waiting for orders\s+done just now\s+/,
    );
    const later = await ls([row(0)], new Date(at + 3 * 3_600_000));
    expect(later.out[1]).toMatch(
      /^t1\s+a1\s+claude-code\s+waiting for orders\s+done 3h ago\s+/,
    );
    const days = await ls([row(0)], new Date(at + 3 * 86_400_000));
    expect(days.out[1]).toMatch(
      /^t1\s+a1\s+claude-code\s+waiting for orders\s+done 3d ago\s+/,
    );
  });
});
