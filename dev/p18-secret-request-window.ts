// Task P18.SS5.SH1.T1 proof: the real Herdr window, on a Herdr home, a private core and a fleet home of its own (the
// window and core in use are never reached), with this checkout's FleetView. A scratch git folder stands in for a Berth;
// `fleetctl secret request` is run in it, the Tokens & Access page is shown with its card, the "Enter a value" form is
// opened (`secret-request-enter:<name>`), the request is answered with a throwaway value through `fleetctl secret
// answer`, and the page is shown again. Frames go to <out>; the scratch Berth's .env is read at the end.
//   bun dev/p18-secret-request-window.ts <out folder>
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  openProofWindow,
  type ProofWindow,
  showWindowFlag,
} from "./proof-window.ts";

const out = resolve(process.argv[2] ?? "p18-shots");
mkdirSync(out, { recursive: true });
const root = mkdtempSync(join(tmpdir(), "fp18-"));
const fleetHome = join(root, "fh");
const berth = join(root, "BerthDemo");
process.env.FLEET_HOME = fleetHome;
mkdirSync(fleetHome, { recursive: true });
mkdirSync(berth, { recursive: true });

const { startCore } = await import("./dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");
const { holdForOwner } = await import("../src/owner-wait.ts");

spawnSync("git", ["init", "-q", berth]);
spawnSync("git", ["-C", berth, "commit", "-q", "--allow-empty", "-m", "start"]);
const cli = resolve(import.meta.dir, "..", "src", "cli.ts");
const fleetctl = (a: string[], cwd = berth, input?: string) =>
  spawnSync(process.execPath, [cli, ...a], {
    cwd,
    encoding: "utf8",
    input,
    env: {
      ...process.env,
      FLEET_HOME: fleetHome,
      FLEETCTL_NO_SECRET_SYNC: "1",
    },
  });
const req = fleetctl(["secret", "request", "stripe-key"]);
console.log(`request: ${req.stdout.trim()} ${req.stderr.trim()}`);

const hc = spawnSync(
  process.platform === "win32" ? "where" : "sh",
  process.platform === "win32" ? ["hc"] : ["-c", "command -v hc"],
  { encoding: "utf8" },
)
  .stdout.split(/\r?\n/)[0]
  ?.trim() as string;
const app = findHerdrApp({ includeDefault: true }) as string;
const appHome = mkdtempSync(join(tmpdir(), "fhp18-"));
await holdForOwner(
  "P18 proof: opens a private Herdr window to screenshot the secret request card",
);
const core = startCore(hc, fleetHome);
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
  run(["shot", f]);
  console.log(`frame: ${f}`);
};
// Task P10.SS1.SH1.T171: the window never shows on the owner's desktop (dev/proof-window.ts).
let win: ProofWindow | undefined;
try {
  const lines: string[] = [];
  const code = runInstallCommand(["ui"], {
    out: (l) => lines.push(l),
    err: (l) => lines.push(l),
    herdrHome: appHome,
    env,
    srcDir: resolve(import.meta.dir, "..", "src"),
    execPath: process.execPath,
    ask: () => false,
  });
  if (code !== 0) throw new Error(`install ui: ${lines.join("\n")}`);
  writeFileSync(
    join(appHome, "shared.json"),
    JSON.stringify({ "frame.welcomed": "finished" }),
  );
  win = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-p18-${process.pid}`,
    show: showWindowFlag(),
  });
  for (let i = 0; run(["status"]).status !== 0; i++) {
    if (i > 120) throw new Error("no window");
    await sleep(500);
  }
  run(["do", "layout.switch", "--name", "fleet-view"]);
  await sleep(5000);
  run(["do", "fleet-view.go:secrets"]);
  await sleep(8000);
  shot("1-card");
  run(["do", "fleet-view.secret-request-enter:stripe-key"]);
  await sleep(4000);
  shot("2-enter-form");
  // The owner's answer, as the form sends it: a value file read and deleted by fleetctl.
  const id = (
    JSON.parse(fleetctl(["secret", "requests", "--json"]).stdout)[0] as {
      id: string;
    }
  ).id;
  const vf = join(root, "value.tmp");
  writeFileSync(vf, "throwaway-p18-value\n");
  const ans = fleetctl(["secret", "answer", id, "--value-file", vf]);
  console.log(`answer: ${ans.stdout.trim()} ${ans.stderr.trim()}`);
  console.log(`value file deleted: ${!existsSync(vf)}`);
  console.log(`.env: ${readFileSync(join(berth, ".env"), "utf8").trim()}`);
  console.log(
    `git status: ${JSON.stringify(spawnSync("git", ["-C", berth, "status", "--porcelain"], { encoding: "utf8" }).stdout)}`,
  );
  run(["do", "fleet-view.go:secrets"]);
  await sleep(10000);
  shot("3-after-answer");
  console.log(`\nwindow status: ${run(["status"]).stdout.slice(0, 1500)}`);
} finally {
  win?.close();
  core.stop();
  rmSync(appHome, { recursive: true, force: true, maxRetries: 5 });
  console.log(`scratch kept: ${root}`);
}
