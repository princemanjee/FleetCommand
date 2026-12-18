# Proof: agent program versions aligned across Sectors (P17.SS3.SH1.T1)

Run on the PC (prince-desktop), 18 Dec 2026, from the berth `.fleet/spacedock/cmd-P17.SS3.SH1.T1`, with `bun src/cli.ts` (the branch's build, not the installed fleetctl).

## 1. Version table per Sector, drift flagged (read only)

`bun src/cli.ts doctor --fleet all` read all ten Sectors in 18.7 s and exited 1 (drift present). Abridged:

```
agent program versions on every Sector, compared with the Mac (macstudios-mac-studio)
local (Windows)
  claude-code, perplexity  claude    2.1.352
  codex                    codex     0.172.0
  antigravity              agy       1.6.0
  opencode                 opencode  1.19.6            DRIFT: behind the Mac's 2.4.3
  gemini                   gemini    0.71.1            DRIFT: ahead of the Mac's 0.70.0
macstudios-mac-studio (macOS) — the Mac
  claude-code, perplexity  claude    2.1.352
  codex                    codex     0.172.0
  antigravity              agy       1.6.0
  opencode                 opencode  2.4.3
  gemini                   gemini    0.70.0
rog (Windows)
  claude-code, perplexity  claude    2.1.334           DRIFT: behind the Mac's 2.1.352
  codex                    codex     0.173.0           DRIFT: ahead of the Mac's 0.172.0
  antigravity              agy       1.5.23            DRIFT: behind the Mac's 1.6.0
  opencode                 opencode  1.19.6            DRIFT: behind the Mac's 2.4.3
  gemini                   gemini    not installed     (the Mac has 0.70.0)
fc-arch (Linux, through macstudios-mac-studio)
  claude-code, perplexity  claude    2.1.337           DRIFT: behind the Mac's 2.1.352
  ...
drift: 28 programs on 9 Sectors differ from the Mac; fleetctl doctor --fleet all --align upgrades the 16 behind it
```

The six Linux containers were read through the Mac (`fleetctl exec --on <container>` there); fc-kali, still on fleetctl 0.10.2, was read too, since nothing needs the remote fleetctl to be new.

## 2. `--align --dry-run`

```
would align rog: claude 2.1.334 -> 2.1.352 with: claude install 2.1.352
not aligned rog: agy 1.5.23 -> 1.6.0: agy update installs only its newest version, not a set one; upgrade it by hand
not aligned local: opencode 1.19.6 -> 2.4.3: OpenCode 2 is a new line that replaces OpenCode 1 (not on npm); move to it by hand with opencode upgrade --major
would align fc-arch: claude 2.1.337 -> 2.1.352 with: claude install 2.1.352
...
```

## 3. A failed align is reported as failed

The first live try was the PC's own OpenCode, the only program on the PC behind the Mac:
`bun src/cli.ts doctor --fleet all --align --sector local --class opencode` exited 1 with

```
failed to align local: opencode 1.19.6 -> 2.4.3 (npm install -g opencode-ai@2.4.3): exited 1: ...
```

npm's log: `ETARGET No matching version found for opencode-ai@2.4.3`. npm's `opencode-ai` stops at 1.19.6 (`npm view opencode-ai dist-tags.latest` = 1.19.6); OpenCode 2 is installed by its own installer and `opencode upgrade --major` "upgrade[s] to OpenCode 2 and remove[s] OpenCode 1". Nothing changed on the PC. `--align` now refuses that move (a change of line, not a version alignment) and shows npm's own error lines when an install fails.

## 4. `--align` brings one drifted program to the Mac's version

Not yet run: the live upgrade (`doctor --fleet all --align --sector rog --class claude-code`, ROG's Claude Code 2.1.334 to the Mac's 2.1.352 with `claude install 2.1.352`, run from the PC) was refused by this session's permission check and waits for the owner's allowance. The PC itself has no program behind the Mac that `--align` may move (its OpenCode needs the 1-to-2 migration above).

## Check

`bun test test/fleet-versions.test.ts`: 20 pass. `bun run check` on commit 0ed6af3: exit 0, 3746 pass, 59 skip, 0 fail. (An earlier run had 1 fail: the test guard saw the live fleet write `quota-holds.json` in the real fleet home during the run; no file of this Task is in that group, and the rerun passed.)
