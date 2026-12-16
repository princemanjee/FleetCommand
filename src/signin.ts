// `fleetctl signin <class>` (task P10.SS1.SH1.T96): sign a harness in where its workers will
// read the sign-in. The sign-in runs in a kept herdr terminal with the same environment a
// worker of that class gets (src/adapters.ts), so it lands in the same store whatever shell
// the owner or the First Mate typed the command in (an ssh session, a tmux started from ssh,
// a local terminal). The owner finishes it in this machine's browser, already signed in to
// Google; no password passes through FleetCommand.
//
// `--check` asks the harness one short question, unattended, with the worker's environment:
// it answers when a worker would start, and says "not signed in" when one would be blocked.
// Standard library only.
import { spawnSync } from "node:child_process";
import {
  AGY_FILE_TOKEN_ENV,
  findShipClass,
  type ShipClass,
} from "./adapters.ts";
import { createTerminalOps } from "./herdr/terminal.ts";
import { type FoundProgram, findProgram } from "./program-path.ts";
import { type SectorCommandOptions, withClient } from "./sector.ts";

export const SIGNIN_USAGE =
  "Usage: fleetctl signin antigravity [--check] [--json]";

/** The label on a sign-in terminal; its value is the class. */
export const SIGNIN_LABEL = "fleet.signin";

/** Classes `fleetctl signin` knows, with how each is signed in and checked. */
export interface SigninClass {
  /** The Ship Class name. */
  name: string;
  /** What the owner does in the sign-in terminal, one line each. */
  steps: string[];
  /** The arguments of the unattended check, after the program. */
  checkArgs: (cls: ShipClass) => string[];
}

const SIGNIN_CLASSES: Record<string, SigninClass> = {
  antigravity: {
    name: "antigravity",
    steps: [
      'agy shows "Select login method": choose 1. Continue with Google (keys: hc keys <t> enter).',
      "agy then shows a Google URL: open it in Chrome signed in as the owner, pick the account, allow.",
      "The page shows a code: paste it into that terminal (hc send <t> <code>); it is used once.",
      "When agy shows its prompt the sign-in is saved; type /quit.",
    ],
    // Print mode with stdin closed: signed in, it answers and ends; not signed in, it prints
    // "Authentication required" and gives up after its own 60 s wait for a pasted code.
    checkArgs: (cls) => [
      "-p",
      "Reply with the single word OK.",
      cls.modelFlag,
      cls.cheapModel,
      "--print-timeout",
      "90s",
    ],
  },
};

/** The terminal name of a class's sign-in. */
export const signinTerminalName = (cls: string) => `signin-${cls}`;

/** What the unattended check found. */
export interface SigninCheck {
  signedIn: boolean;
  /** One line: what the harness answered or why it could not. */
  detail: string;
}

export interface SigninOptions extends SectorCommandOptions {
  /** Finds the program (default findProgram). */
  findProgram?: (program: string) => FoundProgram;
  /** Runs the check: argv and environment in, exit status and output back. Default spawnSync. */
  runCheck?: (
    argv: string[],
    env: Record<string, string>,
  ) => { status: number | null; output: string };
}

/** Words in agy's output that mean it is not signed in. */
const NOT_SIGNED_IN = [
  "not logged in",
  "not signed in",
  "authentication required",
  "please sign in",
  "please log in",
  "authentication failed",
];

function defaultRunCheck(
  argv: string[],
  env: Record<string, string>,
): { status: number | null; output: string } {
  const r = spawnSync(argv[0] as string, argv.slice(1), {
    encoding: "utf8",
    env: { ...process.env, ...env },
    // No standard input: the harness must not wait for a person to paste a code.
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 120_000,
    windowsHide: true,
  });
  return {
    status: r.status,
    output: `${r.stdout ?? ""}${r.stderr ?? ""}${r.error ? String(r.error) : ""}`,
  };
}

