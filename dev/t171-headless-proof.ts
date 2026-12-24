// Task P10.SS1.SH1.T171 proof: agents and a FleetView proof open no window on the owner's desktop and take no focus.
//
//   bun dev/t171-headless-proof.ts <out folder>
//
// It reads the desktop's window list and the app in front, then, in a private herdr-core and a fleet home of its own
// (the owner's core, window and fleet home are never touched): dispatches 3 throwaway Tasks (three scratch repos, the
// stand-in harness, so no model is used), opens a real FleetView window through dev/proof-window.ts, checks that the
// window shows none of the three agents, shows one with `fleetctl agent show` (what FleetView runs when the owner
// opens an agent) and checks the window now holds it, then reads the window list and the app in front again. It
// prints both lists and fails when a window appeared on a screen or the app in front changed.
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { openProofWindow, type ProofWindow } from "./proof-window.ts";

const out = resolve(process.argv[2] ?? "t171-shots");
mkdirSync(out, { recursive: true });
const root = realpathSync(mkdtempSync(join(tmpdir(), "ft171-")));
const fleetHome = join(root, "fh");
mkdirSync(fleetHome, { recursive: true });
process.env.FLEET_HOME = fleetHome;

const { startCore } = await import("./dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");
const { commission } = await import("../src/commission.ts");
const { importPlan } = await import("../src/plan-store.ts");
const { dispatchTask } = await import("../src/dispatch.ts");
const { agentsInWindow, showAgent } = await import("../src/agent-window.ts");
const { closeAgent } = await import("../src/adapters.ts");
const { createHcClient } = await import("../src/herdr/client.ts");
const { connectHc } = await import("../src/herdr/transport.ts");
const { registerSpacedock } = await import("../src/fleet-home.ts");
const { readFileSync } = await import("node:fs");

const log: string[] = [];
const say = (l: string) => {
  log.push(l);
  console.log(l);
};

// ------------------------------------------------------------------ the desktop, read only
interface Win {
  pid: number;
  app: string;
  x: number;
  y: number;
  w: number;
  h: number;
  title?: string;
}
interface Desk {
  front: string;
  windows: Win[];
  screens: { x: number; y: number; w: number; h: number }[];
}
const MAC_JXA = `ObjC.import("CoreGraphics"); ObjC.import("AppKit");
const ws = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(1 | 16, 0)));
const screens = []; const s = $.NSScreen.screens; for (let i = 0; i < s.count; i++) { const f = s.objectAtIndex(i).frame; screens.push({ x: f.origin.x, y: f.origin.y, w: f.size.width, h: f.size.height }); }
JSON.stringify({ windows: ws.filter((w) => w.kCGWindowLayer === 0).map((w) => ({ pid: w.kCGWindowOwnerPID, app: w.kCGWindowOwnerName, x: w.kCGWindowBounds.X, y: w.kCGWindowBounds.Y, w: w.kCGWindowBounds.Width, h: w.kCGWindowBounds.Height })), screens })`;
const WIN_PS = `Add-Type @"
using System; using System.Text; using System.Runtime.InteropServices;
public static class W {
  public delegate bool P(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(P p, IntPtr l);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern int GetWindowThreadProcessId(IntPtr h, out int pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out R r);
  public struct R { public int L, T, Rt, B; }
}
"@
$list = New-Object System.Collections.ArrayList
[W]::EnumWindows({ param($h, $l) if ([W]::IsWindowVisible($h)) { $sb = New-Object System.Text.StringBuilder 256; [void][W]::GetWindowText($h, $sb, 256); if ($sb.Length -gt 0) { $p = 0; [void][W]::GetWindowThreadProcessId($h, [ref]$p); $r = New-Object W+R; [void][W]::GetWindowRect($h, [ref]$r); $n = (Get-Process -Id $p -ErrorAction SilentlyContinue).ProcessName; [void]$list.Add(@{ pid = $p; app = $n; title = $sb.ToString(); x = $r.L; y = $r.T; w = $r.Rt - $r.L; h = $r.B - $r.T }) } }; $true }, [IntPtr]::Zero) | Out-Null
$fp = 0; [void][W]::GetWindowThreadProcessId([W]::GetForegroundWindow(), [ref]$fp)
Add-Type -AssemblyName System.Windows.Forms
$sc = [System.Windows.Forms.Screen]::AllScreens | ForEach-Object { @{ x = $_.Bounds.X; y = $_.Bounds.Y; w = $_.Bounds.Width; h = $_.Bounds.Height } }
@{ front = (Get-Process -Id $fp -ErrorAction SilentlyContinue).ProcessName; windows = $list; screens = @($sc) } | ConvertTo-Json -Depth 4 -Compress`;

