# 02: Analysis programs

**What to build:**
- One table lists the outside programs REA can use. Each entry is marked free or paid and says how to detect the program on macOS and Windows.
- Install and upgrade install the free ones (Ghidra with the JDK it needs, Frida, JADX), through Homebrew on the Mac and winget on the PC.
- The paid ones (Hopper, IDA, JEB) are only named. FleetCommand never buys, subscribes to or installs a paid program.
- `fleetctl doctor`'s REA section lists every program as present or missing, and free or paid.
- `fleetctl --fleet <machine> doctor` reads the other machine's REA state across the link.

**Spec:** `.scratch/rea/spec.md`; decisions in `.scratch/rea/report.md`.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] The table is the single source both doctor and, later, "New Assimilation" read
- [ ] Free programs are installed; a failed one is named and the install still finishes
- [ ] No code path installs or buys a paid program
- [ ] doctor lists each program as present or missing and as free or paid, here and across the link
- [ ] Tested with fake programs on PATH and a fake package manager
- [ ] Try it: `fleetctl doctor` on the Mac lists Ghidra, Frida and JADX as present and names any paid ones missing; `fleetctl --fleet prince-desktop doctor` shows the PC's list
