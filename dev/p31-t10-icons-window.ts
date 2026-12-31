// Task P31.SS1.SH1.T10: do the left bar's pictures stay when their files are saved? Herdr drops a picture when it hears
// that its file under mods/ was saved and draws nothing until it is read again, and macOS can tell it of the install's
// own copying many seconds late. On a Mac: a hidden window (dev/proof-window.ts) with a Herdr home, a core and a fleet
// home of its own, drawn again and again. It is watched as it starts, then every picture file of the mod is saved again
// with the same bytes, and it is watched on. Exits 1 when the Assimilations picture is missing in any draw.
//   bun dev/p31-t10-icons-window.ts [--start 15] [--after 12] [--out <folder>]
// --in-icons draws them from icons/ as before the mend, which shows that the fault is seen.
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { findHerdrApp, runInstallCommand } from "../src/install.ts";
import { fsIsFile, type Platform, resolveProgram } from "../src/paths.ts";
import { startCore } from "./dev-gate.ts";
import { openProofWindow } from "./proof-window.ts";

const opt = (n: string, d: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? String(process.argv[i + 1]) : d;
};
if (process.platform !== "darwin") throw new Error("this proof runs on a Mac");
const root = mkdtempSync(join(tmpdir(), "t10-"));
const out = resolve(opt("out", join(root, "pictures")));
mkdirSync(out, { recursive: true });
const reader = join(root, "icon-there");
const built = spawnSync(
  "swiftc",
  ["-O", join(import.meta.dir, "p31-t10-icon-there.swift"), "-o", reader],
  { encoding: "utf8" },
);
if (built.status !== 0) throw new Error(built.stderr);

const app = findHerdrApp({ includeDefault: true }) as string;
const platform = process.platform as Platform;
const hc = resolveProgram("hc", {
  platform,
  pathEnv: process.env.PATH ?? "",
  isFile: fsIsFile(platform),
}) as string;
const fleetHome = join(root, "fleet");
const appHome = join(root, "herdr");
const user = join(root, "user");
for (const d of [fleetHome, appHome, user]) mkdirSync(d);
writeFileSync(join(fleetHome, "spacedocks.json"), "[]");
const core = startCore(hc, fleetHome);
const env = {
  ...core.env,
  HOME: user,
  HERDR_APP_HOME: appHome,
  HERDR_APP_PATH: app,
  FLEETCTL_NO_ICON: "1",
  FLEETCTL_NO_LIMITS: "1",
};
let win: ReturnType<typeof openProofWindow> | undefined;
let missing = 0;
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
  if (code !== 0) throw new Error(lines.join("\n"));
  const mod = join(appHome, "mods", "fleet-view");
  if (process.argv.includes("--in-icons")) {
    const lib = join(mod, "lib.js");
    const was = readFileSync(lib, "utf8");
    const now = was.replace("/icons/.bar/", "/icons/");
    if (now === was) throw new Error("lib.js does not name icons/.bar/");
    writeFileSync(lib, now);
  }
  writeFileSync(
    join(appHome, "shared.json"),
    JSON.stringify({
      "frame.welcomed": "finished",
      layout: "fleet-view-lcars",
    }),
  );
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds: [0, 0, 1900, 1100] }),
  );
  win = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-t10-${process.pid}`,
    log: join(out, "window.log"),
  });
  const run = (a: string[]) =>
    spawnSync(app, a, { env, encoding: "utf8", timeout: 20_000 });
  for (let i = 0; run(["status"]).status !== 0; i++) {
    if (i > 120) throw new Error("no window");
    await Bun.sleep(250);
  }
  let n = 0;
  const there = (): boolean => {
    const file = join(out, `${String(++n).padStart(4, "0")}.png`);
    if (run(["shot", file]).status !== 0) throw new Error("no picture");
    const said = spawnSync(reader, [file], { encoding: "utf8" }).stdout;
    if (!/^\d+\t/.test(said)) throw new Error(`${file} was not read`);
    const ok = Number(said.split("\t")[0]) > 60;
    if (ok) rmSync(file); // the pictures kept are those with the icon missing
    return ok;
  };
  for (let i = 0; !there(); i++) {
    if (i > 60) throw new Error("the icon never came");
    await Bun.sleep(250);
  }
  const watch = async (what: string, seconds: number) => {
    const from = Date.now();
    let draws = 0;
    let bad = 0;
    while (Date.now() - from < seconds * 1000) {
      draws++;
      if (!there()) {
        bad++;
        console.log(`  missing ${Date.now() - from} ms after: ${what}`);
      }
      await Bun.sleep(20);
    }
    missing += bad;
    console.log(`${what}: missing in ${bad} of ${draws} draws`);
  };
  await watch("the window's start", Number(opt("start", "15")));
  const saved = (readdirSync(mod, { recursive: true }) as string[]).filter(
    (f) => /\.(png|svg|jpg)$/.test(f),
  );
  for (const f of saved)
    writeFileSync(join(mod, f), readFileSync(join(mod, f)));
  await watch(
    `${saved.length} picture files saved again`,
    Number(opt("after", "12")),
  );
  run(["shot", join(out, "last.png")]);
} finally {
  win?.close();
  core.stop();
  rmSync(root, { recursive: true, force: true, maxRetries: 10 });
}
console.log(missing ? `FAIL missing in ${missing} draws` : "PASS");
process.exit(missing ? 1 : 0);
