// Task P32.SS1.SH2.T17: how much of a processor core a Herdr window uses while nobody touches it, and how often it
// draws. A Linux window as the fleet's desktops have it (software rendering), in a container of this proof's own that is
// removed at the end: no window, desktop, store or fleet home of the owner's is used. Its live store is a stand-in in the
// container (dev/p32-t17-idle-store.ts).
//   bun dev/p32-t17-idle-window.ts [--mod <another copy's mods/fleet-view>] [--off] [--minimized] [--seconds 60] [--settle 200]
//       [--machines 10] [--image fleetcommand/linux-ubuntu] [--app <Linux herdr-app> | --from <container with one>]
//       [--shot <file.png>]
//   --mod        measures another build
//   --ref        measures FleetView as it is at a git ref (main, for the number before)
//   --off        FleetView is not installed: the window program's own screens
//   --minimized  the window is minimized before it is measured
// The Linux herdr-app is copied (read only) out of --from, fc-ubuntu when not given.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { loadavg, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runInstallCommand } from "../src/install.ts";

const flag = (n: string, d = "") => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? String(process.argv[i + 1]) : d;
};
const has = (n: string) => process.argv.includes(`--${n}`);
const root = resolve(import.meta.dir, "..");
const seconds = Number(flag("seconds", "60"));
const machines = Number(flag("machines", "10"));
// Past the first 3 minutes of a link (livestart.js CATCH_UP_FOR_MS), in which it is read every 2 s.
const settle = Number(flag("settle", "200"));
const image = flag("image", "fleetcommand/linux-ubuntu");
const box = `p32-t17-${process.pid}`;
const FLEET = "/tmp/work/fleet";

const run = (cmd: string, args: string[], timeout = 300_000) => {
  const r = spawnSync(cmd, args, { encoding: "utf8", timeout });
  if (r.status !== 0)
    throw new Error(
      `${cmd} ${args.join(" ")}: ${r.stderr || r.stdout || r.error?.message}`,
    );
  return r.stdout;
};

const work = mkdtempSync(join(tmpdir(), "t17-"));
const appHome = join(work, "home");
mkdirSync(join(work, "fleet", "live-store"), { recursive: true });
mkdirSync(appHome);
process.env.FLEETCTL_NO_ICON = "1";
process.env.FLEETCTL_NO_ROSTER_SYNC = "1";

