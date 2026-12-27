// Task P8.SS1.SH1.T81: the watcher runs on every machine. On 7 Dec no machine ran `fleetctl watch` (only
// `fleetctl hq` started it, nothing after a reboot), so the owner's recommended "Unblock it" decisions were
// never auto-approved. install and upgrade now add a per-user login item that runs `fleetctl watch --ensure`,
// and `--ensure` waits for herdr-core and starts the watcher in its kept terminal.
// Pure: a stand-in runner and file store; no login item, registry value or launchd job is ever touched.
import { describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AutostartDeps,
  autostartStatus,
  disableAutostart,
  enableAutostart,
  launchAgentPlist,
  type Platform,
  plistPath,
  RUN_KEY,
  RUN_VALUE,
  runValue,
  taskXml,
} from "../src/watch-autostart.ts";
import {
  ENSURE_WAIT_MS,
  ensureWatcher,
  runWatchCommand,
} from "../src/watch-cli.ts";
import { watcherPaths } from "../src/watcher.ts";

const HOME = join(tmpdir(), "t81-home");
function fake(
  platform: Platform,
  program = "/opt/fleet/bin/fleetctl",
  o: { noTasks?: boolean } = {},
) {
  const files = new Map<string, string>();
  const ran: string[][] = [];
  let reg: string | undefined;
  let task: string | undefined;
  const d: AutostartDeps = {
    platform,
    home: HOME,
    program,
    uid: 501,
    run: async (argv) => {
      ran.push(argv);
      if (argv[0] === "schtasks") {
        if (argv[1] === "/create" && !o.noTasks)
          task = files.get(argv[argv.indexOf("/xml") + 1] as string);
        if (argv[1] === "/delete") task = undefined;
        return task === undefined && argv[1] !== "/delete"
          ? { code: 1, stdout: "", stderr: "ERROR: Access is denied." }
          : { code: 0, stdout: task ?? "", stderr: "" };
      }
      if (argv[0] === "reg" && argv[1] === "add") {
        reg = argv[argv.indexOf("/d") + 1];
        return { code: 0, stdout: "", stderr: "" };
      }
      if (argv[0] === "reg" && argv[1] === "query")
        return reg === undefined
          ? { code: 1, stdout: "", stderr: "not found" }
          : {
              code: 0,
              stdout: `\r\n${RUN_KEY}\r\n    ${RUN_VALUE}    REG_SZ    ${reg}\r\n`,
              stderr: "",
            };
      if (argv[0] === "reg" && argv[1] === "delete") {
        reg = undefined;
        return { code: 0, stdout: "", stderr: "" };
      }
      return { code: 0, stdout: "", stderr: "" };
    },
    files: {
      read: (p) => files.get(p),
      write: (p, t) => {
        files.set(p, t);
      },
      remove: (p) => {
        files.delete(p);
      },
    },
  };
  return { d, files, ran };
}

