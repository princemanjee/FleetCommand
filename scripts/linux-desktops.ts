// `bun run linux:desktops`: the owner's remote desktops into the six Linux containers, through Apache
// Guacamole on the Mac (task P2.SS1.SH1.T69). Each container serves an Xfce desktop on VNC with the
// FleetCommand window (the Herdr app in its FleetView layout) kept open in it (containers/linux/
// fleet-desktop.sh); Guacamole (containers/guacamole/compose.yaml) serves those desktops in a web
// browser on the Mac's port 8095, to the home network and the owner's tailnet.
//
//   bun run linux:desktops                  start Guacamole, then check each desktop
//   bun run linux:desktops -- --check       only check
//   bun run linux:desktops -- --dry-run     print every step and change nothing
//   bun run linux:desktops -- --only arch   limit the check to one container (repeatable)
//   bun run linux:desktops -- --pc <name>   the Sector whose numbers the desktops must match (prince-desktop)
//   bun run linux:desktops -- --no-numbers  skip the comparison with the PC
//
// The Guacamole sign-in is user `fleet` with the password kept in `fleetctl secret` as
// guacamole-password (made here once, at random, when it is missing; read it with
// `fleetctl secret get guacamole-password`). It is never printed or written anywhere: Guacamole's
// user-mapping.xml in the fleet home's linux/guacamole/ holds only its SHA-256 hash.
//
// The check, for each container: its desktop's X server runs, the FleetCommand window is open in
// the FleetView layout with no errors (`herdr-app status` there; a window that is not open is opened
// first), Guacamole signs in and lists the container's connection, and Guacamole reaches its VNC
// port. Then `fleetctl screen check` draws the Decisions and Dashboard pages on the PC and on each
// container, all fleets chosen, and every difference that involves a container fails that container.
//
// Docker work runs on the Mac only, so this refuses to run anywhere but macOS.
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { getFleetHome } from "../src/fleet-home.ts";
import {
  CONTAINERS,
  type Container,
  linuxStateDir,
  sectorName,
} from "./linux-containers.ts";
import {
  connectionOf,
  type Mode,
  type Modes,
  modeOf,
  readModes,
} from "./linux-desktop-mode.ts";
import type { LinuxResult } from "./linux-smoke.ts";
import { sshLongRun } from "./linux-smoke-containers.ts";

export const GUAC_PROJECT = "fc-guacamole";
export const GUAC_PORT = 8095;
export const GUAC_USER = "fleet";
export const GUAC_SECRET = "guacamole-password";
/**
 * How each container serves its desktop on the containers' Docker network (never published on the
 * Mac): Xfce on VNC, except Rocky 10, which has no X server to serve, so Weston on RDP; and the
 * full desktop over xrdp (RDP), except Arch, which has no xrdp and stays on VNC
 * (scripts/linux-desktop-mode.ts). Keep in step with the Dockerfiles.
 */
export type Desktop = {
  protocol: "vnc" | "rdp";
  port: number;
  /** xrdp serves it: it asks a sign-in and carries sound and file transfer. */
  xrdp: boolean;
  mode: Mode;
};
export function desktopOf(c: Container, mode: Mode = "window"): Desktop {
  return { ...connectionOf(c, mode), mode };
}
/** The PC's Sector name in the owner's fleet. */
export const DEFAULT_PC = "prince-desktop";

export type DesktopOptions = {
  checkOnly: boolean;
  dryRun: boolean;
  only: string[];
  pc: string;
  numbers: boolean;
};

export function parseDesktopArgs(argv: string[]): DesktopOptions {
  const o: DesktopOptions = {
    checkOnly: false,
    dryRun: false,
    only: [],
    pc: DEFAULT_PC,
    numbers: true,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--check") o.checkOnly = true;
    else if (a === "--dry-run") o.dryRun = true;
    else if (a === "--no-numbers") o.numbers = false;
    else if (a === "--pc") {
      const v = argv[++i];
      if (!v || v.startsWith("--"))
        throw new Error("linux:desktops: --pc takes a Sector name");
      o.pc = v;
    } else if (a === "--only") {
      const name = argv[++i];
      if (!name || !CONTAINERS.some((c) => c.name === name))
        throw new Error(
          `linux:desktops: --only takes one of ${CONTAINERS.map((c) => c.name).join(", ")}`,
        );
      o.only.push(name);
    } else throw new Error(`linux:desktops: unknown option ${a}`);
  }
  return o;
}

