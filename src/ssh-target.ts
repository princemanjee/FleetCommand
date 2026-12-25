// An ssh destination that came from somewhere else (the shared member list, herdr-core's machine list, a typed
// argument) must never reach ssh as an option (independent review of task P30.SS1.SH1.T69, 25 Dec 2026): a target
// such as `-oProxyCommand=...` would run a program on this machine. Two guards, both used at every ssh call that
// takes such a destination: the destination is refused when its user or host starts with `-` or holds a space, and
// `--` goes before it in the argument list, after which ssh reads no option.

/**
 * Why `dest` (`user@host`, `host`, an ssh alias; no port) cannot be given to ssh, or undefined when it can: it is
 * empty, its user or host starts with `-`, or it holds a space or a control character.
 */
export function sshDestinationProblem(dest: string): string | undefined {
  if (dest === "") return "it is empty";
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is refused
  if (/[\s\u0000-\u001f\u007f]/.test(dest))
    return "it holds a space or a control character";
  const at = dest.lastIndexOf("@");
  const user = at < 0 ? undefined : dest.slice(0, at);
  const host = at < 0 ? dest : dest.slice(at + 1);
  if (host === "") return "it names no host";
  if (host.startsWith("-")) return "its host starts with -";
  if (user !== undefined && (user === "" || user.startsWith("-")))
    return user === "" ? "it names no user before @" : "its user starts with -";
  return undefined;
}

/**
 * The same for a target in herdr-core's forms (`ssh://user@host:port`, `user@host:port`, `user@[v6]:port`): the
 * scheme and the port are taken off, and what is left is checked as a destination.
 */
export function sshTargetProblem(target: string): string | undefined {
  let t = target.replace(/^ssh:\/\//i, "");
  const m = /^(.*):(\d+)$/.exec(t);
  // One colon is a port; more are an IPv6 address, which carries a port only after `]`.
  if (m !== null) {
    const rest = m[1] ?? "";
    if (!rest.includes(":") || rest.endsWith("]")) t = rest;
  }
  return sshDestinationProblem(t);
}

/** `dest` as given, or an error saying why ssh must not be given it. */
export function safeSshDestination(dest: string): string {
  const problem = sshDestinationProblem(dest);
  if (problem !== undefined)
    throw new Error(
      `${JSON.stringify(dest)} cannot be used as an ssh destination: ${problem}`,
    );
  return dest;
}

/** What goes last before a remote command in an ssh argument list: `--`, then the checked destination. */
export function sshDestinationArgs(dest: string): string[] {
  return ["--", safeSshDestination(dest)];
}
