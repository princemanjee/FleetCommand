# 01: REA comes with the install

**What to build:**
- `fleetctl install` and `fleetctl upgrade` install upstream's `rea-agents` package at one fixed version recorded in FleetCommand, on the Mac first, then the PC.
- `fleetctl doctor` gains a REA section. It shows the installed version beside the pinned one, and whether REA's MCP server answers, in text and `--json`.
- A REA step that fails names what is missing (Node 22.19+, 24.11+ or 26+, or npm) and never fails the rest of the install or upgrade.
- Moving the pin is a deliberate FleetCommand change. REA's own `rea update` is not used.

**Spec:** `.scratch/rea/spec.md`; decisions in `.scratch/rea/report.md`.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Install and upgrade install `rea-agents` at the pinned version, and say so in plain words when the version moves
- [ ] `fleetctl doctor` shows the pinned and installed REA version and whether the MCP server answers; `--json` carries the same
- [ ] A missing Node or npm is named, and install and upgrade still finish
- [ ] Tested at the `fleetctl` command line with a fake `rea` on PATH; no test needs the real REA or the network
- [ ] Try it: on the Mac, run `fleetctl upgrade`, then `fleetctl doctor`, and see the REA version and "answers"; then do the same on the PC