/** Where Guacamole's sign-in file lives: the fleet home's linux/guacamole (outlives any checkout). */
export function guacamoleHome(linuxState: string): string {
  return join(linuxState, "guacamole");
}

/** The SHA-256 of a password, as Guacamole's user-mapping.xml takes it (encoding="sha256"). */
export function passwordHash(password: string): string {
  return createHash("sha256").update(password, "utf8").digest("hex");
}

/** A new random password: 24 characters, letters, digits, - and _. */
export function newPassword(): string {
  return randomBytes(18).toString("base64url");
}

const xml = (s: string) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

/** The connection name Guacamole shows for a container. */
export function connectionName(c: Container, mode: Mode = "window"): string {
  return `${sectorName(c)} (${c.distro}${mode === "full" ? ", full desktop" : ""})`;
}

/** The sign-in xrdp's login asks; any is accepted (xrdp-setup.sh), so it carries no secret. */
export const XRDP_LOGIN = { username: "fleet", password: "not-checked" };

/**
 * The Kali Linux desktop (containers/kali/): not a Sector, so not in CONTAINERS, but served the same
 * way as a full desktop: Xfce over xrdp on the containers' network, any login accepted.
 */
export const KALI_CONNECTION_NAME = "fc-kali (Kali Linux, full desktop)";
export function kaliConnection(): string {
  return [
    `    <connection name="${KALI_CONNECTION_NAME}">`,
    "      <protocol>rdp</protocol>",
    '      <param name="hostname">fc-kali</param>',
    '      <param name="port">3389</param>',
    '      <param name="color-depth">24</param>',
    '      <param name="security">tls</param>',
    '      <param name="ignore-cert">true</param>',
    '      <param name="disable-gfx">true</param>',
    '      <param name="width">1600</param>',
    '      <param name="height">1000</param>',
    '      <param name="username">kali</param>',
    `      <param name="password">${XRDP_LOGIN.password}</param>`,
    '      <param name="resize-method">display-update</param>',
    '      <param name="enable-audio">true</param>',
    '      <param name="enable-drive">true</param>',
    '      <param name="drive-name">Fleet files</param>',
    '      <param name="drive-path">/var/lib/guacd/drive/fc-kali</param>',
    '      <param name="create-drive-path">true</param>',
    "    </connection>",
  ].join("\n");
}

/** Guacamole's user-mapping.xml: one user (password by hash only), one connection per container, and Kali. */
export function userMapping(
  user: string,
  hash: string,
  modes: Modes = {},
): string {
  if (!/^[0-9a-f]{64}$/.test(hash))
    throw new Error("linux:desktops: not a SHA-256 hash");
  const conns = CONTAINERS.map((c) => {
    const mode = modeOf(modes, c);
    const k = desktopOf(c, mode);
    return [
      `    <connection name="${xml(connectionName(c, mode))}">`,
      `      <protocol>${k.protocol}</protocol>`,
      `      <param name="hostname">${sectorName(c)}</param>`,
      `      <param name="port">${k.port}</param>`,
      '      <param name="color-depth">24</param>',
      ...(k.protocol === "rdp"
        ? [
            // The certificate is the container's own, made there.
            '      <param name="security">tls</param>',
            '      <param name="ignore-cert">true</param>',
            // Weston's RDP does not do the graphics pipeline guacd asks for first: the screen stays black.
            '      <param name="disable-gfx">true</param>',
            // Weston's output has one fixed size (fleet-desktop.sh), so the viewer asks for it.
            '      <param name="width">1600</param>',
            '      <param name="height">1000</param>',
          ]
        : []),
      ...(k.xrdp
        ? [
            `      <param name="username">${XRDP_LOGIN.username}</param>`,
            `      <param name="password">${XRDP_LOGIN.password}</param>`,
            // The window follows the browser's size; sound, clipboard and a file transfer folder
            // (Guacamole's file browser; guacd keeps it in the fc-guac-drive volume).
            '      <param name="resize-method">display-update</param>',
            '      <param name="enable-audio">true</param>',
            '      <param name="enable-drive">true</param>',
            '      <param name="drive-name">Fleet files</param>',
            `      <param name="drive-path">/var/lib/guacd/drive/${sectorName(c)}</param>`,
            '      <param name="create-drive-path">true</param>',
          ]
        : mode === "full" && k.protocol === "vnc"
          ? ['      <param name="clipboard-encoding">UTF-8</param>']
          : []),
      "    </connection>",
    ].join("\n");
  });
  return [
    "<!-- Written by bun run linux:desktops (scripts/linux-desktops.ts); written again at each run. -->",
    "<!-- The password is only a SHA-256 hash here; the password is in fleetctl secret (guacamole-password). -->",
    "<user-mapping>",
    `  <authorize username="${xml(user)}" password="${hash}" encoding="sha256">`,
    ...conns,
    kaliConnection(),
    "  </authorize>",
    "</user-mapping>",
    "",
  ].join("\n");
}

