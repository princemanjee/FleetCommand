// scripts/linux-desktops.ts (`bun run linux:desktops`): stand-in SSH, programs and HTTP, so no Docker,
// container, Guacamole or secret store is needed.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { CONTAINERS, type Container } from "../scripts/linux-containers.ts";
import {
  modeOf,
  overrideYaml,
  parseDesktopFlag,
} from "../scripts/linux-desktop-mode.ts";
import {
  connectionName,
  DESKTOP_PROBE,
  type DesktopDeps,
  desktopOf,
  desktopProbeAttempts,
  GUAC_SECRET,
  isOfflineMachineError,
  numbersProblems,
  parseDesktopArgs,
  parseWindow,
  passwordHash,
  probeTimedOut,
  probeTimeoutMs,
  runLinuxDesktops,
  type ScreenCheck,
  screenCheckArgs,
  userMapping,
  windowProblems,
} from "../scripts/linux-desktops.ts";
import type { LinuxResult } from "../scripts/linux-smoke.ts";

const repo = resolve(import.meta.dir, "..");
const defs = join(repo, "containers", "linux");
const GOOD_WINDOW =
  'desktop=up\n{\n  "layout": "fleet-view",\n  "overlays": [],\n  "errors": []\n}\n';

const byName = (n: string) => CONTAINERS.find((c) => c.name === n) as Container;

type Opts = {
  secret?: string;
  window?: Record<string, LinuxResult>;
  screen?: ScreenCheck | null;
  composeCode?: number;
  connections?: string[];
  unreachable?: string[];
};

function fake(opts: Opts = {}, platform = "darwin") {
  const lines: string[] = [];
  const runs: {
    cmd: string;
    args: string[];
    input?: string;
    env?: Record<string, string>;
  }[] = [];
  const files: Record<string, string> = {};
  const http: {
    method: string;
    url: string;
    form?: Record<string, string>;
    token?: string;
  }[] = [];
  let secret = opts.secret;
  const allOk: ScreenCheck = {
    ok: true,
    differences: [],
    machines: [
      {
        machine: "prince-desktop",
        fleet: "prince-desktop",
        ok: true,
        reason: "",
      },
      ...CONTAINERS.map((c) => ({
        machine: `fc-${c.name}`,
        fleet: `fc-${c.name}`,
        ok: true,
        reason: "",
      })),
    ],
  };
  const deps: DesktopDeps = {
    platform,
    repo: "/repo",
    out: (l) => lines.push(l),
    run: (cmd, args, o) => {
      runs.push({ cmd, args, input: o?.input, env: o?.env });
      if (cmd === "bun" && args[1] === "secret" && args[2] === "get")
        return secret === undefined
          ? { code: 1, stdout: "", stderr: "no such secret" }
          : { code: 0, stdout: `${secret}\n`, stderr: "" };
      if (cmd === "bun" && args[1] === "secret" && args[2] === "set") {
        secret = o?.input;
        return { code: 0, stdout: "", stderr: "" };
      }
      if (cmd === "bun" && args[1] === "screen") {
        const s = opts.screen === undefined ? allOk : opts.screen;
        return s === null
          ? { code: 1, stdout: "", stderr: "screen check: boom" }
          : { code: s.ok ? 0 : 1, stdout: JSON.stringify(s), stderr: "" };
      }
      if (cmd === "docker" && args[0] === "compose")
        return {
          code: opts.composeCode ?? 0,
          stdout: "",
          stderr: "compose: boom",
        };
      if (cmd === "docker" && args[0] === "exec") {
        const target = String(args[4]);
        return {
          code: (opts.unreachable ?? []).some((n) =>
            target.includes(`/fc-${n}/`),
          )
            ? 1
            : 0,
          stdout: "",
          stderr: "",
        };
      }
      return { code: 0, stdout: "", stderr: "" };
    },
    ssh: async (c, command) => {
      expect(command).toBe(DESKTOP_PROBE);
      return opts.window?.[c.name] ?? { code: 0, out: GOOD_WINDOW, err: "" };
    },
    http: async (method, url, o) => {
      http.push({ method, url, form: o?.form, token: o?.token });
      if (url.endsWith("/api/tokens") && method === "POST")
        return o?.form?.password === secret
          ? {
              status: 200,
              body: JSON.stringify({ authToken: "T0K", dataSource: "default" }),
            }
          : { status: 403, body: "" };
      if (url.includes("/connections"))
        return {
          status: 200,
          body: JSON.stringify(
            Object.fromEntries(
              (
                opts.connections ??
                CONTAINERS.map((c) => connectionName(c, modeOf({}, c)))
              ).map((n, i) => [
                String(i + 1),
                { name: n, identifier: String(i + 1) },
              ]),
            ),
          ),
        };
      return { status: 200, body: "<html>Guacamole</html>" };
    },
    writeFile: (path, text) => {
      files[path] = text;
    },
    sleep: async () => {},
    state: "/fleet-home/linux",
    newPassword: () => "n3w-Random-Passw0rd_abcd",
  };
  return { deps, lines, runs, files, http, secret: () => secret };
}

