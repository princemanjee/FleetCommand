// Task P2.SS1.SH1.T42 (mirror of PC task P10.SS1.SH1.T37): "Publish the docs update" must publish. The
// publish runs where Docker answers (this machine, else a paired Sector from .verify-sectors.json, the Mac
// first) and its outcome goes back on the decision. Stand-in programs only: nothing is built or pushed.
import { afterAll, describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  failureLine,
  type PublishPlace,
  publishPlaces,
  publishWhereDockerAnswers,
  type Run,
} from "../src/docs-publish-run.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-docs-run-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const at = () => new Date("2026-12-03T00:20:00Z");
const SHA = "6b935d1b862be95d0faac4ac7a92d4add5ede942";

function place(
  where: string,
  docker: boolean,
  result = { code: 0, output: "" },
): PublishPlace & { built: string[] } {
  const built: string[] = [];
  return {
    where,
    built,
    docker: async () => ({ ok: docker, why: docker ? "29.0" : "no daemon" }),
    publish: async (c) => {
      built.push(c);
      return result;
    },
  };
}

describe("publishing where Docker answers", () => {
  test("builds on the first place whose Docker answers, and only there", async () => {
    const pc = place("this machine (pc)", false);
    const mac = place("Sector macos (mac)", true);
    const r = await publishWhereDockerAnswers([pc, mac], SHA, { now: at });
    expect(r.ok).toBe(true);
    expect(pc.built).toEqual([]);
    expect(mac.built).toEqual([SHA]);
    expect(r.status).toEqual({
      state: "published",
      line: "Published 6b935d1 to gh-pages from Sector macos (mac).",
      at: "2026-12-03T00:20:00.000Z",
      commit: SHA,
      where: "Sector macos (mac)",
    });
  });

  test("a build or push that fails is reported with its reason", async () => {
    const mac = place("Sector macos (mac)", true, {
      code: 1,
      output:
        "building...\n[pages] git push --quiet origin gh-pages:gh-pages failed: Permission denied\n",
    });
    const r = await publishWhereDockerAnswers([mac], SHA, { now: at });
    expect(r.ok).toBe(false);
    expect(r.status.state).toBe("failed");
    expect(r.status.line).toContain("failed on Sector macos (mac) (exit 1)");
    expect(r.status.line).toContain("Permission denied");
  });

  test("no Docker anywhere: nothing is built and each machine's answer is named", async () => {
    const pc = place("this machine (pc)", false);
    const r = await publishWhereDockerAnswers([pc], SHA, {
      now: at,
      skipped: ["macos"],
    });
    expect(r.ok).toBe(false);
    expect(pc.built).toEqual([]);
    expect(r.status.line).toContain("this machine (pc): no daemon");
    expect(r.status.line).toContain("Sector macos not tried");
    expect(r.status.line).toContain("fleetctl hold publish-docs");
  });

  test("the failure line keeps what pages:publish said and stays short", () => {
    expect(failureLine("a\nb\nPROBLEM: x is broken\nc\n")).toBe(
      "PROBLEM: x is broken",
    );
    expect(failureLine("")).toBe("no output");
    expect(failureLine("z".repeat(500)).length).toBe(300);
  });
});

describe("where the publish may run", () => {
  test("this machine first, then the Mac from .verify-sectors.json through hc exec", async () => {
    const root = join(base, "repo");
    mkdirSync(root, { recursive: true });
    writeFileSync(
      join(root, ".verify-sectors.json"),
      JSON.stringify({
        sectors: { macos: { machine: "mac", remotePath: "~/FleetCommand" } },
      }),
    );
    const calls: string[][] = [];
    const run: Run = async (cmd, args, opts) => {
      calls.push([cmd, ...args, `cwd=${opts?.cwd ?? ""}`]);
      return { code: cmd === "docker" ? 1 : 0, output: "" };
    };
    const { places, skipped } = publishPlaces(root, {
      run,
      platform: "win32",
      settings: { paired_sectors: ["windows", "macos", "linux1"] } as never,
    });
    expect(skipped).toEqual(["linux1"]);
    expect(places.map((p) => p.where.split(" (")[0])).toEqual([
      "this machine",
      "Sector macos",
    ]);
    const r = await publishWhereDockerAnswers(places, SHA, { now: at });
    expect(r.ok).toBe(true);
    // Docker asked here, then on the Mac; the build ran on the Mac with the named commit.
    expect(calls[0]?.[0]).toBe("docker");
    const remote = calls.slice(1).map((c) => c.join(" "));
    expect(remote[0]).toContain("exec --on mac");
    expect(remote[0]).toContain("docker info");
    expect(remote[1]).toContain("exec --on mac");
    expect(remote[1]).toContain(`bun run pages:publish -- --commit ${SHA}`);
    expect(remote[1]).toContain("git fetch --quiet origin");
  });

  test("with Docker here, the build runs in this repository with the named commit", async () => {
    const root = join(base, "here");
    mkdirSync(root, { recursive: true });
    const calls: string[][] = [];
    const run: Run = async (cmd, args, opts) => {
      calls.push([cmd, ...args, `cwd=${opts?.cwd ?? ""}`]);
      return { code: 0, output: "" };
    };
    const { places } = publishPlaces(root, {
      run,
      platform: "darwin",
      settings: { paired_sectors: ["windows", "macos"] } as never,
    });
    const r = await publishWhereDockerAnswers(places, SHA, { now: at });
    expect(r.ok).toBe(true);
    expect(calls[1]).toEqual([
      "bun",
      "run",
      "pages:publish",
      "--",
      "--commit",
      SHA,
      `cwd=${root}`,
    ]);
  });
});