/** The `docker compose` arguments that start Guacamole. */
export function guacComposeArgs(composeFile: string): string[] {
  return ["compose", "-f", composeFile, "-p", GUAC_PROJECT, "up", "-d"];
}

/**
 * What a container is asked: read the window's status first; if it does not answer or is not in
 * FleetView, recycle a hung herdr-app and ask `fleet-desktop window` (bounded so a wedged window
 * cannot hang the probe for tens of minutes), then say whether the display server runs and print
 * `herdr-app status`.
 */
export const DESKTOP_PROBE =
  "d=$(/usr/local/bin/fleet-desktop display 2>/dev/null || echo :0); " +
  'out=$(DISPLAY="$d" timeout 45 ~/.local/bin/herdr-app status 2>&1); rc=$?; ' +
  `if [ "$rc" -ne 0 ] || ! printf '%s' "$out" | grep -q '"layout": *"fleet-view"'; then ` +
  'if [ "$rc" -ne 0 ] && pgrep -u "$(id -u)" -x herdr-app >/dev/null 2>&1; then ' +
  'pkill -u "$(id -u)" -x herdr-app >/dev/null 2>&1 || true; sleep 2; fi; ' +
  "timeout 120 /usr/local/bin/fleet-desktop window >/dev/null 2>&1 || true; " +
  "d=$(/usr/local/bin/fleet-desktop display 2>/dev/null || echo :0); " +
  'out=$(DISPLAY="$d" timeout 45 ~/.local/bin/herdr-app status 2>&1); fi; ' +
  'if pgrep -x Xvnc >/dev/null || pgrep -x weston >/dev/null || pgrep -x Xorg >/dev/null; then echo "desktop=up"; else echo "desktop=down"; fi; ' +
  "printf '%s\\n' \"$out\"";

/** How long one desktop probe waits: 4 minutes native, 8 under amd64 emulation (Rosetta). */
export function probeTimeoutMs(c: Container): number {
  return c.platform === "linux/amd64" ? 8 * 60_000 : 4 * 60_000;
}

/** How many attempts a desktop probe gets: 1 native, 2 under amd64 emulation (Rosetta). */
export function desktopProbeAttempts(c: Container): number {
  return c.platform === "linux/amd64" ? 2 : 1;
}

/** Whether `sshLongRun` stopped the probe because its timeout ran out (killed ssh exits 255). */
export function probeTimedOut(r: LinuxResult): boolean {
  return /linux:desktops: stopped after\b/.test(r.err);
}

export type WindowState = {
  /** The desktop's display server (Xvnc or Weston) runs. */
  desktop: boolean;
  layout?: string;
  errors: string[];
  overlays: string[];
  /** Why the window's state could not be read, or undefined. */
  unread?: string;
};

/** Read DESKTOP_PROBE's output: the desktop line, then `herdr-app status`'s JSON. */
export function parseWindow(out: string): WindowState {
  const desktop = /^desktop=up$/m.test(out);
  const at = out.indexOf("{");
  if (at < 0)
    return {
      desktop,
      errors: [],
      overlays: [],
      unread:
        out
          .replace(/^desktop=\w+$/m, "")
          .trim()
          .split(/\r?\n/)
          .pop() || "the window did not answer",
    };
  try {
    const s = JSON.parse(out.slice(at)) as {
      layout?: string;
      errors?: unknown[];
      overlays?: string[];
    };
    return {
      desktop,
      layout: s.layout,
      errors: (s.errors ?? []).map((e) =>
        typeof e === "string" ? e : JSON.stringify(e),
      ),
      overlays: s.overlays ?? [],
    };
  } catch {
    return {
      desktop,
      errors: [],
      overlays: [],
      unread: "the window's status is not JSON",
    };
  }
}

