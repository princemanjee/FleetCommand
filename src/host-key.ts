// Record a machine's ssh host key so herdr-core can reach it (task P10.SS1.SH1.T186).
//
// herdr-core dials a machine with ssh that asks nothing, so a host ssh has never seen at that address is refused
// ("Host key verification failed"). The ROG laptop away from home reaches the other machines only at their
// Tailscale addresses, which ssh had never seen there, so no member was ever added. `acceptHostKey` runs ssh once
// with StrictHostKeyChecking=accept-new: it records a key it has not seen and never replaces one it holds (a
// changed key is still refused). The member sync calls it only for a member's own Tailscale name or address while
// this machine is on the tailnet, where Tailscale has already proved who answers.
import { runCaptured, type SshResult } from "./run-captured.ts";
import { sshDestinationArgs } from "./ssh-target.ts";

/** How long the one ssh run may take. */
export const HOST_KEY_TIMEOUT_MS = 30_000;

/** What herdr-core or ssh says when it refuses a host for its key. */
export function hostKeyRefused(message: string): boolean {
  return /Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED/i.test(
    message,
  );
}

/**
 * ssh's arguments for `target` (`user@host`, `user@host:port`, `ssh://user@host:port`), the target after `--`.
 * Throws for a target whose user or host starts with `-` or that holds a space (`src/ssh-target.ts`).
 */
export function hostKeyArgs(target: string): string[] {
  return sshArgs(target, "accept-new");
}

/**
 * The same run with strict checking: it only looks at the key held for `target` and records nothing. Where the key
 * held is the one that answers, ssh would go on to log in; it is given no way to (task P30.SS1.SH1.T78), so the
 * server refuses the login and the key has been compared by then. A connection the account's ssh settings share is not
 * used either: over one, ssh logs in without looking at the key.
 */
export function hostKeyCheckArgs(target: string, alias?: string): string[] {
  return sshArgs(target, "yes", [
    // The key held under `alias` is the one compared (task P32.SS1.SH2.T72).
    ...(alias === undefined ? [] : [`HostKeyAlias=${alias}`]),
    "PreferredAuthentications=none",
    "PubkeyAuthentication=no",
    "PasswordAuthentication=no",
    "KbdInteractiveAuthentication=no",
    "ControlMaster=no",
    "ControlPath=none",
  ]);
}

function sshArgs(
  target: string,
  checking: "accept-new" | "yes",
  more: string[] = [],
): string[] {
  const t = target.trim().replace(/^ssh:\/\//i, "");
  const m = /^(.*):(\d+)$/.exec(t);
  const plain = m !== null && !(m[1] ?? "").includes(":");
  const dest = plain ? (m?.[1] as string) : t;
  return [
    "-o",
    "BatchMode=yes",
    "-o",
    "ConnectTimeout=15",
    "-o",
    `StrictHostKeyChecking=${checking}`,
    // Only the key is wanted: nothing the account's ssh settings would forward goes to the other machine.
    "-o",
    "ForwardAgent=no",
    "-o",
    "ClearAllForwardings=yes",
    ...more.flatMap((o) => ["-o", o]),
    ...(plain ? ["-p", m?.[2] as string] : []),
    ...sshDestinationArgs(dest),
    "exit",
  ];
}

export type SshRun = (argv: string[]) => Promise<SshResult>;

const realSsh: SshRun = (argv) =>
  runCaptured("ssh", argv, { timeoutMs: HOST_KEY_TIMEOUT_MS });

const NOT_REACHED =
  /ssh: (connect to host|Could not resolve hostname)|Connection (refused|timed out|reset)|kex_exchange_identification/i;

/** The key this machine holds for a host: the one that answers, none, another one, or the host did not answer. */
export type HostKeyState = "held" | "unknown" | "changed" | "unreached";

/**
 * Look at the key held for `target` without recording anything (strict checking). The member sync asks this of
 * every Tailscale address of a machine before it records a key at one of them (second review of task
 * P30.SS1.SH1.T69), and of any other address that was refused for its key, to say when the key held there changed: a key that changed at the machine's name must not be passed over by recording a fresh one at
 * its address. A refusal that does not say the key is merely unknown counts as changed.
 */
export async function hostKeyState(
  target: string,
  run: SshRun = realSsh,
  alias?: string,
): Promise<HostKeyState> {
  let argv: string[];
  try {
    argv = hostKeyCheckArgs(target, alias);
  } catch {
    return "unreached";
  }
  const r = await run(argv);
  if (r.timedOut === true || r.code === 124) return "unreached";
  if (/REMOTE HOST IDENTIFICATION HAS CHANGED/i.test(r.stderr))
    return "changed";
  if (/host key is known for/i.test(r.stderr)) return "unknown";
  if (hostKeyRefused(r.stderr)) return "changed";
  if (NOT_REACHED.test(r.stderr)) return "unreached";
  return "held";
}

/**
 * Whether the key that answers at `target` is the one already held for `first`, the machine's other address (task
 * P32.SS1.SH2.T72); nothing is recorded. "unknown" when no key is held for `first`.
 */
export async function sameHostKey(
  target: string,
  first: string,
  run: SshRun = realSsh,
): Promise<"same" | "differs" | "unknown" | "unreached"> {
  const state = await hostKeyState(target, run, first);
  return state === "held" ? "same" : state === "changed" ? "differs" : state;
}

/** What recording a key came to: recorded (or held already), not reached, or a key is held and it differs. */
export type HostKeyAnswer = boolean | "changed";

/**
 * Record `target`'s host key when ssh has none for it. True when ssh got past the key check (whatever the remote
 * command or the login then did), false when it never reached the host, and "changed" when ssh refused the key:
 * with accept-new that happens only when a key is already held for the host and another one answers.
 */
export async function acceptHostKey(
  target: string,
  run: SshRun = realSsh,
): Promise<HostKeyAnswer> {
  // A target that could be read as an option (it starts with -, or holds a space) is never given to ssh.
  let argv: string[];
  try {
    argv = hostKeyArgs(target);
  } catch {
    return false;
  }
  const r = await run(argv);
  if (r.timedOut === true || r.code === 124) return false;
  if (hostKeyRefused(r.stderr)) return "changed";
  if (
    /ssh: (connect to host|Could not resolve hostname)|Connection (refused|timed out)/i.test(
      r.stderr,
    )
  )
    return false;
  return true;
}