const base = {
  checkOnly: false,
  dryRun: false,
  only: [] as string[],
  pc: "prince-desktop",
  numbers: true,
};

describe("the desktops in the container definitions", () => {
  test("each image installs its desktop and fleet-desktop, and the entrypoint starts it", () => {
    const entry = readFileSync(join(defs, "entrypoint.sh"), "utf8");
    expect(entry).toContain("/usr/local/bin/fleet-desktop");
    for (const f of ["ubuntu", "debian", "fedora", "arch"]) {
      const s = readFileSync(join(defs, `${f}.Dockerfile`), "utf8");
      expect(s).toMatch(/tigervnc/);
      expect(s).toMatch(/xfce4/);
      expect(s).toContain("COPY fleet-desktop.sh /usr/local/bin/fleet-desktop");
    }
    const rocky = readFileSync(join(defs, "rocky.Dockerfile"), "utf8");
    expect(rocky).toContain("weston");
    expect(rocky).toContain("ENV FLEET_DESKTOP_KIND=weston");
    expect(rocky).toContain(
      "COPY fleet-desktop.sh /usr/local/bin/fleet-desktop",
    );
    expect(desktopOf(byName("rocky"))).toEqual({
      protocol: "rdp",
      port: 3389,
      xrdp: false,
      mode: "window",
    });
    expect(desktopOf(byName("arch"))).toEqual({
      protocol: "vnc",
      port: 5900,
      xrdp: false,
      mode: "window",
    });
    // The full desktop: xrdp (RDP) where the distribution has it, Rocky's Weston, Arch's VNC.
    expect(desktopOf(byName("ubuntu"), "full")).toEqual({
      protocol: "rdp",
      port: 3389,
      xrdp: true,
      mode: "full",
    });
    expect(desktopOf(byName("arch"), "full").protocol).toBe("vnc");
    expect(desktopOf(byName("rocky"), "full").xrdp).toBe(false);
  });

  test("Kali is always the full desktop over xrdp, and xrdp can read its TLS key", () => {
    const kali = byName("kali");
    expect(modeOf({}, kali)).toBe("full");
    expect(desktopOf(kali, modeOf({}, kali))).toEqual({
      protocol: "rdp",
      port: 3389,
      xrdp: true,
      mode: "full",
    });
    expect(parseDesktopFlag("kali=full")).toEqual(["kali", "full"]);
    expect(() => parseDesktopFlag("kali=window")).toThrow(
      "kali is always the full desktop",
    );
    expect(overrideYaml({})).toContain("fc-kali-home:/home/fleet");
    const s = readFileSync(join(defs, "kali.Dockerfile"), "utf8");
    expect(s).toContain("FROM kalilinux/kali-rolling");
    expect(s).toContain("kali-desktop-xfce xrdp xorgxrdp");
    expect(s).toContain("ENV FLEET_DESKTOP_MODE=full");
    expect(s).toContain("COPY fleet-desktop.sh /usr/local/bin/fleet-desktop");
    expect(s).toContain("COPY kali-start.sh /usr/local/bin/fleet-start-extra");
    // Kali's screensaver blanked the screen after five minutes: Guacamole showed black.
    expect(s).toContain("rm -f /etc/xdg/autostart/xfce4-screensaver.desktop");
    expect(s).toContain("xset s off -dpms");
    // Kali's xrdp is not in ssl-cert as Debian's is, so it could not read key.pem: "Log in failed".
    const setup = readFileSync(join(defs, "xrdp-setup.sh"), "utf8");
    expect(setup).toContain("usermod -a -G ssl-cert xrdp");
    // Metasploit's database starts with the container, through the entrypoint's hook.
    const entry = readFileSync(join(defs, "entrypoint.sh"), "utf8");
    expect(entry).toContain("/usr/local/bin/fleet-start-extra ||");
    const start = readFileSync(join(defs, "kali-start.sh"), "utf8");
    expect(start).toContain("service postgresql start");
    expect(start).toContain("msfdb init");
    // The kept database volume may carry another build's postgres uid.
    expect(start).toContain("chown -R postgres:postgres /var/lib/postgresql");
  });

  test("no desktop port is published on the Mac; Guacamole joins the containers' network", () => {
    const compose = readFileSync(join(defs, "compose.yaml"), "utf8");
    expect(compose).not.toMatch(/5900|3389/);
    const guac = readFileSync(
      join(repo, "containers", "guacamole", "compose.yaml"),
      "utf8",
    );
    expect(guac).toContain("name: fc-linux_default");
    expect(guac).toContain("external: true");
    expect(guac).toMatch(/"\$\{FC_GUACAMOLE_PORT:-8095\}:8080"/);
    expect(guac).not.toMatch(/password\s*[:=]/i);
  });
});

