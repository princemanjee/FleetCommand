# 02: Analysis programs

**What to build:**
- One table lists the outside programs REA can use. Each entry is marked free or paid and says how to detect the program on macOS and Windows.
- Install and upgrade install the free ones (Ghidra with the JDK it needs, Frida, JADX), through Homebrew on the Mac and winget on the PC.
- The paid ones (Hopper, IDA, JEB) are only named. FleetCommand never buys, subscribes to or installs a paid program.
- `fleetctl doctor`'s REA section lists every program as present or missing, and free or paid.
- `fleetctl --fleet <machine> doctor` reads the other machine's REA state across the link.

**Spec:** `.scratch/rea/spec.md`; decisions in `.scratch/rea/report.md`.

**Blocked by:** 01

**Status:** ready-for-review

- [x] The table is the single source both doctor and, later, "New Assimilation" read
- [x] Free programs are installed; a failed one is named and the install still finishes
- [x] No code path installs or buys a paid program
- [x] doctor lists each program as present or missing and as free or paid, here and across the link
- [x] Tested with fake programs on PATH and a fake package manager
- [ ] Try it: `fleetctl doctor` on the Mac lists Ghidra, Frida and JADX as present and names any paid ones missing; `fleetctl --fleet prince-desktop doctor` shows the PC's list

## Result

- `src/rea-programs.ts` holds the one table: Ghidra, JDK, Frida, JADX (free) and Hopper, IDA, JEB (paid), each with how to detect it on macOS and Windows. Doctor and install read it; so will "New Assimilation".
- Install and upgrade install the missing free ones (Homebrew on the Mac, winget on the PC, `pip install --user frida-tools` for Frida). A failed one is named and the rest still go. Paid ones have no install step at all.
- Windows gap: winget has no Ghidra package, so on the PC Ghidra is named as "not installed" with where to get it (ghidra-sre.org); JADX and the JDK install through winget.
- `fleetctl doctor` (text and `--json`) lists every program as present or missing and free or paid. `--fleet <machine> doctor` already runs doctor on the other machine, so it shows that machine's list once its fleetctl has this change.
- Tested with fake programs and a fake package manager on PATH: `bun test test/rea-programs.test.ts test/rea.test.ts test/doctor.test.ts` passes (39 tests). Lint, format check and typecheck are clean (lint's 46 warnings pre-date this).
- Not run: the real Homebrew/winget installs and the "try it" steps on the real Mac and PC.
