// Ticket 35: window-opening steps wait while the owner is working. Every test here uses a
// stand-in for the idle time and for the pop-up: no window opens and nothing is shown.
import { describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  canShowPrompt,
  DEFAULT_IDLE_SECONDS,
  headlessLine,
  isHeadlessLinux,
  LINUX_PROMPT_SCRIPT,
  type OwnerChoice,
  type OwnerPrompt,
  type OwnerWaitDeps,
  ownerWaitSettings,
  parseDbusIdle,
  parseMacIdle,
  parseXprintidle,
  parseWindowsIdle,
  promptCommand,
  WINDOWS_PROMPT_SCRIPT,
  readIdleSeconds,
  runOwnerCommand,
  waitForOwner,
} from "../src/owner-wait.ts";

/** A stand-in clock: each sleep moves time on; the owner's idle seconds follow a script. */
function stand(
  idleAt: (tick: number) => number | undefined,
  opts: { enabled?: boolean; popup?: boolean; limit?: number } = {},
) {
  let tick = 0;
  const log: string[] = [];
  let answer: (c: OwnerChoice | undefined) => void = () => {};
  let closed = 0;
  const deps: OwnerWaitDeps = {
    settings: {
      enabled: opts.enabled ?? true,
      idleSeconds: opts.limit ?? 180,
      countdownSeconds: 30,
    },
    idleSeconds: () => idleAt(tick),
    prompt: (what, seconds) => {
      log.push(`prompt: ${what} (${seconds}s)`);
      if (opts.popup === false) return undefined;
      const p: OwnerPrompt = {
        choice: new Promise((r) => {
          answer = r;
        }),
        close: () => {
          closed++;
        },
      };
      return p;
    },
    sleep: async () => {
      tick++;
      await Promise.resolve();
    },
    pollMs: 1,
  };
  return {
    deps,
    log,
    answer: (c: OwnerChoice | undefined) => answer(c),
    ticks: () => tick,
    closed: () => closed,
  };
}

describe("waitForOwner (stand-in idle time, no window)", () => {
  it("runs at once and shows nothing when no one is at the computer", async () => {
    const s = stand(() => 9999);
    expect(await waitForOwner("the colours test", s.deps)).toBe("clear");
    expect(s.log).toEqual([]);
    expect(s.ticks()).toBe(0);
  });

  it("runs at once when the idle time cannot be read", async () => {
    const s = stand(() => undefined);
    expect(await waitForOwner("x", s.deps)).toBe("clear");
    expect(s.log).toEqual([]);
  });

  it("holds while the owner is active, asks once, and runs when he has been idle long enough", async () => {
    // Active for 5 polls, then idle past the limit.
    const s = stand((t) => (t < 5 ? 2 : 200));
    expect(await waitForOwner("the lcars shot", s.deps)).toBe("idle");
    expect(s.log).toEqual(["prompt: the lcars shot (30s)"]);
    expect(s.ticks()).toBe(5);
    expect(s.closed()).toBe(1);
  });

  it("'Run now' runs it while the owner is still active", async () => {
    const s = stand(() => 1);
    const r = waitForOwner("a window", s.deps);
    s.answer("run-now");
    expect(await r).toBe("run-now");
    expect(s.closed()).toBe(1);
  });

  it("the countdown ending runs it (the pop-up answers run-now) while the owner is still active", async () => {
    const s = stand(() => 1);
    const r = waitForOwner("a window", s.deps);
    s.answer("run-now");
    expect(await r).toBe("run-now");
    expect(s.log).toEqual(["prompt: a window (30s)"]);
  });

  it("Hold keeps the step waiting (the pop-up stays silent) until the owner goes idle, and it asks only once", async () => {
    const s = stand((t) => (t < 8 ? 1 : 500));
    const r = waitForOwner("a window", s.deps);
    expect(await r).toBe("idle");
    expect(s.log.length).toBe(1);
    expect(s.ticks()).toBe(8);
  });

  it("a pop-up that closes with no answer keeps holding until idle", async () => {
    const s = stand((t) => (t < 3 ? 1 : 500));
    const r = waitForOwner("a window", s.deps);
    s.answer(undefined);
    expect(await r).toBe("idle");
  });

  it("holds even where no pop-up can be shown", async () => {
    const s = stand((t) => (t < 2 ? 1 : 500), { popup: false });
    expect(await waitForOwner("a window", s.deps)).toBe("idle");
    expect(s.ticks()).toBe(2);
  });

  it("a headless machine runs it at once, reads no idle time, shows no pop-up, and says so once", async () => {
    let read = 0;
    const told: string[] = [];
    const s = stand(() => 1);
    s.deps.idleSeconds = () => {
      read++;
      return 1;
    };
    s.deps.headless = () => true;
    s.deps.onHeadless = (w) => told.push(w);
    expect(await waitForOwner("the shot", s.deps)).toBe("headless");
    expect(read).toBe(0);
    expect(s.log).toEqual([]);
    expect(told).toEqual(["the shot"]);
    // The setting off still wins.
    const t = stand(() => 1, { enabled: false });
    t.deps.headless = () => true;
    expect(await waitForOwner("x", t.deps)).toBe("off");
  });

  it("the setting off runs it without reading the idle time", async () => {
    let read = 0;
    const s = stand(() => 1, { enabled: false });
    s.deps.idleSeconds = () => {
      read++;
      return 1;
    };
    expect(await waitForOwner("a window", s.deps)).toBe("off");
    expect(read).toBe(0);
    expect(s.log).toEqual([]);
  });

  it("the idle limit is the setting's", async () => {
    const s = stand(() => 100, { limit: 60 });
    expect(await waitForOwner("x", s.deps)).toBe("clear");
    const t = stand(() => 100, { limit: 120 });
    const r = waitForOwner("x", t.deps);
    t.answer("run-now");
    expect(await r).toBe("run-now");
  });
});