/** Reads the check's result: signed in only when the harness ended well and said no sign-in words. */
export function readCheck(r: {
  status: number | null;
  output: string;
}): SigninCheck {
  const low = r.output.toLowerCase();
  const word = NOT_SIGNED_IN.find((w) => low.includes(w));
  const last =
    r.output
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l !== "")
      .at(-1) ?? "";
  if (word !== undefined)
    return { signedIn: false, detail: `not signed in (agy: "${word}")` };
  if (r.status === 0) return { signedIn: true, detail: `answered: ${last}` };
  return {
    signedIn: false,
    detail: `the check ended with ${r.status === null ? "no exit code (timed out)" : `exit code ${r.status}`}${last === "" ? "" : `: ${last}`}`,
  };
}

/** The environment a sign-in or check runs with: the class's own, as its workers get it. */
export function signinEnv(
  cls: ShipClass,
  found: FoundProgram,
): Record<string, string> {
  return { ...cls.env, PATH: found.pathEnv };
}

/** `fleetctl signin <class> [--check] [--json]`. */
export async function runSigninCommand(
  args: string[],
  o: SigninOptions,
): Promise<number> {
  const json = args.includes("--json");
  const check = args.includes("--check");
  const rest = args.filter((a) => a !== "--json" && a !== "--check");
  if (rest.length !== 1 || rest[0]?.startsWith("-")) {
    o.err(SIGNIN_USAGE);
    return 1;
  }
  const name = rest[0] as string;
  const sc = SIGNIN_CLASSES[name];
  if (sc === undefined) {
    o.err(
      `fleetctl signin: no sign-in for "${name}"; known: ${Object.keys(SIGNIN_CLASSES).join(", ")}`,
    );
    return 1;
  }
  const cls = findShipClass(name);
  const found = (o.findProgram ?? ((p) => findProgram(p)))(cls.program);
  if (found.path === null) {
    o.err(
      `fleetctl signin: the ${cls.program} program was not found (looked in ${found.searched.join(", ")}); install it first`,
    );
    return 1;
  }
  const env = signinEnv(cls, found);
  if (check) {
    const r = readCheck(
      (o.runCheck ?? defaultRunCheck)([found.path, ...sc.checkArgs(cls)], env),
    );
    if (json)
      o.out(
        JSON.stringify({
          class: name,
          signedIn: r.signedIn,
          detail: r.detail,
          store: storeOf(cls),
        }),
      );
    else
      o.out(
        r.signedIn
          ? `${name}: signed in where workers read it (${storeOf(cls)}); ${r.detail}`
          : `${name}: ${r.detail}; run: fleetctl signin ${name}`,
      );
    return r.signedIn ? 0 : 1;
  }
  return withClient(
    o,
    json,
    async (client) => {
      const terminalName = signinTerminalName(name);
      const { terminals } = await client.call("terminal.list", {});
      const live = terminals.find(
        (t) => t.labels?.[SIGNIN_LABEL] === name && t.state !== "finished",
      );
      if (live !== undefined) {
        if (json)
          o.out(
            JSON.stringify({
              class: name,
              address: live.address,
              started: false,
            }),
          );
        else
          o.out(
            `a ${name} sign-in is already open in terminal ${live.address}; finish it there`,
          );
        return 0;
      }
      const ops = createTerminalOps(client);
      const r = await ops.run([found.path as string, ...cls.args], {
        name: terminalName,
        // Not kept: once the owner quits agy the terminal finishes and a new sign-in can start.
        outlive_parent: true,
        no_notify: true,
        labels: { [SIGNIN_LABEL]: name },
        env,
      });
      if (json)
        o.out(
          JSON.stringify({
            class: name,
            address: r.address,
            started: true,
            store: storeOf(cls),
            steps: sc.steps.map((l) => l.replaceAll("<t>", r.address)),
          }),
        );
      else {
        o.out(
          `started the ${name} sign-in in terminal ${r.address} (${terminalName}); open it in FleetView or herdr`,
        );
        for (const s of sc.steps) o.out(`  ${s.replaceAll("<t>", r.address)}`);
        o.out(`Then check it: fleetctl signin ${name} --check`);
      }
      return 0;
    },
    "signin",
  );
}

/** Where the class keeps the sign-in, in words. */
function storeOf(cls: ShipClass): string {
  return cls.env?.[AGY_FILE_TOKEN_ENV] === "1"
    ? "agy's file store, not the Keychain"
    : "the program's own store";
}
