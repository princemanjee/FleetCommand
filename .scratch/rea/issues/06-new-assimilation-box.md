# 06: "New Assimilation" box

**What to build:**
- Clicking the Borg sector opens "New Assimilation". It asks:
  - what to understand;
  - which program;
  - which machine, offering only fleet machines, each with its REA state from doctor;
  - which project, offering fleet projects, or none for the REA project.
- Submitting makes the REA task through the same path as `fleetctl task add --kind rea`, and has the First Mate start the worker.
- There is no confirmation step and no refusal check (ADR 0001).

**Spec:** `.scratch/rea/spec.md`; decisions in `.scratch/rea/report.md`.

**Blocked by:** 02, 04, 05

**Status:** ready-for-review

- [x] The box offers only fleet machines and projects, with each machine's REA state shown
- [x] Submitting creates the REA task and starts its worker
- [x] The new cube appears lit in the Borg sector
- [x] Tested through the screen readout
- [ ] Try it: click the Borg sector, fill the box for a program on the Mac, submit, and watch the cube light up
