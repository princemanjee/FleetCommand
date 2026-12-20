// Which machine runs the teleport proof, and what that changes (task P10.SS1.SH1.T181).
//
// The proof's private core on the machine that runs it is the orchestrator: every other machine
// is added to it under its private session (`hc machine add <ssh> --session <name>`, which works
// from a Mac to a Windows machine as it does between two Windows machines). Until T181 the
// orchestrator was always the PC; now it is the machine the script runs on, the Mac or the PC.

export type Name = "mac" | "pc" | "rog";
export type Os = "posix" | "win";

export const OS_OF: Record<Name, Os> = { mac: "posix", pc: "win", rog: "win" };

/** The machine a script is running on: `--host` when given, else by platform (`darwin` is the Mac, `win32` the PC). */
export function hostFor(platform: string, override?: string): Name | null {
  if (override !== undefined)
    return override === "mac" || override === "pc" || override === "rog"
      ? override
      : null;
  if (platform === "darwin") return "mac";
  if (platform === "win32") return "pc";
  return null;
}

/** Every machine that takes part: the host first, then the source and the target, each once. */
export function machinesInRun(host: Name, from: Name, to: Name): Name[] {
  return [...new Set<Name>([host, from, to])];
}

/** The name of a terminal as the host's core knows it: bare on the host, `<machine>/<id>` elsewhere. */
export function terminalAddress(host: Name, m: Name, terminal: string): string {
  return m === host ? terminal : `${m}/${terminal}`;
}

export const sepOf = (os: Os): string => (os === "win" ? "\\" : "/");

/** The separator between folders in a PATH on the host's own system. */
export const pathListSep = (host: Name): string =>
  OS_OF[host] === "win" ? ";" : ":";

/** Where a private core's state lives on a machine, which is removed after the run. */
export function coreStateDir(
  os: Os,
  env: { LOCALAPPDATA?: string; XDG_STATE_HOME?: string },
  home: string,
  session: string,
): string {
  if (os === "win") return `${env.LOCALAPPDATA ?? ""}\\herdr-core\\${session}`;
  return `${env.XDG_STATE_HOME ?? `${home}/.local/state`}/herdr-core/${session}`;
}

/** The fleetctl builds a run needs: Windows when a Windows machine takes part, macOS when the Mac does. */
export function buildsFor(machines: Name[]): ("win" | "mac")[] {
  const out: ("win" | "mac")[] = [];
  if (machines.some((m) => OS_OF[m] === "win")) out.push("win");
  if (machines.includes("mac")) out.push("mac");
  return out;
}