function readDesk(): Desk {
  if (process.platform === "darwin") {
    const r = spawnSync("osascript", ["-l", "JavaScript", "-e", MAC_JXA], {
      encoding: "utf8",
      windowsHide: true,
    });
    if (r.status !== 0) throw new Error(`window list: ${r.stderr}`);
    const d = JSON.parse(r.stdout) as Omit<Desk, "front">;
    const f = spawnSync(
      "sh",
      ["-c", 'lsappinfo info -only name "$(lsappinfo front)"'],
      { encoding: "utf8", windowsHide: true },
    );
    const front =
      /"(?:LSDisplayName|name)"="([^"]*)"/.exec(f.stdout)?.[1] ??
      f.stdout.trim().split(/\s/)[0] ??
      "";
    return { ...d, front: front.replace(/^"|"$/g, "") };
  }
  if (process.platform === "win32") {
    const shell =
      spawnSync("pwsh", ["-NoProfile", "-Command", "exit 0"], {
        windowsHide: true,
      }).status === 0
        ? "pwsh"
        : "powershell";
    const file = join(root, "desk.ps1");
    writeFileSync(file, WIN_PS);
    const r = spawnSync(shell, ["-NoProfile", "-File", file], {
      encoding: "utf8",
      windowsHide: true,
    });
    if (r.status !== 0) throw new Error(`window list: ${r.stderr}`);
    const d = JSON.parse(r.stdout) as Desk;
    return {
      front: d.front ?? "",
      windows: d.windows ?? [],
      screens: d.screens ?? [],
    };
  }
  throw new Error("this proof reads the desktop on macOS and Windows only");
}
const key = (w: Win) => `${w.pid}|${w.app}|${w.title ?? ""}`;
const onAScreen = (w: Win, d: Desk) =>
  d.screens.some(
    (s) =>
      w.x < s.x + s.w && w.x + w.w > s.x && w.y < s.y + s.h && w.y + w.h > s.y,
  );

// ------------------------------------------------------------------ the run
const hc = spawnSync(
  process.platform === "win32" ? "where" : "sh",
  process.platform === "win32" ? ["hc"] : ["-c", "command -v hc"],
  {
    encoding: "utf8",
    windowsHide: true,
  },
)
  .stdout.split(/\r?\n/)[0]
  ?.trim() as string;
const app = findHerdrApp({ includeDefault: true }) as string;
const appHome = mkdtempSync(
  join(process.platform === "win32" ? tmpdir() : "/tmp", "fh171-"),
);
const before = readDesk();
say(`before: in front "${before.front}"; ${before.windows.length} windows`);
for (const w of before.windows)
  say(
    `  ${w.app} (pid ${w.pid}) ${w.title ?? ""} at ${w.x},${w.y} ${w.w}x${w.h}`,
  );

const core = startCore(hc, fleetHome);
Object.assign(process.env, core.env);
const env = { ...core.env, HERDR_APP_HOME: appHome, HERDR_APP_PATH: app };
const run = (a: string[]) =>
  spawnSync(app, a, {
    env,
    encoding: "utf8",
    timeout: 30_000,
    windowsHide: true,
  });