describe("the idle time and the pop-up (parsing and commands only)", () => {
  it("reads the Windows idle time in milliseconds", () => {
    expect(parseWindowsIdle("1500\r\n")).toBe(1.5);
    expect(parseWindowsIdle("garbage")).toBeUndefined();
  });

  it("reads the macOS HID idle time in nanoseconds", () => {
    const ioreg = '    | |   "HIDIdleTime" = 4200000000\n';
    expect(parseMacIdle(ioreg)).toBe(4.2);
    expect(parseMacIdle("nothing")).toBeUndefined();
  });

  it("asks the platform's own tool, through an argument list", () => {
    const calls: string[][] = [];
    expect(
      readIdleSeconds("darwin", (p, a) => {
        calls.push([p, ...a]);
        return '"HIDIdleTime" = 2000000000';
      }),
    ).toBe(2);
    expect(calls[0]).toEqual(["ioreg", "-c", "IOHIDSystem"]);
    expect(
      readIdleSeconds("win32", (p, a) => {
        calls.push([p, ...a]);
        return "3000";
      }),
    ).toBe(3);
    expect(calls[1]?.[0]).toBe("powershell");
    expect(calls[1]?.join(" ")).toContain("GetLastInputInfo");
    // A headless Linux machine asks nothing.
    const none: string[] = [];
    expect(
      readIdleSeconds(
        "linux",
        (p) => {
          none.push(p);
          return "1";
        },
        {},
      ),
    ).toBeUndefined();
    expect(none).toEqual([]);
  });

  it("reads the Linux idle time from GNOME, then KDE, then xprintidle (gap G7)", () => {
    expect(parseDbusIdle("(uint64 4200,)\n")).toBe(4.2);
    expect(parseDbusIdle("(uint32 1500,)")).toBe(1.5);
    expect(parseDbusIdle("Error: no such name")).toBeUndefined();
    expect(parseXprintidle("2500\n")).toBe(2.5);
    expect(parseXprintidle("couldn't open display")).toBeUndefined();

    // GNOME answers: nothing else is asked.
    const calls: string[] = [];
    const gnome = readIdleSeconds(
      "linux",
      (p, a) => {
        calls.push([p, ...a].join(" "));
        return "(uint64 7000,)";
      },
      { WAYLAND_DISPLAY: "wayland-0" },
    );
    expect(gnome).toBe(7);
    expect(calls.length).toBe(1);
    expect(calls[0]).toContain("org.gnome.Mutter.IdleMonitor.GetIdletime");

    // KDE: GNOME's monitor is missing, the screensaver interface answers.
    const kde: string[] = [];
    expect(
      readIdleSeconds(
        "linux",
        (p, a) => {
          kde.push([p, ...a].join(" "));
          return a.includes("org.freedesktop.ScreenSaver")
            ? "(uint32 3000,)"
            : undefined;
        },
        { WAYLAND_DISPLAY: "wayland-0" },
      ),
    ).toBe(3);
    expect(kde.length).toBe(2);

    // Any X11 desktop: xprintidle, which needs DISPLAY.
    const x: string[] = [];
    const reader = (p: string) => {
      x.push(p);
      return p === "xprintidle" ? "9000" : undefined;
    };
    expect(readIdleSeconds("linux", reader, { DISPLAY: ":0" })).toBe(9);
    expect(x).toEqual(["gdbus", "gdbus", "xprintidle"]);
    // Wayland only: xprintidle is not asked, and nothing answering means unknown.
    x.length = 0;
    expect(
      readIdleSeconds("linux", reader, { WAYLAND_DISPLAY: "wayland-0" }),
    ).toBeUndefined();
    expect(x).toEqual(["gdbus", "gdbus"]);
  });

  it("a Linux machine with no DISPLAY and no WAYLAND_DISPLAY is headless; other systems never are", () => {
    expect(isHeadlessLinux("linux", {})).toBe(true);
    expect(isHeadlessLinux("linux", { DISPLAY: " " })).toBe(true);
    expect(isHeadlessLinux("linux", { DISPLAY: ":0" })).toBe(false);
    expect(isHeadlessLinux("linux", { WAYLAND_DISPLAY: "wayland-0" })).toBe(
      false,
    );
    expect(isHeadlessLinux("darwin", {})).toBe(false);
    expect(isHeadlessLinux("win32", {})).toBe(false);
  });

  it("the pop-up commands are always on top, have Hold and Run now, count down, and take the text from the environment", () => {
    const w = promptCommand("win32");
    const text = WINDOWS_PROMPT_SCRIPT;
    expect(w?.args).toContain("-EncodedCommand");
    expect(text).toContain("0x08000000"); // never takes focus
    expect(w?.program).toBe("powershell");
    expect(text).toContain("TopMost = $true");
    expect(text).toContain("Run now");
    expect(text).toContain("Hold");
    expect(text).toContain("FLEET_WAIT_SECONDS");
    expect(text).toContain("$env:FLEET_WAIT_WHAT");
    const m = promptCommand("darwin");
    expect(m?.program).toBe("osascript");
    expect(m?.args.join(" ")).toContain('"Run now"');
    expect(m?.args.join(" ")).toContain("FLEET_WAIT_WHAT");
    const l = promptCommand("linux");
    expect(l?.program).toBe("sh");
    expect(l?.args[0]).toBe("-c");
    expect(l?.args[1]).toBe(LINUX_PROMPT_SCRIPT);
    expect(LINUX_PROMPT_SCRIPT).toContain("zenity --question");
    expect(LINUX_PROMPT_SCRIPT).toContain('--ok-label="Run now"');
    expect(LINUX_PROMPT_SCRIPT).toContain("--cancel-label=Hold");
    expect(LINUX_PROMPT_SCRIPT).toContain('--timeout="$FLEET_WAIT_SECONDS"');
    expect(LINUX_PROMPT_SCRIPT).toContain("--no-markup");
    expect(LINUX_PROMPT_SCRIPT).toContain('"$FLEET_WAIT_WHAT');
    expect(promptCommand("freebsd")).toBeUndefined();
  });

  // The stand-in zenity is a shell script, so this runs where sh does (the Mac and Linux).
  it.skipIf(process.platform === "win32")(
    "the Linux pop-up answers run-now on Run now and on the countdown, holds on Hold, and keeps the text out of the script (stand-in zenity)",
    () => {
      // A stand-in zenity that exits with the code in ZENITY_EXIT_<n>, where n counts its calls.
      const dir = mkdtempSync(join(tmpdir(), "fc-zen-"));
      try {
        const fake = join(dir, "zenity");
        writeFileSync(
          fake,
          [
            "#!/bin/sh",
            'n=$(cat "$ZEN_DIR/n" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "$ZEN_DIR/n"',
            'printf "%s\\n" "$@" > "$ZEN_DIR/args$n"',
            'eval "exit \\${ZENITY_EXIT_$n:-0}"',
          ].join("\n"),
        );
        chmodSync(fake, 0o755);
        const run = (exits: number[]) => {
          rmSync(join(dir, "n"), { force: true });
          const env: Record<string, string> = {
            PATH: `${dir}:${process.env.PATH ?? ""}`,
            ZEN_DIR: dir,
            FLEET_WAIT_WHAT: 'a "quoted" $(touch /nope) step',
            FLEET_WAIT_SECONDS: "7",
          };
          exits.forEach((e, i) => {
            env[`ZENITY_EXIT_${i + 1}`] = String(e);
          });
          const r = spawnSync("sh", ["-c", LINUX_PROMPT_SCRIPT], {
            env,
            encoding: "utf8",
          });
          return r.stdout;
        };
        expect(run([0])).toBe("run-now"); // Run now
        expect(readFileSync(join(dir, "args1"), "utf8")).toContain(
          'a "quoted" $(touch /nope) step\nwill open windows',
        );
        expect(readFileSync(join(dir, "args1"), "utf8")).toContain(
          "--timeout=7",
        );
        expect(run([5])).toBe("run-now"); // the countdown ended
        expect(run([1, 0])).toBe("run-now"); // Hold, then Run now
        expect(readFileSync(join(dir, "args2"), "utf8")).toContain(
          "is on hold",
        );
        expect(run([1, 1])).toBe(""); // Hold, then the dialog closed: keep holding
        expect(run([255])).toBe(""); // an error: no answer
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it("Linux shows the pop-up only on a desktop with zenity", () => {
    const has = () => "/usr/bin/zenity";
    const no = () => null;
    expect(canShowPrompt("linux", { DISPLAY: ":0" }, has)).toBe(true);
    expect(canShowPrompt("linux", { WAYLAND_DISPLAY: "w" }, has)).toBe(true);
    expect(canShowPrompt("linux", { DISPLAY: ":0" }, no)).toBe(false);
    expect(canShowPrompt("linux", {}, has)).toBe(false);
    expect(canShowPrompt("darwin", {}, no)).toBe(true);
    expect(canShowPrompt("win32", {}, no)).toBe(true);
  });
});

describe("the setting and the command", () => {
  const home = () => mkdtempSync(join(tmpdir(), "fc-ow-"));

  it("is on with 180 seconds by default", () => {
    const h = home();
    try {
      expect(ownerWaitSettings({}, h)).toEqual({
        enabled: true,
        idleSeconds: DEFAULT_IDLE_SECONDS,
        countdownSeconds: 30,
      });
    } finally {
      rmSync(h, { recursive: true, force: true });
    }
  });

  it("`owner set off` and the environment turn the wait off; `owner set on --idle` sets the time", async () => {
    const h = home();
    try {
      const out: string[] = [];
      const err: string[] = [];
      const o = {
        out: (l: string) => out.push(l),
        err: (l: string) => err.push(l),
        homeDir: h,
        env: {},
      };
      expect(await runOwnerCommand(["set", "off"], o)).toBe(0);
      expect(ownerWaitSettings({}, h).enabled).toBe(false);
      expect(ownerWaitSettings({ FLEET_OWNER_WAIT: "on" }, h).enabled).toBe(
        true,
      );
      expect(
        await runOwnerCommand(
          ["set", "on", "--idle", "90", "--countdown", "10"],
          o,
        ),
      ).toBe(0);
      expect(ownerWaitSettings({}, h)).toEqual({
        enabled: true,
        idleSeconds: 90,
        countdownSeconds: 10,
      });
      expect(
        ownerWaitSettings({ FLEET_OWNER_IDLE_SECONDS: "30" }, h).idleSeconds,
      ).toBe(30);
      expect(await runOwnerCommand(["show"], o)).toBe(0);
      expect(out.at(-1)).toBe("wait on, countdown 10 seconds, idle 90 seconds");
      expect(await runOwnerCommand(["set", "maybe"], o)).toBe(1);
      expect(await runOwnerCommand(["wait"], o)).toBe(1);
    } finally {
      rmSync(h, { recursive: true, force: true });
    }
  });

  it("`owner wait` prints how it cleared, with a stand-in idle time", async () => {
    const out: string[] = [];
    const err: string[] = [];
    const s = stand((t) => (t < 2 ? 0 : 999));
    const code = await runOwnerCommand(["wait", "the", "shot"], {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      deps: s.deps,
    });
    expect(code).toBe(0);
    expect(out).toEqual(["idle"]);
    expect(err).toEqual(["holding for the owner: the shot"]);
    expect(s.log).toEqual(["prompt: the shot (30s)"]);
  });

  it("`owner wait` on a headless Linux machine prints headless and one line saying why", async () => {
    const out: string[] = [];
    const err: string[] = [];
    const s = stand(() => 0);
    s.deps.headless = () => true;
    const code = await runOwnerCommand(["wait", "the", "shot"], {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      deps: s.deps,
    });
    expect(code).toBe(0);
    expect(out).toEqual(["headless"]);
    expect(err).toEqual([headlessLine("the shot")]);
    expect(s.log).toEqual([]);
  });
});