try {
  const shared: Record<string, unknown> = { "frame.welcomed": "finished" };
  if (!has("off")) {
    const said: string[] = [];
    const say = (l: string) => said.push(l);
    const code = runInstallCommand(["ui"], {
      out: say,
      err: say,
      herdrHome: appHome,
      env: {
        ...process.env,
        HERDR_APP_HOME: appHome,
        FLEET_HOME: join(work, "fleet"),
      },
      srcDir: join(root, "src"),
      execPath: process.execPath,
      ask: () => false,
    });
    if (code !== 0) throw new Error(`install ui: ${said.join("\n")}`);
    const mod = join(appHome, "mods", "fleet-view");
    if (flag("ref")) {
      run("git", [
        "-C",
        root,
        "archive",
        "-o",
        join(work, "ref.tar"),
        flag("ref"),
        "mods/fleet-view",
      ]);
      run("tar", ["xf", join(work, "ref.tar"), "-C", work]);
      cpSync(join(work, "mods", "fleet-view"), mod, {
        recursive: true,
        force: true,
      });
    }
    if (flag("mod"))
      cpSync(resolve(flag("mod")), mod, { recursive: true, force: true });
    // Each draw is named on the window's log, so the draws can be counted.
    const views = join(mod, "views.js");
    const text = readFileSync(views, "utf8");
    const at = "  render(cx) {\n";
    if (text.split(at).length !== 2)
      throw new Error("views.js has not one render(cx)");
    writeFileSync(
      views,
      text.replace(
        at,
        `${at}    console.warn(\`fvdraw \${this.roleName} \${Date.now()}\`);\n`,
      ),
    );
    writeFileSync(
      join(mod, "fleetctl.json"),
      JSON.stringify({ command: "/tmp/work/stand-in", args: [] }),
    );
    shared.layout = "fleet-view";
    shared["fv.copyHome"] = FLEET;
  }
  writeFileSync(join(appHome, "shared.json"), JSON.stringify(shared));
  writeFileSync(
    join(work, "fleet", "live-store", "join.json"),
    JSON.stringify({
      machine: "here",
      hub: "far1",
      host: "127.0.0.1",
      tcpPort: 1,
      wsPort: 18080,
      joinedAt: new Date().toISOString(),
    }),
  );
  // The window's fleetctl is this copy's, but for the store's password, which is made up.
  writeFileSync(
    join(work, "stand-in"),
    '#!/bin/sh\ncase "$*" in *"secret get"*) echo made-up ;; *) exec /tmp/work/fleetctl "$@" ;; esac\n',
  );

  const arch = run("docker", [
    "image",
    "inspect",
    "-f",
    "{{.Architecture}}",
    image,
  ]).trim();
  run(process.execPath, [
    "build",
    "--compile",
    `--target=bun-linux-${arch === "amd64" ? "x64" : "arm64"}`,
    join(root, "src", "cli.ts"),
    "--outfile",
    join(work, "fleetctl"),
  ]);
  run(process.execPath, [
    "build",
    "--target=bun",
    join(root, "dev", "p32-t17-idle-store.ts"),
    "--outfile",
    join(work, "store.js"),
  ]);
  if (flag("app")) cpSync(resolve(flag("app")), join(work, "herdr-app"));
  else
    run("docker", [
      "cp",
      `${flag("from", "fc-ubuntu")}:/home/fleet/.local/share/herdr-app/herdr-app`,
      join(work, "herdr-app"),
    ]);

  // Inside the container: an X server with a window manager, a private core, the store, one window; then its
  // processor time over `seconds`, after the start has had its time.
  writeFileSync(
    join(work, "run.sh"),
    `#!/bin/sh
export HOME=/home/fleet PATH=/usr/local/bin:/usr/bin:/bin DISPLAY=:5
export HERDR_APP_HOME=/tmp/work/home FLEET_HOME=${FLEET} XDG_STATE_HOME=/tmp/work/state
Xvnc :5 -geometry 1600x1000 -depth 24 -SecurityTypes None -localhost >/tmp/work/x.log 2>&1 &
sleep 2
xfwm4 >/tmp/work/wm.log 2>&1 &
herdr-core server start >/tmp/work/core.log 2>&1
bun /tmp/work/store.js --machines ${machines} >/tmp/work/store.log 2>&1 &
/tmp/work/herdr-app >/tmp/work/app.log 2>&1 &
A=$!
sleep ${settle}
${has("minimized") ? "/tmp/work/herdr-app do window.minimize >/dev/null; sleep 5" : ""}
ticks() { awk '{print $14+$15}' /proc/$A/stat; }
drawn() { grep -c 'fvdraw view ' /tmp/work/app.log; }
a=$(ticks); m=$(drawn)
sleep ${seconds}
b=$(ticks); n=$(drawn)
awk -v a=$a -v b=$b -v hz=$(getconf CLK_TCK) -v s=${seconds} -v d=$((n-m)) 'BEGIN{printf "window: %.2f of a core over %d s; the center view drew %d times\\n", (b-a)/hz/s, s, d}'
/tmp/work/herdr-app shot /tmp/work/shot.png >/dev/null 2>&1
kill $A
`,
  );

  run("docker", [
    "run",
    "-d",
    "--name",
    box,
    "--entrypoint",
    "sleep",
    image,
    String(settle + seconds + 600),
  ]);
  run("docker", ["exec", box, "mkdir", "-p", "/tmp/work"]);
  run("docker", ["cp", `${work}/.`, `${box}:/tmp/work/`]);
  run("docker", [
    "exec",
    "-u",
    "root",
    box,
    "sh",
    "-c",
    "chown -R fleet:fleet /tmp/work && chmod 755 /tmp/work/herdr-app /tmp/work/fleetctl /tmp/work/stand-in",
  ]);
  process.stdout.write(
    run(
      "docker",
      ["exec", "-u", "fleet", box, "sh", "/tmp/work/run.sh"],
      (settle + seconds + 180) * 1000,
    ),
  );
  console.log(
    `load of this computer: ${loadavg()
      .map((n) => n.toFixed(1))
      .join(" ")}`,
  );
  const shot = flag("shot");
  if (shot) run("docker", ["cp", `${box}:/tmp/work/shot.png`, resolve(shot)]);
} finally {
  spawnSync("docker", ["rm", "-f", box], { timeout: 60_000 });
  rmSync(work, { recursive: true, force: true, maxRetries: 5 });
}