const shot = (name: string) => {
  const f = join(out, `${name}.png`);
  const r = run(["shot", f]);
  say(`frame: ${f} ${r.status === 0 ? "" : r.stderr}`);
};
const git = (cwd: string, ...args: string[]) => {
  const r = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    windowsHide: true,
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
};
const plan = readFileSync(
  resolve(import.meta.dir, "..", "test", "fixtures", "plan-sample.json"),
  "utf8",
);
const fake = {
  name: "claude-code",
  description: "stand-in harness (no model)",
  program: process.execPath,
  args: [
    resolve(import.meta.dir, "..", "test", "fixtures", "fake-harness.mjs"),
  ],
  modelFlag: "--model",
  cheapModel: "x",
  trustPrompts: [],
};
let win: ProofWindow | undefined;
const addresses: string[] = [];
const failed: string[] = [];
const session = await connectHc({ env: core.env, timeoutMs: 60_000 });
const client = createHcClient(session);
try {
  await client.hello();
  say(
    `agents_in_window: ${agentsInWindow() ? "on" : "off (headless, the default)"}`,
  );
  // 3 throwaway Tasks, one per scratch repo.
  for (const n of [1, 2, 3]) {
    const dir = join(root, `throwaway-${n}`);
    mkdirSync(dir);
    git(dir, "init", "-q");
    git(dir, "config", "user.email", "t@example.invalid");
    git(dir, "config", "user.name", "t");
    writeFileSync(join(dir, "a.txt"), "a\n");
    writeFileSync(join(dir, ".gitignore"), ".fleet/\n");
    git(dir, "add", "a.txt", ".gitignore");
    git(dir, "commit", "-q", "-m", "init");
    await commission(dir);
    await importPlan(dir, plan, { home: root });
    registerSpacedock({
      spacedock: { name: `throwaway-${n}`, path: dir },
    } as Parameters<typeof registerSpacedock>[0]);
    const r = await dispatchTask(
      client,
      {
        task: "P1.SS1.SH2.T1",
        repo: dir,
        kind: "build",
        shipClass: fake,
        show: agentsInWindow(),
      },
      { home: root, ledger: { home: root, mirrorDir: null } },
    );
    addresses.push(r.address);
    const t = await client.call("terminal.get", { terminal: r.address });
    say(
      `dispatched ${r.task} in throwaway-${n} as ${r.address}: herdr.space=${t.labels?.["herdr.space"] ?? "(none)"} fleet.space=${t.labels?.["fleet.space"]} keep=${t.keep}`,
    );
  }
  const mid = readDesk();
  say(
    `after the dispatches: in front "${mid.front}"; ${mid.windows.length} windows`,
  );

  // A real FleetView window on the private core, hidden.
  const il: string[] = [];
  const ic = runInstallCommand(["ui"], {
    out: (l) => il.push(l),
    err: (l) => il.push(l),
    herdrHome: appHome,
    env,
    srcDir: resolve(import.meta.dir, "..", "src"),
    execPath: process.execPath,
    ask: () => false,
  });
  if (ic !== 0) throw new Error(`install ui: ${il.join("\n")}`);
  writeFileSync(
    join(appHome, "shared.json"),
    JSON.stringify({ "frame.welcomed": "finished" }),
  );
  win = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-t171-${process.pid}`,
  });
  say(
    `FleetView window opened ${win.how}${win.pid ? ` (pid ${win.pid})` : ""}`,
  );
  for (let i = 0; run(["status"]).status !== 0; i++) {
    if (i > 120) throw new Error("no window");
    await sleep(500);
  }
  run(["do", "layout.switch", "--name", "fleet-view"]);
  await sleep(8000);
  shot("1-fleetview-agents-headless");
  const tabsOf = () => {
    const r = run(["ls"]);
    const ls = JSON.parse(r.stdout || "{}") as {
      spaces?: {
        name?: string;
        tabs?: { terminals?: { terminal?: string }[] }[];
      }[];
    };
    return (ls.spaces ?? []).flatMap((s) =>
      (s.tabs ?? []).flatMap((t) =>
        (t.terminals ?? []).map((x) => String(x.terminal)),
      ),
    );
  };
  const shownBefore = addresses.filter((a) => tabsOf().includes(a));
  say(
    `window tabs holding the 3 agents: ${shownBefore.length === 0 ? "none" : shownBefore.join(", ")}`,
  );
  if (shownBefore.length > 0)
    failed.push(`the window gave ${shownBefore.join(", ")} a tab on its own`);

  // What FleetView runs when the owner opens an agent.
  const shown = await showAgent(client, addresses[0] as string);
  say(
    `fleetctl agent show ${shown.address}: ${shown.outcome} (space ${shown.space}, tab ${shown.tab})`,
  );
  let held = false;
  for (let i = 0; i < 40 && !held; i++) {
    held = tabsOf().includes(addresses[0] as string);
    if (!held) await sleep(500);
  }
  say(`after agent show, the window holds ${addresses[0]}: ${held}`);
  if (!held)
    failed.push(`agent show did not put ${addresses[0]} in the window`);
  run(["do", "agent.focus", "--terminal", addresses[0] as string]);
  await sleep(3000);
  shot("2-opened-agent-in-window");
} finally {
  for (const a of addresses) await closeAgent(client, a).catch(() => undefined);
  session.close?.();
  win?.close();
  await sleep(2000);
  core.stop();
}
const after = readDesk();
say(`after: in front "${after.front}"; ${after.windows.length} windows`);
const had = new Set(before.windows.map(key));
const appeared = after.windows.filter((w) => !had.has(key(w)));
for (const w of appeared)
  say(
    `  new: ${w.app} (pid ${w.pid}) ${w.title ?? ""} at ${w.x},${w.y} ${w.w}x${w.h} ${onAScreen(w, after) ? "ON A SCREEN" : "off every screen"}`,
  );
const visible = appeared.filter((w) => onAScreen(w, after));
if (visible.length > 0)
  failed.push(
    `${visible.length} new window(s) on a screen: ${visible.map((w) => w.app).join(", ")}`,
  );
if (after.front !== before.front)
  failed.push(
    `the app in front changed from "${before.front}" to "${after.front}"`,
  );
say(
  failed.length === 0
    ? "\nRESULT: no window appeared on a screen and nothing took focus"
    : `\nRESULT: FAILED\n  ${failed.join("\n  ")}`,
);
writeFileSync(join(out, "run-log.txt"), log.join("\n"));
rmSync(appHome, { recursive: true, force: true, maxRetries: 5 });
rmSync(root, { recursive: true, force: true, maxRetries: 5 });
process.exit(failed.length === 0 ? 0 : 1);
