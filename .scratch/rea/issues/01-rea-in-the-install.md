# 01: REA comes with the install

**What to build:**
- `fleetctl install` and `fleetctl upgrade` install upstream's `rea-agents` package at one fixed version recorded in FleetCommand, on the Mac first, then the PC.
- `fleetctl doctor` gains a REA section. It shows the installed version beside the pinned one, and whether REA's MCP server answers, in text and `--json`.
- A REA step that fails names what is missing (Node 22.19+, 24.11+ or 26+, or npm) and never fails the rest of the install or upgrade.
- Moving the pin is a deliberate FleetCommand change. REA's own `rea update` is not used.

**Spec:** `.scratch/rea/spec.md`; decisions in `.scratch/rea/report.md`.

**Blocked by:** None (can start immediately)

**Status:** ready-for-review

- [x] Install and upgrade install `rea-agents` at the pinned version, and say so in plain words when the version moves
- [x] `fleetctl doctor` shows the pinned and installed REA version and whether the MCP server answers; `--json` carries the same
- [x] A missing Node or npm is named, and install and upgrade still finish
- [x] Tested at the `fleetctl` command line with a fake `rea` on PATH; no test needs the real REA or the network
- [ ] Try it: on the Mac, run `fleetctl upgrade`, then `fleetctl doctor`, and see the REA version and "answers"; then do the same on the PC

## Result

Built on branch `fleet/cmd/P9.SS1.SH3.T1`.

- `src/rea.ts` holds the pin (`REA_VERSION = "6.5.0"`), the Node check (22.19+, 24.11+ or 26+), `installRea` and `reaStatus`. REA's own `rea update` is never called.
- `fleetctl install` and `fleetctl upgrade` run the REA step last. It runs `npm install -g rea-agents@6.5.0`, says "moved from X to 6.5.0" in plain words when the version changes, and a failure (Node or npm missing, unsupported Node, npm error) is one line that says "The rest of the install is done"; the exit code is unchanged.
- `fleetctl doctor [path] [--fix] [--json]` gains the REA section: pinned and installed version, "REA MCP server: answers / does not answer / not installed" (from `rea mcp doctor`), and what is missing. `--json` carries a `rea` object. REA lines never change doctor's exit code.
- Tests: `test/rea.test.ts` (14 tests) drive fake `rea`, `node` and `npm` programs on PATH; no real REA or network. `test/doctor.test.ts` adjusted for the extra REA lines.
- Mac proof (Mac Studio, scratch copy in /tmp/rea01, npm prefix in scratch so the machine's global packages were untouched, Node 24.22.3): the REA tests pass there; `install ui` printed "REA: installed 6.5.0"; `doctor` printed "REA: pinned 6.5.0, installed 6.5.0" and "REA MCP server: answers", and `--json` matched.
- PC: Node here is 25.6.0, which REA does not support (it skips 25). `doctor` says so: "Node.js 25.6.0 is not one REA supports (it needs Node 22.19+, 24.11+ or 26+)". REA is therefore not installed on the PC until the owner moves Node to 24.11+ or 26+ (FleetCommand does not install Node).
- Not done: `--fleet <machine>` for the REA section (the ticket does not list it); the ticket's try-it steps on the real PC install were not run here.