describe("P8.SS1.SH1.T81: a login item keeps the watcher running on every machine", () => {
  test("macOS: a LaunchAgent that runs `watch --ensure` at login and every 30 s, loaded with launchctl", async () => {
    const { d, files, ran } = fake("darwin");
    expect((await autostartStatus(d)).on).toBe(false);
    const r = await enableAutostart(d);
    expect(r.ok).toBe(true);
    const plist = files.get(plistPath(HOME)) ?? "";
    expect(plist).toContain("<string>/opt/fleet/bin/fleetctl</string>");
    expect(plist).toContain("<string>--ensure</string>");
    expect(plist).toContain("<key>RunAtLoad</key>");
    expect(plist).toContain("<integer>30</integer>");
    expect(ran).toContainEqual([
      "launchctl",
      "bootstrap",
      "gui/501",
      plistPath(HOME),
    ]);
    expect(await autostartStatus(d)).toMatchObject({ on: true, stale: false });
    // A second install changes nothing.
    ran.length = 0;
    expect((await enableAutostart(d)).line).toContain("already on");
    expect(ran).toEqual([]);
  });

  test("macOS: an item left by another fleetctl is brought up to date", async () => {
    const { d, files } = fake("darwin");
    files.set(plistPath(HOME), launchAgentPlist("/old/fleetctl", HOME));
    expect(await autostartStatus(d)).toMatchObject({ on: true, stale: true });
    await enableAutostart(d);
    expect(await autostartStatus(d)).toMatchObject({ on: true, stale: false });
  });

  test("P30.SS1.SH1.T38: an item with the old 5 minutes is brought up to date on macOS and Linux", async () => {
    for (const platform of ["darwin", "linux"] as const) {
      const { d, files } = fake(platform);
      await enableAutostart(d);
      const [path, text] = [...files].find(([, t]) =>
        /<integer>30<|OnUnitActiveSec=30/.test(t),
      ) as [string, string];
      files.set(
        path,
        text.replace(/(<integer>|OnUnitActiveSec=)30/, (_, k) => `${k}300`),
      );
      expect((await autostartStatus(d)).stale).toBe(true);
      await enableAutostart(d);
      expect((await autostartStatus(d)).stale).toBe(false);
    }
  });

  test("P30.SS1.SH1.T38, Windows: a scheduled task every 30 s, on battery too, one run at a time; the Run value goes", async () => {
    const { d, files, ran } = fake("win32", "D:/R&D/bin/fleetctl.exe");
    await d.run(["reg", "add", RUN_KEY, "/d", runValue(d.program)]);
    expect(await autostartStatus(d)).toMatchObject({ on: true, stale: true });
    const r = await enableAutostart(d);
    expect(r).toMatchObject({ ok: true });
    expect(r.line).toContain("every 30 s");
    expect(files.size).toBe(0); // the task's file is taken away again
    expect(await autostartStatus(d)).toMatchObject({
      on: true,
      stale: false,
      command: runValue(d.program),
    });
    expect((await d.run(["reg", "query", RUN_KEY])).code).toBe(1);
    const task = taskXml(d.program);
    // Windows repeats a trigger once a minute at most: two of them, half a minute apart.
    expect(task.match(/<Interval>PT1M</g)).toHaveLength(2);
    expect(task).toContain("T00:00:00</StartBoundary>");
    expect(task).toContain("T00:00:30</StartBoundary>");
    expect(task).toContain("<MultipleInstancesPolicy>IgnoreNew<");
    expect(task).toContain("<DisallowStartIfOnBatteries>false<");
    expect(task).toContain("<RunLevel>LeastPrivilege<");
    ran.length = 0;
    expect((await enableAutostart(d)).line).toContain("already on");
    expect(ran.some((a) => a[1] === "/create")).toBe(false);
    await disableAutostart(d);
    expect((await autostartStatus(d)).on).toBe(false);
  });

  test("Windows, the task refused: a Run value (no administrator) through a headless console, and the line says so", async () => {
    const { d } = fake("win32", "D:/Fleet/bin/fleetctl.exe", { noTasks: true });
    const r = await enableAutostart(d);
    expect(r.ok).toBe(true);
    expect(r.line).toContain("at login only");
    expect(r.line).toContain("Access is denied");
    const st = await autostartStatus(d);
    expect(st.on).toBe(true);
    expect(st.command).toBe(runValue(d.program));
    expect(st.command).toStartWith("conhost.exe --headless ");
    expect(st.command).toEndWith(" watch --ensure");
    expect((await disableAutostart(d)).ok).toBe(true);
    expect((await autostartStatus(d)).on).toBe(false);
  });

  test("Linux: a systemd user timer; a machine with no user session says so and adds nothing", async () => {
    const { d, files, ran } = fake("linux");
    expect((await enableAutostart(d)).ok).toBe(true);
    expect(
      [...files.keys()].some((k) => k.endsWith("fleet-watcher.timer")),
    ).toBe(true);
    expect(ran).toContainEqual([
      "systemctl",
      "--user",
      "enable",
      "--now",
      "fleet-watcher.timer",
    ]);
    const none = fake("linux");
    none.d.run = async () => ({ code: 1, stdout: "", stderr: "no bus" });
    const r = await enableAutostart(none.d);
    expect(r.ok).toBe(false);
    expect(r.line).toContain("no systemd user session");
    expect(none.files.size).toBe(0);
  });

  test("`fleetctl watch autostart on|status` goes through the same steps", async () => {
    const { d } = fake("darwin");
    const out: string[] = [];
    const o = {
      out: (l: string) => out.push(l),
      err: (l: string) => out.push(l),
      autostart: d,
    };
    expect(await runWatchCommand(["autostart", "status"], o)).toBe(1);
    expect(await runWatchCommand(["autostart", "on"], o)).toBe(0);
    expect(await runWatchCommand(["autostart"], o)).toBe(0);
    expect(out.at(-1)).toContain("--ensure");
    expect(await runWatchCommand(["autostart", "sideways"], o)).toBe(2);
  });
});