/**
 * Whether a `herdr-app status` error is an unreachable peer machine in the layout (for example an
 * offline laptop: `layout rog: cannot reach ...`). That peer being off is not a fault in this
 * container's desktop or window; the numbers check with the PC still catches a broken PC link.
 */
export function isOfflineMachineError(error: string): boolean {
  return /^layout\s+[^:\s]+:\s+cannot reach\b/i.test(error.trim());
}

/** What is wrong with a container's desktop and window, or an empty list. */
export function windowProblems(w: WindowState): string[] {
  const out: string[] = [];
  if (!w.desktop)
    out.push("the desktop's display server (Xvnc or Weston) is not running");
  if (w.unread !== undefined) {
    out.push(`the FleetCommand window is not open (${w.unread})`);
    return out;
  }
  if (w.layout !== "fleet-view")
    out.push(
      `the window shows layout ${w.layout ?? "none"}, not FleetView (fleet-view)`,
    );
  if (w.overlays.includes("frame-welcome"))
    out.push("the Herdr app's first-run welcome covers the window");
  for (const e of w.errors)
    if (!isOfflineMachineError(e)) out.push(`the window reports: ${e}`);
  return out;
}

/** One difference from `fleetctl screen check --json`. */
export type ScreenDifference = {
  kind?: string;
  machine: string;
  text: string;
};
export type ScreenMachine = {
  machine: string;
  fleet: string;
  ok: boolean;
  reason: string;
};
export type ScreenCheck = {
  ok: boolean;
  differences: ScreenDifference[];
  machines: ScreenMachine[];
};

/** The screen check's arguments: the PC and the chosen containers, Decisions and Dashboard, all fleets. */
export function screenCheckArgs(pc: string, chosen: Container[]): string[] {
  return [
    "screen",
    "check",
    "--machines",
    [pc, ...chosen.map(sectorName)].join(","),
    "--pages",
    "decisions,dashboard",
    "--choices",
    "all",
    "--json",
  ];
}

/** The screen check's lines about one container compared with the PC (it names a machine by its host name, fc-<name>). */
export function numbersProblems(
  c: Container,
  s: ScreenCheck,
  pc: string = DEFAULT_PC,
): string[] {
  const name = sectorName(c);
  const out: string[] = [];
  const m = s.machines.find((x) => x.fleet === name || x.machine === name);
  if (!m) out.push("the screen check did not draw its pages");
  else if (!m.ok) out.push(`its pages could not be drawn: ${m.reason}`);
  // The numbers are what the owner compares, each container against the PC (not against another
  // container whose snapshot lagged). The row lists are left out: each machine writes
  // its own fleet's rows its own way ("local" there, its name here), so they differ on every pair.
  for (const d of s.differences) {
    const pair = d.machine.split("/");
    if (
      pair.includes(name) &&
      pair.includes(pc) &&
      /the numbers differ/.test(d.text)
    )
      out.push(d.text);
    else if (d.kind === "unreachable" && d.machine === name) out.push(d.text);
  }
  return out;
}

export type HttpResult = { status: number; body: string };

export type DesktopDeps = {
  platform: string;
  repo: string;
  out: (line: string) => void;
  /** Run a program on the Mac; `input` is given on its standard input. */
  run: (
    cmd: string,
    args: string[],
    opts?: { env?: Record<string, string>; input?: string },
  ) => { code: number; stdout: string; stderr: string };
  /** Run a command in a container over SSH. */
  ssh: (
    c: Container,
    command: string,
    timeoutMs: number,
  ) => Promise<LinuxResult>;
  /** An HTTP request to Guacamole on the Mac. */
  http: (
    method: string,
    url: string,
    opts?: { form?: Record<string, string>; token?: string },
  ) => Promise<HttpResult>;
  writeFile: (path: string, text: string) => void;
  sleep: (ms: number) => Promise<void>;
  /** The fleet home's linux/ folder. */
  state: string;
  newPassword: () => string;
};

/** fleetctl from this checkout, so the check runs the code being worked on. */
function fleetctl(d: DesktopDeps, args: string[], input?: string) {
  return d.run("bun", [join(d.repo, "src", "cli.ts"), ...args], { input });
}

const base = (port = GUAC_PORT) => `http://127.0.0.1:${port}/guacamole`;

