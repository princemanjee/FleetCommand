// Every Linux desktop container shows FleetCommand, with no UI package beside fleetctl and no
// pictures recorded (task P4.SS1.SH1.T3): fc-ubuntu, fc-ubuntu-x64, fc-debian, fc-fedora, fc-rocky,
// fc-arch, fc-kali. Stand-in homes and launchers in temporary folders only.
import { afterAll, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readInsigniaPngs } from "../src/insignia.ts";
import {
  herdrIconLine,
  keepBrand,
  runIconCommand,
} from "../src/insignia-cli.ts";
import { EMBEDDED_INSIGNIA } from "../src/insignia-embedded.ts";

const base = mkdtempSync(join(tmpdir(), "fc-linux-brand-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const REPO_ASSETS = join(import.meta.dir, "..", "assets", "insignia");

// What the fedora container holds (read over ssh on 9 Dec).
const LAUNCHER = (home: string) => `[Desktop Entry]
Type=Application
Name=Herdr
Comment=Terminals and coding agents that keep running
Exec=${home}/.local/bin/herdr-app
Icon=herdr-app
Terminal=false
Categories=Development;
StartupWMClass=herdr-app
`;

const DISTROS = [
  "fc-ubuntu",
  "fc-ubuntu-x64",
  "fc-debian",
  "fc-fedora",
  "fc-rocky",
  "fc-arch",
  "fc-kali",
];

function container(name: string) {
  const home = join(base, name, "home", "fleet");
  mkdirSync(join(home, ".local", "bin"), { recursive: true });
  const app = join(home, ".local", "bin", "herdr-app");
  writeFileSync(app, "#!/bin/sh\n", { mode: 0o755 });
  const apps = join(home, ".local", "share", "applications");
  mkdirSync(apps, { recursive: true });
  writeFileSync(join(apps, "herdr-app.desktop"), LAUNCHER(home));
  const svgDir = join(
    home,
    ".local",
    "share",
    "icons",
    "hicolor",
    "scalable",
    "apps",
  );
  mkdirSync(svgDir, { recursive: true });
  writeFileSync(join(svgDir, "herdr-app.svg"), "<svg>Herdr's own</svg>");
  const fleetHome = join(home, ".fleet-home");
  const out: string[] = [];
  const err: string[] = [];
  const opts = {
    out: (l: string) => out.push(l),
    err: (l: string) => err.push(l),
    platform: "linux" as const,
    home,
    env: { FLEET_HOME: fleetHome, PATH: join(home, ".local", "bin") },
    // A compiled fleetctl: no UI package beside it.
    srcDir: join(base, name, "nowhere"),
    execPath: join(base, name, "bin", "fleetctl"),
    herdrApp: app,
  };
  return { home, apps, fleetHome, out, err, opts };
}

describe("the insignia is inside the program", () => {
  test("the embedded pictures are the assets' pictures", () => {
    const assets = readInsigniaPngs(REPO_ASSETS);
    expect(EMBEDDED_INSIGNIA.map(([s]) => s)).toEqual(
      assets.map((a) => a.size),
    );
    for (const [size, b64] of EMBEDDED_INSIGNIA)
      expect(
        Buffer.from(b64, "base64").equals(
          assets.find((a) => a.size === size)?.bytes as Buffer,
        ),
      ).toBe(true);
  });
});

describe.each(DISTROS)("%s", (name) => {
  test("icon apply with nothing recorded names the launcher FleetCommand with the insignia", () => {
    const c = container(name);
    expect(runIconCommand(["apply", "--if-changed"], c.opts)).toBe(0);
    expect(c.err).toEqual([]);
    const text = readFileSync(join(c.apps, "herdr-app.desktop"), "utf8");
    expect(text).toContain("Name=FleetCommand");
    expect(text).toContain("Icon=fleetcommand");
    expect(text).toContain("StartupWMClass=herdr-app");
    expect(text).toContain(`Exec=${c.home}/.local/bin/herdr-app`);
    const icon = join(
      c.home,
      ".local/share/icons/hicolor/256x256/apps/fleetcommand.png",
    );
    expect(existsSync(icon)).toBe(true);
    expect(
      readFileSync(
        join(c.home, ".local/share/icons/hicolor/scalable/apps/herdr-app.svg"),
        "utf8",
      ),
    ).not.toContain("Herdr's own");
    expect(herdrIconLine(c.opts)?.line).toContain(
      "ok, FleetCommand name and insignia",
    );
  });

  test("the watcher puts it back after a Herdr update, and a second pass changes nothing", () => {
    const c = container(`${name}-w`);
    expect(keepBrand(c.opts)).toBeDefined();
    expect(keepBrand(c.opts)).toBeUndefined();
    // A Herdr update writes its own launcher back.
    writeFileSync(join(c.apps, "herdr-app.desktop"), LAUNCHER(c.home));
    expect(herdrIconLine(c.opts)?.ok).toBe(false);
    expect(keepBrand(c.opts)).toBeDefined();
    expect(readFileSync(join(c.apps, "herdr-app.desktop"), "utf8")).toContain(
      "Name=FleetCommand",
    );
  });
});
