// The landing's `git push` and the environment it gets (task P10.SS1.SH1.T79). A landing runs in
// whichever process accepted or reported the Task. On a Mac, a process that descends from ssh is in a
// Background security session, where the login Keychain cannot be read: gh, git's credential helper,
// finds no token there and git says "could not read Username". The same push in the user's own GUI
// launchd domain has the Keychain an interactive shell has, so it is run again there, once, as a
// one-shot job. Nothing here reads or passes a token.
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { basename, join } from "node:path";

type Ran = { code: number; output: string };

export interface LandPushOptions {
  run: (
    cmd: string,
    args: string[],
    o: { cwd: string; timeoutMs?: number; env?: Record<string, string> },
  ) => Promise<Ran>;
  platform?: string;
  env?: Record<string, string | undefined>;
  uid?: number;
  userHome?: string;
  /** Where the one-shot job's folder is made. */
  tmp?: string;
  timeoutMs?: number;
  pollMs?: number;
}

const PUSH_TIMEOUT_MS = 5 * 60_000;

/** git found no credentials and would have had to ask for them. */
const NO_CREDENTIALS =
  /could not read (Username|Password)|terminal prompts disabled/;

/**
 * What the GUI job takes from this process's environment: where home, programs and the git and gh
 * settings are. An allowlist, because the job's environment is written to a file.
 */
const JOB_ENV = [
  "HOME",
  "USER",
  "LOGNAME",
  "PATH",
  "LANG",
  "XDG_CONFIG_HOME",
  "GH_CONFIG_DIR",
  "GIT_CONFIG_GLOBAL",
];

/** git's output without any user and password a remote's address carries. */
const clean = (r: Ran): Ran => ({
  code: r.code,
  output: r.output.replace(/(:\/\/)[^@/\s'"]+@/g, "$1***@"),
});

const xml = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const sleep = (ms: number): Promise<void> =>
  new Promise((r) => setTimeout(r, ms));

/** `git push origin <branch>` for a landing; never prompts, and resolves with git's answer. */
export async function landingPush(
  root: string,
  branch: string,
  o: LandPushOptions,
): Promise<Ran> {
  const env = o.env ?? process.env;
  const home = env.HOME || (o.userHome ?? userInfo().homedir);
  const timeoutMs = o.timeoutMs ?? PUSH_TIMEOUT_MS;
  const platform = o.platform ?? process.platform;
  const args = [
    "push",
    "--quiet",
    "origin",
    `refs/heads/${branch}:refs/heads/${branch}`,
  ];
  const own = {
    GIT_TERMINAL_PROMPT: "0",
    // Without HOME git never reads ~/.gitconfig, where the credential helper is named.
    ...(platform === "win32" || env.HOME ? {} : { HOME: home }),
  };
  const first = clean(
    await o.run("git", args, { cwd: root, timeoutMs, env: own }),
  );
  if (
    first.code === 0 ||
    platform !== "darwin" ||
    !NO_CREDENTIALS.test(first.output)
  )
    return first;

  const uid = o.uid ?? process.getuid?.();
  if (uid === undefined) return first;
  const dir = realpathSync(
    mkdtempSync(join(o.tmp ?? tmpdir(), "fleetctl-land-push-")),
  );
  const label = `com.fleetcommand.land-push.${basename(dir)}`;
  const out = join(dir, "out");
  const code = join(dir, "code");
  const vars: [string, string][] = [];
  for (const k of JOB_ENV) {
    const v = k === "HOME" ? home : env[k];
    if (v) vars.push([k, v]);
  }
  vars.push(["GIT_TERMINAL_PROMPT", "0"]);
  // launchd keeps no exit code a caller can wait on, so the job writes its own, whole, at the end.
  const argv = [
    "/bin/sh",
    "-c",
    '"$@"; echo $? > "$0.part"; mv "$0.part" "$0"',
    code,
    "git",
    ...args,
  ];
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>${xml(label)}</string>
<key>ProgramArguments</key><array>${argv.map((a) => `<string>${xml(a)}</string>`).join("")}</array>
<key>WorkingDirectory</key><string>${xml(root)}</string>
<key>EnvironmentVariables</key><dict>${vars.map(([k, v]) => `<key>${k}</key><string>${xml(v)}</string>`).join("")}</dict>
<key>RunAtLoad</key><true/>
<key>StandardOutPath</key><string>${xml(out)}</string>
<key>StandardErrorPath</key><string>${xml(out)}</string>
</dict></plist>
`;
  const launchctl = (a: string[]) =>
    o.run("launchctl", a, { cwd: root, timeoutMs: 30_000 });
  let loaded = false;
  try {
    const file = join(dir, "job.plist");
    writeFileSync(file, plist, { mode: 0o600 });
    const boot = await launchctl(["bootstrap", `gui/${uid}`, file]);
    if (boot.code !== 0)
      return {
        code: first.code,
        output: `${first.output}\nthis session cannot read the login Keychain, and the push could not be run in the user's GUI session (${boot.output.trim()}); log in to this Mac as this user, then run fleetctl land retry`,
      };
    loaded = true;
    const until = Date.now() + timeoutMs;
    while (!existsSync(code)) {
      if (Date.now() >= until)
        return {
          code: 1,
          output: `the push in the user's GUI session timed out after ${Math.round(timeoutMs / 1000)} s`,
        };
      await sleep(o.pollMs ?? 250);
    }
    const n = Number.parseInt(readFileSync(code, "utf8"), 10);
    return clean({
      code: Number.isNaN(n) ? 1 : n,
      output: existsSync(out) ? readFileSync(out, "utf8").trim() : "",
    });
  } finally {
    if (loaded) await launchctl(["bootout", `gui/${uid}/${label}`]);
    rmSync(dir, { recursive: true, force: true });
  }
}