/** The Guacamole password from the secret store, made (and kept there) when it is missing. */
function guacPassword(
  d: DesktopDeps,
  dryRun: boolean,
): { password?: string; problem?: string; made?: boolean } {
  const got = fleetctl(d, ["secret", "get", GUAC_SECRET]);
  const have = got.stdout.replace(/\r?\n$/, "");
  if (got.code === 0 && have) return { password: have };
  if (dryRun) return { password: "dry-run", made: true };
  const password = d.newPassword();
  const set = fleetctl(d, ["secret", "set", GUAC_SECRET, "-"], password);
  if (set.code !== 0)
    return {
      problem: `fleetctl secret set ${GUAC_SECRET} failed: ${(set.stderr || set.stdout).trim() || `exit ${set.code}`}`,
    };
  return { password, made: true };
}

/** Start Guacamole: write its sign-in file from the secret and bring its two containers up. Returns a problem or null. */
export async function startGuacamole(
  o: Pick<DesktopOptions, "dryRun">,
  d: DesktopDeps,
): Promise<string | null> {
  const pw = guacPassword(d, o.dryRun);
  if (pw.problem || pw.password === undefined)
    return pw.problem ?? "no Guacamole password";
  if (pw.made)
    d.out(
      `Guacamole password: made a new one and kept it as fleetctl secret ${GUAC_SECRET}`,
    );
  const home = guacamoleHome(d.state);
  const mapping = join(home, "user-mapping.xml");
  d.out(
    `Guacamole sign-in: user ${GUAC_USER}, password from fleetctl secret ${GUAC_SECRET}; ${mapping} holds its hash`,
  );
  if (!o.dryRun)
    d.writeFile(
      mapping,
      userMapping(GUAC_USER, passwordHash(pw.password), readModes(d.state)),
    );
  const composeFile = join(d.repo, "containers", "guacamole", "compose.yaml");
  const args = guacComposeArgs(composeFile);
  d.out(`run: docker ${args.join(" ")}`);
  if (o.dryRun) return null;
  const r = d.run("docker", args, {
    env: { FC_GUACAMOLE_HOME: home, FC_GUACAMOLE_PORT: String(GUAC_PORT) },
  });
  if (r.code !== 0)
    return `docker compose failed for Guacamole: ${(r.stderr || r.stdout).trim().split(/\r?\n/).pop() ?? `exit ${r.code}`} (are the containers up? bun run linux:containers)`;
  // The web app takes a little while to start.
  for (let i = 0; i < 60; i++) {
    const page = await d
      .http("GET", `${base()}/`)
      .catch(() => ({ status: 0, body: "" }));
    if (page.status === 200) {
      d.out(`Guacamole: up at http://<the Mac>:${GUAC_PORT}/guacamole/`);
      return null;
    }
    await d.sleep(2000);
  }
  return `Guacamole did not answer at ${base()}/ within 2 minutes (docker logs fc-guacamole)`;
}

/** Sign in to Guacamole and list its connection names. */
async function guacConnections(
  d: DesktopDeps,
  password: string,
): Promise<{ names?: string[]; problem?: string }> {
  const t = await d
    .http("POST", `${base()}/api/tokens`, {
      form: { username: GUAC_USER, password },
    })
    .catch((e) => ({ status: 0, body: String(e) }));
  if (t.status !== 200)
    return {
      problem: `Guacamole did not sign in user ${GUAC_USER} (HTTP ${t.status}); run bun run linux:desktops to start it`,
    };
  let token = "";
  let source = "default";
  try {
    const j = JSON.parse(t.body) as { authToken?: string; dataSource?: string };
    token = j.authToken ?? "";
    source = j.dataSource ?? source;
  } catch {}
  if (!token) return { problem: "Guacamole gave no sign-in token" };
  const r = await d
    .http("GET", `${base()}/api/session/data/${source}/connections`, { token })
    .catch((e) => ({ status: 0, body: String(e) }));
  await d
    .http("DELETE", `${base()}/api/tokens/${token}`, { token })
    .catch(() => null);
  if (r.status !== 200)
    return {
      problem: `Guacamole did not list its connections (HTTP ${r.status})`,
    };
  try {
    const j = JSON.parse(r.body) as Record<string, { name?: string }>;
    return { names: Object.values(j).map((x) => String(x.name ?? "")) };
  } catch {
    return { problem: "Guacamole's connection list is not JSON" };
  }
}

export type DesktopRow = { c: Container; problems: string[]; notes: string[] };

