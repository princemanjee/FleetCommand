// Plan task 117: the Linux smoke test through WSL (scripts/linux-smoke.ts).
// The default suite runs only fast tests that start no process: the skip logic and the release
// target. Anything that starts a process or WSL is opt-in, because a Bun crash (segmentation
// fault) was seen when the default Windows suite ran it after thousands of spawns:
//   FLEET_LINUX_SMOKE=1 bun test test/linux-smoke.test.ts   (also runs the fake core and the real smoke test)
//   bun run smoke:linux                                     (the real smoke test alone, Windows with WSL)
import { expect, setDefaultTimeout, test } from "bun:test";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RELEASE_TARGETS } from "../scripts/release-targets.ts";
import { NOT_TESTED, runLinuxSmoke } from "../scripts/linux-smoke.ts";
import { createHcClient } from "../src/herdr/client.ts";
import { openSocketSession } from "../src/herdr/transport.ts";

setDefaultTimeout(600_000);

const OPT_IN = process.env.FLEET_LINUX_SMOKE === "1";

test("the Linux x64 and arm64 release targets exist", () => {
  expect(RELEASE_TARGETS.map((t) => t.file)).toContain("fleetctl-linux-x64");
  expect(RELEASE_TARGETS.map((t) => t.file)).toContain("fleetctl-linux-arm64");
});

test("the smoke test fails plainly, building nothing, on a machine with no Linux target", async () => {
  const out: string[] = [];
  const calls: string[][] = [];
  const code = await runLinuxSmoke({
    out: (l) => out.push(l),
    platform: "win32",
    wsl: (args) => {
      calls.push(args);
      return args.includes("uname")
        ? { code: 0, out: "riscv64", err: "" }
        : { code: 0, out: "ok", err: "" };
    },
  });
  expect(code).toBe(1);
  expect(out.join("\n")).toContain(
    "linux smoke: FAIL (no Linux release target for machine riscv64)",
  );
  // Only the tool probe and `uname -m` ran: nothing was built or copied.
  expect(calls).toHaveLength(2);
});

test("the smoke test is skipped, with exit 0, on macOS", async () => {
  const out: string[] = [];
  expect(
    await runLinuxSmoke({ out: (l) => out.push(l), platform: "darwin" }),
  ).toBe(0);
  expect(out.join("\n")).toMatch(/linux smoke: SKIPPED \(darwin has no WSL/);
});

test("the smoke test is skipped on Windows without wsl.exe", async () => {
  const out: string[] = [];
  const code = await runLinuxSmoke({
    out: (l) => out.push(l),
    platform: "win32",
    wsl: undefined,
  });
  expect(code).toBe(0);
  expect(out.join("\n")).toContain(
    "linux smoke: SKIPPED (wsl.exe was not found)",
  );
});

test("the smoke test is skipped on Windows when the distribution lacks the tools", async () => {
  const out: string[] = [];
  const code = await runLinuxSmoke({
    out: (l) => out.push(l),
    platform: "win32",
    wsl: () => ({ code: 1, out: "", err: "no distribution" }),
  });
  expect(code).toBe(0);
  expect(out.join("\n")).toContain(
    "SKIPPED (no WSL distribution with git, sh and node",
  );
});

test("what was not tested on Linux is always listed", () => {
  expect(NOT_TESTED.length).toBeGreaterThan(0);
  expect(NOT_TESTED[0]).toContain("real herdr-core");
});

test.skipIf(!OPT_IN)(
  "the fake core runs, lists, kills and removes a terminal",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "fc-fakecore-"));
    const path =
      process.platform === "win32"
        ? String.raw`\\.\pipe\fc-fakecore-${process.pid}`
        : join(dir, "core.sock");
    const core = spawn(
      process.execPath,
      [join(import.meta.dir, "..", "scripts", "linux-smoke", "fake-core.mjs")],
      {
        stdio: ["pipe", "pipe", "pipe"],
        env: { ...process.env, FAKE_CORE_PATH: path },
      },
    );
    try {
      await new Promise<void>((done, fail) => {
        core.stdout.on("data", (d: Buffer) => {
          if (d.toString().includes("fake-core ready")) done();
        });
        let err = "";
        core.stderr.on("data", (d: Buffer) => {
          err += d.toString();
        });
        core.on("exit", () => fail(new Error(`the fake core exited: ${err}`)));
      });
      const session = await openSocketSession(path, { timeoutMs: 10_000 });
      try {
        const client = createHcClient(session);
        await client.hello();
        const run = await client.call("terminal.run", {
          argv: ["prog"],
          labels: { "fleet.task": "T1" },
          name: "cmd-t1",
        });
        const live = await client.call("terminal.list", {
          labels: { "fleet.task": "T1" },
        });
        expect(live.terminals.map((t) => t.address)).toEqual([run.address]);
        await expect(
          client.call("terminal.rm", { terminal: run.address }),
        ).rejects.toThrow();
        const killed = await client.call("terminal.kill", {
          terminal: run.address,
        });
        expect(killed.state).toBe("finished");
        expect(
          (
            await client.call("terminal.list", {
              labels: { "fleet.task": "T1" },
            })
          ).terminals,
        ).toEqual([]);
        await client.call("terminal.rm", { terminal: run.address });
        expect(
          (await client.call("terminal.list", { all: true })).terminals,
        ).toEqual([]);
      } finally {
        session.close();
      }
    } finally {
      // The core stops when its input ends; wait for it so nothing outlives the test.
      const gone = new Promise<void>((done) => core.on("exit", () => done()));
      core.stdin.end();
      await Promise.race([gone, new Promise((r) => setTimeout(r, 5000))]);
      core.kill();
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test.skipIf(!OPT_IN)(
  "the real smoke test passes, or is skipped where WSL is absent",
  async () => {
    const out: string[] = [];
    expect(await runLinuxSmoke({ out: (l) => out.push(l) })).toBe(0);
    expect(out.join("\n")).toMatch(/linux smoke: (PASS|SKIPPED)/);
  },
);