describe("bun run linux:desktops", () => {
  test("reads its options and refuses anything else", () => {
    expect(parseDesktopArgs([])).toEqual(base);
    expect(
      parseDesktopArgs([
        "--check",
        "--only",
        "arch",
        "--pc",
        "windows",
        "--no-numbers",
        "--dry-run",
      ]),
    ).toEqual({
      checkOnly: true,
      dryRun: true,
      only: ["arch"],
      pc: "windows",
      numbers: false,
    });
    expect(() => parseDesktopArgs(["--only", "alpine"])).toThrow(
      "--only takes one of",
    );
    expect(() => parseDesktopArgs(["--pc"])).toThrow(
      "--pc takes a Sector name",
    );
    expect(() => parseDesktopArgs(["--all"])).toThrow("unknown option --all");
  });

  test("refuses anywhere but the Mac", async () => {
    const f = fake({}, "win32");
    expect(await runLinuxDesktops(base, f.deps)).toBe(1);
    expect(f.lines.join("\n")).toContain("REFUSED");
    expect(f.runs).toEqual([]);
  });

  test("user-mapping.xml holds the password's hash only, and one connection per container", () => {
    const x = userMapping("fleet", passwordHash("s3cret"));
    expect(x).not.toContain("s3cret");
    expect(x).toContain(
      `password="${passwordHash("s3cret")}" encoding="sha256"`,
    );
    for (const c of CONTAINERS) {
      const mode = modeOf({}, c);
      const k = desktopOf(c, mode);
      expect(x).toContain(`<connection name="${connectionName(c, mode)}">`);
      expect(x).toContain(`<param name="hostname">fc-${c.name}</param>`);
      expect(x).toContain(`<param name="port">${k.port}</param>`);
    }
    // Rocky's Weston, and Kali, always the full desktop over xrdp
    expect(x.match(/<protocol>rdp<\/protocol>/g)?.length).toBe(2);
    expect(x.match(/<protocol>vnc<\/protocol>/g)?.length).toBe(5);
    expect(x).toContain(
      '<connection name="fc-kali (Kali Linux, full desktop)">',
    );
    const kali = x.slice(x.indexOf("fc-kali (Kali"));
    expect(kali).toContain('<param name="port">3389</param>');
    expect(kali).toContain('<param name="username">fleet</param>');
    expect(kali).toContain(
      '<param name="drive-path">/var/lib/guacd/drive/fc-kali</param>',
    );
    expect(() => userMapping("fleet", "plain")).toThrow("not a SHA-256 hash");
  });

  test("a full desktop is an xrdp connection with sound, resizing and a file folder; no secret in it", () => {
    const x = userMapping("fleet", passwordHash("s3cret"), {
      ubuntu: "full",
      arch: "full",
    });
    expect(x).toContain(
      '<connection name="fc-ubuntu (Ubuntu LTS, full desktop)">',
    );
    const ubuntu = x.slice(
      x.indexOf("fc-ubuntu (Ubuntu LTS, full"),
      x.indexOf("</connection>"),
    );
    for (const p of [
      "<protocol>rdp</protocol>",
      '<param name="resize-method">display-update</param>',
      '<param name="enable-audio">true</param>',
      '<param name="enable-drive">true</param>',
      '<param name="drive-path">/var/lib/guacd/drive/fc-ubuntu</param>',
    ])
      expect(ubuntu).toContain(p);
    // Arch has no xrdp: still VNC, named as full
    expect(x).toContain(
      '<connection name="fc-arch (Arch Linux, full desktop)">',
    );
    expect(x.match(/<protocol>rdp<\/protocol>/g)?.length).toBe(3);
    expect(x).not.toContain("s3cret");
  });

  test("makes the password once, keeps it in the secret store, never prints it, starts Guacamole and passes", async () => {
    const f = fake();
    expect(await runLinuxDesktops(base, f.deps)).toBe(0);
    expect(f.secret()).toBe("n3w-Random-Passw0rd_abcd");
    const set = f.runs.find(
      (r) => r.args[1] === "secret" && r.args[2] === "set",
    );
    expect(set?.args).toEqual([
      join("/repo", "src", "cli.ts"),
      "secret",
      "set",
      GUAC_SECRET,
      "-",
    ]);
    expect(set?.input).toBe("n3w-Random-Passw0rd_abcd");
    const out = f.lines.join("\n");
    expect(out).not.toContain("n3w-Random-Passw0rd_abcd");
    const mapping =
      f.files[join("/fleet-home/linux", "guacamole", "user-mapping.xml")];
    expect(mapping).toContain(passwordHash("n3w-Random-Passw0rd_abcd"));
    expect(mapping).not.toContain("n3w-Random-Passw0rd_abcd");
    const compose = f.runs.find(
      (r) => r.cmd === "docker" && r.args[0] === "compose",
    );
    expect(compose?.args).toEqual([
      "compose",
      "-f",
      join("/repo", "containers", "guacamole", "compose.yaml"),
      "-p",
      "fc-guacamole",
      "up",
      "-d",
    ]);
    expect(compose?.env).toEqual({
      FC_GUACAMOLE_HOME: join("/fleet-home/linux", "guacamole"),
      FC_GUACAMOLE_PORT: "8095",
    });
    // Signed in with the kept password, listed the connections, signed out.
    expect(f.http.find((h) => h.method === "POST")?.form).toEqual({
      username: "fleet",
      password: "n3w-Random-Passw0rd_abcd",
    });
    expect(
      f.http.some(
        (h) => h.method === "DELETE" && h.url.endsWith("/api/tokens/T0K"),
      ),
    ).toBe(true);
    // The screen check: the PC and every container, Decisions and Dashboard, all fleets.
    const screen = f.runs.find((r) => r.args[1] === "screen");
    expect(screen?.args.slice(1)).toEqual(
      screenCheckArgs("prince-desktop", CONTAINERS),
    );
    expect(screen?.args).toContain("decisions,dashboard");
    for (const c of CONTAINERS)
      expect(out).toMatch(
        new RegExp(
          `fc-${c.name}\\s+pass\\s+desktop up, FleetCommand window open in FleetView`,
        ),
      );
    expect(out).toContain("the same as the PC");
    expect(out).toContain("linux:desktops: all 7 desktops pass");
  });

  test("an existing password is used, not made again", async () => {
    const f = fake({ secret: "kept-one" });
    expect(await runLinuxDesktops(base, f.deps)).toBe(0);
    expect(f.runs.some((r) => r.args[2] === "set")).toBe(false);
    expect(
      f.files[join("/fleet-home/linux", "guacamole", "user-mapping.xml")],
    ).toContain(passwordHash("kept-one"));
  });

  test("names each problem: window, layout, Guacamole connection, reach and the PC's numbers", async () => {
    const f = fake({
      secret: "kept-one",
      window: {
        debian: {
          code: 0,
          out: "desktop=down\nherdr-app: no Herdr window at /x.sock",
          err: "",
        },
        fedora: {
          code: 0,
          out: 'desktop=up\n{"layout":"main","errors":["mod fleet-view failed"]}',
          err: "",
        },
        arch: { code: 255, out: "", err: "Connection refused" },
      },
      connections: CONTAINERS.filter((c) => c.name !== "ubuntu").map((c) =>
        connectionName(c, modeOf({}, c)),
      ),
      unreachable: ["rocky"],
      screen: {
        ok: false,
        differences: [
          {
            machine: "prince-desktop/fc-ubuntu-x64",
            text: "Decisions (all fleets): the numbers differ: pageRows prince-desktop 4, fc-ubuntu-x64 1",
          },
        ],
        machines: [
          {
            machine: "prince-desktop",
            fleet: "prince-desktop",
            ok: true,
            reason: "",
          },
          {
            machine: "fc-ubuntu-x64",
            fleet: "fc-ubuntu-x64",
            ok: true,
            reason: "",
          },
        ],
      },
    });
    expect(await runLinuxDesktops({ ...base, checkOnly: true }, f.deps)).toBe(
      1,
    );
    const out = f.lines.join("\n");
    expect(
      f.runs.some((r) => r.cmd === "docker" && r.args[0] === "compose"),
    ).toBe(false);
    expect(out).toMatch(
      /fc-debian\s+FAIL\s+the desktop's display server \(Xvnc or Weston\) is not running/,
    );
    expect(out).toContain(
      "the FleetCommand window is not open (herdr-app: no Herdr window at /x.sock)",
    );
    expect(out).toMatch(
      /fc-fedora\s+FAIL\s+the window shows layout main, not FleetView/,
    );
    expect(out).toContain("the window reports: mod fleet-view failed");
    expect(out).toMatch(/fc-arch\s+FAIL\s+not reached over SSH/);
    expect(out).toMatch(
      /fc-ubuntu\s+FAIL\s+Guacamole has no connection "fc-ubuntu \(Ubuntu LTS\)"/,
    );
    expect(out).toMatch(
      /fc-rocky\s+FAIL\s+Guacamole cannot reach its desktop at fc-rocky:3389 \(RDP\)/,
    );
    expect(out).toMatch(
      /fc-ubuntu-x64\s+FAIL\s+Decisions \(all fleets\): the numbers differ/,
    );
    expect(out).toContain("linux:desktops: 7 of 7 desktops failed");
    // Only the desktops that passed everything else are compared with the PC.
    const screen = f.runs.find((r) => r.args[1] === "screen");
    expect(screen?.args).toContain("prince-desktop,fc-ubuntu-x64,fc-kali");
  });

  test("a PC that cannot be drawn fails the comparison; a wrong password fails the sign-in", async () => {
    const f = fake({
      secret: "kept-one",
      screen: {
        ok: false,
        differences: [],
        machines: [
          {
            machine: "prince-desktop",
            fleet: "prince-desktop",
            ok: false,
            reason: "ssh timed out",
          },
          ...CONTAINERS.map((c) => ({
            machine: `fc-${c.name}`,
            fleet: `fc-${c.name}`,
            ok: true,
            reason: "",
          })),
        ],
      },
    });
    expect(
      await runLinuxDesktops(
        { ...base, checkOnly: true, only: ["debian"] },
        f.deps,
      ),
    ).toBe(1);
    expect(f.lines.join("\n")).toContain(
      "the PC (prince-desktop) could not be drawn to compare with: ssh timed out",
    );

    const g = fake({ secret: "kept-one" });
    g.deps.http = async () => ({ status: 403, body: "" });
    expect(
      await runLinuxDesktops(
        { ...base, checkOnly: true, only: ["debian"] },
        g.deps,
      ),
    ).toBe(1);
    expect(g.lines.join("\n")).toContain(
      "Guacamole did not sign in user fleet (HTTP 403)",
    );
  });

  test("--dry-run changes nothing and --no-numbers skips the comparison", async () => {
    const f = fake({ secret: "kept-one" });
    expect(await runLinuxDesktops({ ...base, dryRun: true }, f.deps)).toBe(0);
    expect(Object.keys(f.files)).toEqual([]);
    expect(f.runs.some((r) => r.cmd === "docker")).toBe(false);
    expect(f.lines.join("\n")).toContain("dry run: nothing was changed");

    const g = fake({ secret: "kept-one" });
    expect(await runLinuxDesktops({ ...base, numbers: false }, g.deps)).toBe(0);
    expect(g.runs.some((r) => r.args[1] === "screen")).toBe(false);
  });

  test("reads the window's state and the screen check's lines about one container", () => {
    expect(windowProblems(parseWindow(GOOD_WINDOW))).toEqual([]);
    expect(
      windowProblems(
        parseWindow(
          'desktop=up\n{"layout":"fleet-view","overlays":["frame-welcome"],"errors":[]}',
        ),
      ),
    ).toEqual(["the Herdr app's first-run welcome covers the window"]);
    expect(parseWindow("desktop=up\nnot json {").unread).toBe(
      "the window's status is not JSON",
    );
    const s: ScreenCheck = {
      ok: false,
      differences: [
        {
          machine: "prince-desktop/fc-arch",
          text: "Dashboard: the numbers differ: a",
        },
        {
          machine: "fc-ubuntu/fc-arch",
          text: "Dashboard: the numbers differ: container-pair",
        },
        {
          kind: "unreachable",
          machine: "fc-arch",
          text: "fc-arch could not be checked: b",
        },
        {
          machine: "prince-desktop/fc-arch",
          text: "Dashboard: 2 row(s) on prince-desktop missing on fc-arch: x",
        },
        {
          machine: "prince-desktop/fc-debian",
          text: "Dashboard: the numbers differ: c",
        },
      ],
      machines: [
        { machine: "fc-ubuntu", fleet: "fc-ubuntu", ok: true, reason: "" },
        { machine: "fc-arch", fleet: "fc-arch", ok: true, reason: "" },
      ],
    };
    expect(numbersProblems(byName("ubuntu"), s)).toEqual([]);
    expect(numbersProblems(byName("arch"), s)).toEqual([
      "Dashboard: the numbers differ: a",
      "fc-arch could not be checked: b",
    ]);
    expect(numbersProblems(byName("debian"), s)).toEqual([
      "the screen check did not draw its pages",
      "Dashboard: the numbers differ: c",
    ]);
  });

  test("ignores unreachable offline peer errors in herdr-app status while keeping real errors fatal", async () => {
    const rogErr =
      "layout rog: cannot reach sh ~/.ssh/mac/via.sh rog: ssh: connect to host 100.106.214.69 port 22: Operation timed out";
    expect(isOfflineMachineError(rogErr)).toBe(true);
    expect(isOfflineMachineError("mod fleet-view failed")).toBe(false);
    expect(
      windowProblems(
        parseWindow(
          `desktop=up\n{"layout":"fleet-view","overlays":[],"errors":[${JSON.stringify(rogErr)}]}`,
        ),
      ),
    ).toEqual([]);
    expect(
      windowProblems(
        parseWindow(
          `desktop=up\n{"layout":"fleet-view","overlays":[],"errors":[${JSON.stringify(rogErr)},"mod fleet-view failed"]}`,
        ),
      ),
    ).toEqual(["the window reports: mod fleet-view failed"]);

    const f = fake({
      secret: "kept-one",
      window: {
        ubuntu: {
          code: 0,
          out: `desktop=up\n{"layout":"fleet-view","overlays":[],"errors":[${JSON.stringify(rogErr)}]}`,
          err: "",
        },
      },
    });
    expect(
      await runLinuxDesktops(
        { ...base, checkOnly: true, only: ["ubuntu"] },
        f.deps,
      ),
    ).toBe(0);
    expect(f.lines.join("\n")).toMatch(/fc-ubuntu\s+pass/);
    expect(f.runs.some((r) => r.args[1] === "screen")).toBe(true);
  });

  test("gives emulated amd64 containers a longer probe timeout, retries a timed-out probe, and distinguishes timeout from SSH unreachable", async () => {
    expect(probeTimeoutMs(byName("ubuntu"))).toBe(4 * 60_000);
    expect(probeTimeoutMs(byName("ubuntu-x64"))).toBe(8 * 60_000);
    expect(desktopProbeAttempts(byName("ubuntu"))).toBe(1);
    expect(desktopProbeAttempts(byName("ubuntu-x64"))).toBe(2);
    expect(
      probeTimedOut({
        code: 255,
        out: "",
        err: "\nlinux:desktops: stopped after 8 minutes",
      }),
    ).toBe(true);
    expect(
      probeTimedOut({ code: 255, out: "", err: "Connection refused" }),
    ).toBe(false);

    // First attempt times out under Rosetta, second succeeds: passes.
    const f = fake({ secret: "kept-one" });
    let calls = 0;
    const seenTimeouts: number[] = [];
    f.deps.ssh = async (c, command, timeoutMs) => {
      expect(c.name).toBe("ubuntu-x64");
      expect(command).toBe(DESKTOP_PROBE);
      seenTimeouts.push(timeoutMs);
      calls++;
      return calls === 1
        ? {
            code: 255,
            out: "",
            err: "\nlinux:desktops: stopped after 8 minutes",
          }
        : { code: 0, out: GOOD_WINDOW, err: "" };
    };
    expect(
      await runLinuxDesktops(
        { ...base, checkOnly: true, only: ["ubuntu-x64"] },
        f.deps,
      ),
    ).toBe(0);
    expect(calls).toBe(2);
    expect(seenTimeouts).toEqual([8 * 60_000, 8 * 60_000]);
    expect(f.lines.join("\n")).toMatch(/fc-ubuntu-x64\s+pass/);

    // Both attempts time out: reports probe timeout, not SSH unreachable.
    const g = fake({ secret: "kept-one" });
    let gCalls = 0;
    g.deps.ssh = async () => {
      gCalls++;
      return {
        code: 255,
        out: "",
        err: "\nlinux:desktops: stopped after 8 minutes",
      };
    };
    expect(
      await runLinuxDesktops(
        { ...base, checkOnly: true, only: ["ubuntu-x64"] },
        g.deps,
      ),
    ).toBe(1);
    expect(gCalls).toBe(2);
    const gOut = g.lines.join("\n");
    expect(gOut).toContain("desktop probe timed out after 8 minutes");
    expect(gOut).not.toContain("not reached over SSH");
  });

  test("is a package.json script", async () => {
    const pkg = (await Bun.file(join(repo, "package.json")).json()) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts["linux:desktops"]).toBe("bun scripts/linux-desktops.ts");
  });
});