/** Check each chosen container's desktop, window, Guacamole connection and numbers. */
export async function checkDesktops(
  chosen: Container[],
  o: Pick<DesktopOptions, "pc" | "numbers" | "dryRun">,
  d: DesktopDeps,
): Promise<DesktopRow[]> {
  const rows: DesktopRow[] = chosen.map((c) => ({
    c,
    problems: [],
    notes: [],
  }));
  if (o.dryRun) {
    d.out(`check: ssh <each container> '${DESKTOP_PROBE}'`);
    d.out(
      `check: Guacamole sign-in as ${GUAC_USER} and its connections at ${base()}/api`,
    );
    d.out("check: docker exec fc-guacamole: each desktop's VNC or RDP port");
    if (o.numbers)
      d.out(`check: fleetctl ${screenCheckArgs(o.pc, chosen).join(" ")}`);
    return rows;
  }
  await Promise.all(
    rows.map(async (row) => {
      const timeoutMs = probeTimeoutMs(row.c);
      const attempts = desktopProbeAttempts(row.c);
      for (let attempt = 1; attempt <= attempts; attempt++) {
        const r = await d.ssh(row.c, DESKTOP_PROBE, timeoutMs);
        if (probeTimedOut(r)) {
          if (attempt < attempts) {
            await d.sleep(2000);
            continue;
          }
          row.problems.push(
            `desktop probe timed out after ${timeoutMs / 60_000} minutes`,
          );
          return;
        }
        if (r.code === 255) {
          row.problems.push(
            `not reached over SSH (start it: bun run linux:containers --only ${row.c.name})`,
          );
          return;
        }
        const w = parseWindow(`${r.out}\n${r.err}`);
        if (w.unread !== undefined && attempt < attempts) {
          await d.sleep(2000);
          continue;
        }
        row.problems.push(...windowProblems(w));
        return;
      }
    }),
  );

  const modes = readModes(d.state);
  const pw = fleetctl(d, ["secret", "get", GUAC_SECRET]);
  const password = pw.stdout.replace(/\r?\n$/, "");
  const g =
    pw.code === 0 && password
      ? await guacConnections(d, password)
      : {
          problem: `no Guacamole password in fleetctl secret ${GUAC_SECRET} (run bun run linux:desktops)`,
        };
  for (const row of rows) {
    if (g.problem) row.problems.push(g.problem);
    else if (!g.names?.includes(connectionName(row.c, modeOf(modes, row.c))))
      row.problems.push(
        `Guacamole has no connection "${connectionName(row.c, modeOf(modes, row.c))}" (run bun run linux:desktops to write it)`,
      );
  }
  if (!g.problem)
    for (const row of rows) {
      // Guacamole reaches each desktop by its container name on the containers' network.
      const k = desktopOf(row.c, modeOf(modes, row.c));
      const reach = d.run("docker", [
        "exec",
        "fc-guacamole",
        "bash",
        "-c",
        `exec 3<>/dev/tcp/${sectorName(row.c)}/${k.port}`,
      ]);
      if (reach.code !== 0)
        row.problems.push(
          `Guacamole cannot reach its desktop at ${sectorName(row.c)}:${k.port} (${k.protocol.toUpperCase()})`,
        );
    }

  if (o.numbers) {
    const live = rows.filter((r) => r.problems.length === 0).map((r) => r.c);
    if (live.length) {
      // The pages are drawn a minute apart and agents start and stop meanwhile, so a container
      // whose numbers differ is drawn again, up to three times, before it fails.
      const added = new Map<Container, string[]>();
      let todo = live;
      for (let attempt = 1; attempt <= 3 && todo.length; attempt++) {
        const s = fleetctl(d, screenCheckArgs(o.pc, todo));
        let check: ScreenCheck | null = null;
        try {
          check = JSON.parse(s.stdout) as ScreenCheck;
        } catch {}
        const again: Container[] = [];
        for (const row of rows) {
          if (!todo.includes(row.c)) continue;
          const earlier = added.get(row.c) ?? [];
          row.problems = row.problems.filter((p) => !earlier.includes(p));
          const found: string[] = [];
          if (!check)
            found.push(
              `fleetctl screen check gave no answer: ${(s.stderr || s.stdout).trim().split(/\r?\n/).pop() ?? `exit ${s.code}`}`,
            );
          else {
            const pcRow = check.machines.find((m) => m.fleet === o.pc);
            if (!pcRow || !pcRow.ok)
              found.push(
                `the PC (${o.pc}) could not be drawn to compare with: ${pcRow?.reason ?? "not in the screen check"}`,
              );
            found.push(...numbersProblems(row.c, check, o.pc));
          }
          if (found.length === 0) {
            row.notes.push(
              "Decisions and Dashboard (all fleets) numbers the same as the PC",
            );
          } else {
            added.set(row.c, found);
            row.problems.push(...found);
            again.push(row.c);
          }
        }
        todo = again;
      }
    }
  }
  return rows;
}