describe("P8.SS1.SH1.T81: watch --ensure", () => {
  test("a watcher holding the lock is enough: herdr-core is not asked", async () => {
    const home = mkdtempSync(join(tmpdir(), "t81-ensure-"));
    try {
      const paths = watcherPaths(home);
      mkdirSync(paths.dir, { recursive: true });
      writeFileSync(
        paths.pid,
        JSON.stringify({
          pid: process.pid,
          token: "t81",
          started: new Date().toISOString(),
        }),
      );
      let asked = 0;
      const r = await ensureWatcher(home, {
        connect: async () => {
          asked++;
          throw new Error("no core");
        },
      });
      expect(r).toMatchObject({ ok: true, pid: process.pid, started: false });
      expect(asked).toBe(0);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("waits for herdr-core after a login, then gives up with the reason", async () => {
    const home = mkdtempSync(join(tmpdir(), "t81-ensure-"));
    // The time is the test's own: each question takes 40 of the 60 ms, on a slow machine too, where the first alone took all.
    let at = Date.now();
    const clock = spyOn(Date, "now").mockImplementation(() => at);
    try {
      let asked = 0;
      const r = await ensureWatcher(home, {
        waitMs: 60,
        everyMs: 10,
        connect: async () => {
          asked++;
          at += 40;
          throw new Error("connect ENOENT");
        },
      });
      expect(r.ok).toBe(false);
      expect(asked).toBe(2);
      if (!r.ok) expect(r.problem).toContain("connect ENOENT");
    } finally {
      clock.mockRestore();
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("P4.SS1.SH1.T18: the wait is long (the core may open hours after login) and ends when a watcher starts meanwhile", async () => {
    expect(ENSURE_WAIT_MS).toBeGreaterThanOrEqual(3_600_000);
    const home = mkdtempSync(join(tmpdir(), "t18-ensure-"));
    try {
      const paths = watcherPaths(home);
      let asked = 0;
      const r = await ensureWatcher(home, {
        waitMs: 60_000,
        everyMs: 10,
        connect: async () => {
          asked++;
          if (asked === 3) {
            mkdirSync(paths.dir, { recursive: true });
            writeFileSync(
              paths.pid,
              JSON.stringify({
                pid: process.pid,
                token: "t18",
                started: new Date().toISOString(),
              }),
            );
          }
          throw new Error("no core");
        },
      });
      expect(r).toMatchObject({ ok: true, pid: process.pid, started: false });
      expect(asked).toBe(3);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("a kept fleet-watcher terminal holding only a shell gets the start line typed into it", async () => {
    const home = mkdtempSync(join(tmpdir(), "t81-ensure-"));
    try {
      const paths = watcherPaths(home);
      const sent: unknown[] = [];
      const started: unknown[] = [];
      const client = {
        call: (async (method: string, params: Record<string, unknown>) => {
          if (method === "terminal.list")
            return {
              terminals: [
                {
                  address: "t6s",
                  state: "live",
                  foreground: { argv: ["pwsh"] },
                },
              ],
            };
          if (method === "terminal.send") {
            sent.push(params);
            // The watcher the line starts takes the lock.
            mkdirSync(paths.dir, { recursive: true });
            writeFileSync(
              paths.pid,
              JSON.stringify({
                pid: process.pid,
                token: "t81",
                started: "now",
              }),
            );
            return {};
          }
          if (method === "terminal.run") started.push(params);
          return {};
        }) as never,
      };
      const r = await ensureWatcher(home, {
        client,
        waitMs: 0,
        startWaitMs: 50,
        argv: ["fleetctl", "watch"],
      });
      expect(r).toMatchObject({ ok: true, pid: process.pid, started: true });
      expect(sent).toHaveLength(1);
      expect(started).toEqual([]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
