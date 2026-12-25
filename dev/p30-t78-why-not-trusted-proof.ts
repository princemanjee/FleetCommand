// Proof of task P30.SS1.SH1.T78 with the real fleetctl, a private herdr-core, a throwaway fleet home and the real
// Herdr window, hidden:
//
//   bun dev/p30-t78-why-not-trusted-proof.ts [out folder]      (macOS or Linux; about a minute)
//
// Two stand-ins come first on PATH: a `tailscale` that prints a made-up status, and an `ssh` that reaches nothing and
// answers as ssh does for a host whose key it does not know, or holds another key of. For each case the made-up machine
// `studio` is merged into the private core's list (`fleetctl sector merge`, the sync's own step on a machine), then
// `fleetctl sector ls`, `fleetctl fleet ls` and a picture of the studio's page are taken. No real machine, Tailscale
// or known_hosts is asked or changed.
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { findHerdrApp, runInstallCommand } from "../src/install.ts";
import { fsIsFile, type Platform, resolveProgram } from "../src/paths.ts";
import { startCore } from "./dev-gate.ts";
import {
  openProofWindow,
  type ProofWindow,
  showWindowFlag,
} from "./proof-window.ts";

if (process.platform === "win32")
  throw new Error(
    "the stand-ins are shell scripts: run this on a Mac or Linux",
  );
const repo = resolve(import.meta.dir, "..");
const out = resolve(process.argv[2] ?? "t78-shots");
mkdirSync(out, { recursive: true });
const platform = process.platform as Platform;
const hc = resolveProgram("hc", {
  platform,
  pathEnv: process.env.PATH ?? "",
  isFile: fsIsFile(platform),
});
const app = findHerdrApp({ includeDefault: true });
if (hc === undefined || app === undefined)
  throw new Error("hc and herdr-app must be installed");

const t0 = Date.now();
const say = (l: string) =>
  console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${l}`);
let failed = 0;
const check = (ok: boolean, what: string) => {
  if (!ok) failed++;
  say(`${ok ? "PASS" : "FAIL"} ${what}`);
};

const work = mkdtempSync(join(tmpdir(), "fc-t78-proof-"));
const home = join(work, "fleet");
const appHome = join(work, "herdr");
const bin = join(work, "bin");
for (const d of [home, bin]) mkdirSync(d);
const status = join(work, "status.json");
writeFileSync(join(bin, "tailscale"), `#!/bin/sh\ncat '${status}'\n`, {
  mode: 0o755,
});
writeFileSync(
  join(bin, "ssh"),
  `#!/bin/sh
case "$*" in
  *192.168.50.99*) echo '@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @' >&2 ;;
  *) echo 'No ED25519 host key is known for studio and you have requested strict checking.' >&2 ;;
esac
echo 'Host key verification failed.' >&2
exit 255
`,
  { mode: 0o755 },
);
process.env.PATH = `${bin}${delimiter}${process.env.PATH ?? ""}`;
process.env.FLEETCTL_NO_ALERTS = "1";
process.env.FLEETCTL_NO_ICON = "1";
process.env.FLEETCTL_NO_ROSTER_SYNC = "1";

const STUDIO = { name: "studio.tail0000.ts.net", ip: "100.64.0.11" };
const setStatus = (peer: object) =>
  writeFileSync(
    status,
    JSON.stringify({
      BackendState: "Running",
      Self: {
        DNSName: "laptop.tail0000.ts.net.",
        TailscaleIPs: ["100.64.0.12"],
        UserID: 42,
      },
      Peer: {
        "nodekey:1": {
          DNSName: `${STUDIO.name}.`,
          TailscaleIPs: [STUDIO.ip],
          UserID: 42,
          ...peer,
        },
      },
    }),
  );
