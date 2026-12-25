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
    "StrictHostKeyChecking=accept-new",
    // Only the key is wanted: nothing the account's ssh settings would forward goes to the other machine.
    "-o",
    "ForwardAgent=no",
    "-o",
    "ClearAllForwardings=yes",
    ...(plain ? ["-p", m?.[2] as string] : []),
    ...sshDestinationArgs(dest),
    "exit",
  ];
}

export type SshRun = (argv: string[]) => Promise<SshResult>;

const realSsh: SshRun = (argv) =>
  runCaptured("ssh", argv, { timeoutMs: HOST_KEY_TIMEOUT_MS });

/**
 * Record `target`'s host key when ssh has none for it. True when ssh got past the key check (whatever the remote
 * command or the login then did), false when it refused the key or never reached the host.
 */
export async function acceptHostKey(
  target: string,
  run: SshRun = realSsh,
): Promise<boolean> {
  // A target that could be read as an option (it starts with -, or holds a space) is never given to ssh.
  let argv: string[];
  try {
    argv = hostKeyArgs(target);
  } catch {
    return false;
  }
  const r = await run(argv);
  if (r.timedOut === true || r.code === 124) return false;
  if (hostKeyRefused(r.stderr)) return false;
  if (
    /ssh: (connect to host|Could not resolve hostname)|Connection (refused|timed out)/i.test(
      r.stderr,
    )
  )
    return false;
  return true;
}
