// Which kind of desktop each Linux container has (task P2.SS1.SH1.T69; owner's decision, 6 Dec):
//   window  FleetCommand only: the FleetCommand window on a plain desktop (the default)
//   full    a full desktop: Xfce with Firefox, a file manager and an editor, over xrdp with clipboard,
//           sound, window resizing, file transfer through Guacamole and a home that survives a
//           rebuild (Rocky has no Xfce or X server: Weston with the programs in it; Arch has no
//           xrdp in its repositories: Xfce over VNC, without sound or file transfer)
// Kali is always full (alwaysFull in CONTAINERS), whatever the file says.
// The choice is kept in the fleet home's linux/desktops.json, set with
// `bun run linux:containers -- --desktop <name>=<window|full>`, read by linux:containers (it builds
// the image with DESKTOP=<mode> and keeps the home in a volume) and linux:desktops (it connects the
// way that desktop is served).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CONTAINERS, type Container } from "./linux-containers.ts";

export type Mode = "window" | "full";
export type Modes = Record<string, Mode>;

export function modesFile(state: string): string {
  return join(state, "desktops.json");
}

/** The kept choices; a container not in it is "window". */
export function readModes(state: string): Modes {
  const f = modesFile(state);
  if (!existsSync(f)) return {};
  try {
    const raw = JSON.parse(readFileSync(f, "utf8")) as Record<string, string>;
    const out: Modes = {};
    for (const c of CONTAINERS)
      if (raw[c.name] === "full") out[c.name] = "full";
    return out;
  } catch {
    return {};
  }
}

export function writeModes(state: string, modes: Modes): void {
  writeFileSync(modesFile(state), `${JSON.stringify(modes, null, 2)}\n`);
}

export function modeOf(modes: Modes, c: Container): Mode {
  return c.alwaysFull || modes[c.name] === "full" ? "full" : "window";
}

/** `ubuntu=full` or `debian=window`: the container and its mode; throws on anything else. */
export function parseDesktopFlag(v: string | undefined): [string, Mode] {
  const m = /^([a-z0-9-]+)=(window|full)$/.exec(v ?? "");
  if (!m || !CONTAINERS.some((c) => c.name === m[1]))
    throw new Error(
      `--desktop takes <name>=<window|full>, the name one of ${CONTAINERS.map((c) => c.name).join(", ")}`,
    );
  if (
    m[2] === "window" &&
    CONTAINERS.some((c) => c.name === m[1] && c.alwaysFull)
  )
    throw new Error(`--desktop: ${m[1]} is always the full desktop`);
  return [m[1] as string, m[2] as Mode];
}

/**
 * The compose file that builds the full ones with DESKTOP=full and keeps their home in a volume
 * (so Firefox's profile, files and Xfce settings survive a rebuild), or null when none is full.
 */
export function overrideYaml(modes: Modes): string | null {
  const full = CONTAINERS.filter((c) => modeOf(modes, c) === "full");
  if (full.length === 0) return null;
  const services = full
    .map(
      (c) =>
        `  ${c.name}:\n    build:\n      args:\n        DESKTOP: full\n    volumes:\n      - fc-${c.name}-home:/home/fleet`,
    )
    .join("\n");
  const volumes = full
    .map((c) => `  fc-${c.name}-home:\n    name: fc-${c.name}-home`)
    .join("\n");
  return `# Written by bun run linux:containers (scripts/linux-desktop-mode.ts); written again at each run.\nservices:\n${services}\nvolumes:\n${volumes}\n`;
}

/** How a container's desktop is served: the protocol and port Guacamole connects to. */
export function connectionOf(
  c: Container,
  mode: Mode,
): { protocol: "vnc" | "rdp"; port: number; xrdp: boolean } {
  if (c.name === "rocky") return { protocol: "rdp", port: 3389, xrdp: false };
  if (mode === "full" && c.name !== "arch")
    return { protocol: "rdp", port: 3389, xrdp: true };
  return { protocol: "vnc", port: 5900, xrdp: false };
}
