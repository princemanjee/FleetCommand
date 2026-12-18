// Fleets of different versions (task P10.SS1.SH1.T131). Until 0.10.3 a fleet was commanded only when its
// fleetctl was the same release as this one, so when the PC moved to 0.10.3 every other machine and container
// (0.10.2) dropped out of the PC's pages. The owner: "let them communicate across versions". A fleet of another
// release is now read and commanded; only a real protocol break stops it, and that break is named here.
//
// The protocol break: the fleets talk by running each other's fleetctl commands (`fleet ls --json --direct`,
// `spacedock ls --json`, `agent list --json`, `bearings --json`, `screen snapshot`, a command passed on through
// `--fleet`). Each command keeps its words and its JSON fields across releases of one major version, and a newer
// fleetctl falls back for a part an older one lacks (an older one with no `screen snapshot` is asked part by part).
// A different MAJOR release number is the one sign that the commands or their JSON changed in a way the other side
// cannot read, so such a fleet is listed, marked degraded with that reason, and not commanded. A version that
// cannot be read as a release at all is treated the same way. No fleetctl with another major release exists yet.
//
// Degraded (the owner: "if a node fails it should still be part of the fleet just marked as degraded but not
// offline"): a member that is reached but is behind the fleet's newest release (its upgrade has not finished or
// failed), whose fleetctl does not answer though its machine is connected, or that has a protocol break. Offline is
// only a machine herdr-core cannot reach at all. Standard library only.

/** The release part of a `fleetctl --version` answer (`0.10.3 (68c1eb7 2026-12-18)` -> [0, 10, 3]). */
export function parseRelease(version: string): [number, number, number] | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(version).trim());
  if (m === null) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/** The release before the build (`0.10.3`), or the whole first word when it is not one. */
export function releaseOf(version: string): string {
  return String(version).trim().split(/\s+/)[0] ?? "";
}

/** The build's commit, as `fleetctl --version` names it (`0.10.3 (68c1eb7 2026-12-18)` -> `68c1eb7`). */
export function commitOf(version: string): string | undefined {
  const m = /\(([0-9a-f]{7,40})\b/i.exec(String(version));
  return m === null ? undefined : (m[1] as string).toLowerCase();
}

/** -1, 0 or 1 as release `a` is older than, the same as or newer than `b`; an unreadable one is oldest. */
export function compareRelease(a: string, b: string): number {
  const x = parseRelease(a);
  const y = parseRelease(b);
  if (x === null || y === null) return x === y ? 0 : x === null ? -1 : 1;
  for (let i = 0; i < 3; i++) {
    const d = (x[i] as number) - (y[i] as number);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

/** Whether two `--version` answers are one build: the same release and, when both name one, the same commit. */
export function sameBuild(a: string, b: string): boolean {
  if (releaseOf(a) !== releaseOf(b)) return false;
  const ca = commitOf(a);
  const cb = commitOf(b);
  if (ca === undefined || cb === undefined) return true;
  // One build may name its commit with more letters than another (`68c1eb7` and `68c1eb7b`).
  return ca.startsWith(cb) || cb.startsWith(ca);
}

/**
 * Why a fleet running `theirs` cannot be commanded by a fleetctl running `mine`, or null when it can: the only
 * reason is a protocol break (see the top of this file), never a different minor or patch release.
 */
export function protocolBreak(theirs: string, mine: string): string | null {
  const t = parseRelease(theirs);
  const m = parseRelease(mine);
  if (t === null)
    return `its fleetctl answered "${releaseOf(theirs)}", which is not a release this fleetctl can read`;
  if (m === null) return null;
  if (t[0] !== m[0])
    return `protocol break: it runs fleetctl ${releaseOf(theirs)}, major release ${t[0]}, and this is ${releaseOf(mine)}, major release ${m[0]}; the commands fleets run on each other change between major releases`;
  return null;
}

/** The newest release among these `--version` answers (undefined for none). */
export function newestRelease(versions: string[]): string | undefined {
  let best: string | undefined;
  for (const v of versions)
    if (
      parseRelease(v) !== null &&
      (best === undefined || compareRelease(v, best) > 0)
    )
      best = v;
  return best;
}