/** The desktop table lines: one per container, then its problems. */
export function desktopLines(rows: DesktopRow[]): string[] {
  const lines: string[] = [];
  for (const r of rows) {
    const name = sectorName(r.c).padEnd(15);
    if (r.problems.length === 0)
      lines.push(
        `${name} pass  desktop up, FleetCommand window open in FleetView, in Guacamole${r.notes.length ? `; ${r.notes.join("; ")}` : ""}`,
      );
    else {
      lines.push(`${name} FAIL  ${r.problems[0]}`);
      for (const p of r.problems.slice(1))
        lines.push(`${"".padEnd(15)}       ${p}`);
    }
  }
  return lines;
}

/** Run it all; returns the exit code. */
export async function runLinuxDesktops(
  o: DesktopOptions,
  d: DesktopDeps,
): Promise<number> {
  if (d.platform !== "darwin") {
    d.out(
      "linux:desktops: REFUSED. The Linux containers and Guacamole run on the Mac only, never on the PC (or anywhere else).",
    );
    return 1;
  }
  const chosen = o.only.length
    ? CONTAINERS.filter((c) => o.only.includes(c.name))
    : CONTAINERS;
  if (!o.checkOnly) {
    const problem = await startGuacamole(o, d);
    if (problem) {
      d.out(`linux:desktops: PROBLEM: ${problem}`);
      return 1;
    }
  }
  const rows = await checkDesktops(chosen, o, d);
  for (const l of desktopLines(rows)) d.out(l);
  if (o.dryRun) {
    d.out("dry run: nothing was changed");
    return 0;
  }
  const failed = rows.filter((r) => r.problems.length).length;
  d.out(
    failed
      ? `linux:desktops: ${failed} of ${rows.length} desktops failed`
      : `linux:desktops: all ${rows.length} desktops pass; open http://<the Mac>:${GUAC_PORT}/guacamole/`,
  );
  return failed ? 1 : 0;
}

/** The real dependencies, for `bun run linux:desktops` on the Mac. */
export function realDesktopDeps(repo: string): DesktopDeps {
  return {
    platform: process.platform,
    repo,
    out: (l) => console.log(l),
    run: (cmd, args, opts) => {
      const r = spawnSync(cmd, args, {
        env: { ...process.env, ...(opts?.env ?? {}) },
        input: opts?.input,
        stdio: [opts?.input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
        encoding: "utf8",
        timeout: 20 * 60_000,
      });
      return {
        code: r.status ?? 1,
        stdout: r.stdout ?? "",
        stderr: r.stderr ?? "",
      };
    },
    ssh: (c, command, timeoutMs) =>
      sshLongRun(c, command, timeoutMs, "linux:desktops"),
    http: async (method, url, opts) => {
      const headers: Record<string, string> = {};
      if (opts?.token) headers["Guacamole-Token"] = opts.token;
      let body: string | undefined;
      if (opts?.form) {
        headers["Content-Type"] = "application/x-www-form-urlencoded";
        body = new URLSearchParams(opts.form).toString();
      }
      const r = await fetch(url, {
        method,
        headers,
        body,
        signal: AbortSignal.timeout(15_000),
      });
      return { status: r.status, body: await r.text() };
    },
    writeFile: (path, text) => {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      writeFileSync(path, text, { mode: 0o600 });
    },
    sleep: (ms) => Bun.sleep(ms),
    state: linuxStateDir(getFleetHome()),
    newPassword,
  };
}

if (import.meta.main) {
  let o: DesktopOptions;
  try {
    o = parseDesktopArgs(process.argv.slice(2));
  } catch (e) {
    console.error((e as Error).message);
    process.exit(2);
  }
  process.exit(
    await runLinuxDesktops(
      o,
      realDesktopDeps(resolve(dirname(import.meta.dir))),
    ),
  );
}