const cases: {
  what: string;
  peer: object;
  home: string;
  words: string[];
}[] = [
  {
    what: "tagged",
    peer: { UserID: 99, Tags: ["tag:server"] },
    home: "192.168.50.14",
    words: ["is tagged in Tailscale (tag:server)", "with no tags"],
  },
  {
    what: "exit-node",
    peer: { ExitNodeOption: true },
    home: "192.168.50.14",
    words: ["offers itself as an exit node", "stop offering it"],
  },
  {
    what: "other-account",
    peer: { UserID: 43 },
    home: "192.168.50.14",
    words: [
      "is not under the Tailscale account this machine is signed in with",
      "sign in to Tailscale with the account this machine uses",
    ],
  },
  {
    what: "home-key-changed",
    peer: { UserID: 43 },
    home: "192.168.50.99",
    words: [
      "The ssh key recorded here for 192.168.50.99 is not the one that answers there now",
      "ssh-keygen -R 192.168.50.99",
    ],
  },
];

const core = startCore(hc, home);
const env = {
  ...core.env,
  FLEET_HOME: home,
  HERDR_APP_HOME: appHome,
  HERDR_APP_PATH: app,
} as NodeJS.ProcessEnv;
const run = (program: string, args: string[], input?: string) => {
  const r = spawnSync(program, args, {
    env,
    cwd: work,
    encoding: "utf8",
    timeout: 60_000,
    ...(input === undefined ? {} : { input }),
  });
  return `${r.stdout}${r.stderr}`.trim();
};
const fleetctl = (args: string[], input?: string) =>
  run(process.execPath, [join(repo, "src", "cli.ts"), ...args], input);
let win: ProofWindow | undefined;
try {
  // The window's mod is this checkout's, not the installed one.
  const said: string[] = [];
  const code = runInstallCommand(["ui"], {
    out: (l) => said.push(l),
    err: (l) => said.push(l),
    herdrHome: appHome,
    env,
    srcDir: join(repo, "src"),
    execPath: process.execPath,
    ask: () => false,
  });
  if (code !== 0) throw new Error(`install ui: ${said.join("\n")}`);
  writeFileSync(
    join(appHome, "shared.json"),
    JSON.stringify({ "frame.welcomed": "finished", layout: "fleet-view" }),
  );
  for (const [i, c] of cases.entries()) {
    say(`${i + 1}. ${c.what}`);
    setStatus(c.peer);
    fleetctl(
      ["sector", "merge", "--json"],
      JSON.stringify({
        schema_version: 1,
        members: [
          {
            id: "STUDIO",
            name: "studio",
            removed: false,
            changed_ms: 1,
            changed_by: "desk",
            reach: { DESK: { target: `tester@${c.home}`, at_ms: i + 1 } },
            tailscale: { ...STUDIO, at_ms: 1 },
          },
        ],
      }),
    );
    for (const cmd of ["sector", "fleet"]) {
      const text = fleetctl([cmd, "ls"]);
      const line = text.split(/\r?\n/).find((l) => l.startsWith("studio"));
      say(`  ${cmd} ls: ${line ?? text}`);
      check(
        c.words.every((w) => line?.includes(w)),
        `fleetctl ${cmd} ls names it and the way out`,
      );
    }
    const kept = readFileSync(join(home, "fleet-member-failures.json"), "utf8");
    check(
      c.words.every((w) => kept.includes(w)),
      "the words are in the file the page reads",
    );
    if (win === undefined) {
      win = openProofWindow({
        app,
        env,
        appHome,
        name: `fc-proof-t78-${process.pid}`,
        show: showWindowFlag(),
      });
      const from = Date.now();
      while (spawnSync(app, ["status"], { env }).status !== 0) {
        if (Date.now() - from > 30_000) throw new Error("no window");
        await sleep(300);
      }
      await sleep(4000);
    }
    run(app, ["do", "fleet-view.go:vm:studio"]);
    await sleep(6000); // the window reads the member list every few seconds
    const png = join(out, `${i + 1}-${c.what}.png`);
    run(app, ["shot", png]);
    say(`  page: ${png}`);
  }
} finally {
  try {
    win?.close();
  } catch {}
  core.stop();
  rmSync(work, { recursive: true, force: true, maxRetries: 5 });
}
say(
  failed === 0
    ? "All passed; the pictures are to be looked at."
    : `${failed} failed.`,
);
process.exit(failed === 0 ? 0 : 1);
