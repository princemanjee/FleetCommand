# 11: Show a Task's skills in FleetView and prove built-ins on every machine

**Epic:** More agent programs, their token counts, status and skills. **Feature:** Built-in skills (review #31). **Sprint:** Built-in skills.

**Plan Task:** P20.SS4.SH1.T2

**What to build:** The plan detail and Task panel show the Task's skills and where each came from (built-in or the owner's library). Proof: a dispatch naming a built-in on the Mac, the PC and the ROG.

**Priority:** urgent

**Blocked by:** 10 (Write the chosen built-in skills and ship them with fleetctl)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec-remaining.md

- [ ] The Task panel lists skills with their source
- [ ] Proof notes for the Mac, PC and ROG
- [ ] `bun run check` passes

## Try it

1. Open a Task with skills in FleetView's Task panel and read the skills and their source

## Migration

- Moves: nothing. Kept: plan show's skills line. Retired: nothing. Old records: Tasks that already name skills show them at once.

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P20.SS4.SH1.T2.TG1 | Plan detail and Task panel show skills and their source | Mac · Antigravity · Gemini Hydrogen |
| P20.SS4.SH1.T2.TG2 | Proof on the Mac, PC and ROG; proof notes | PC · Claude Code · Haiku |

## Proof notes (2026-12-19)

Finding: the installed 0.10.3 `fleetctl` on the ROG had no `skills/` folder beside it (upgrade copies only the executable), so a Task naming a built-in was refused `missing_skill`. Decision D1 (First Mate): embed the built-ins in the binary. `src/skills-embedded.ts` (made by `bun scripts/embed-skills.ts`, kept in step with `skills/` by a test) holds them; a binary with no `skills/` beside it writes them to `<fleet home>/builtin-skills` and searches that last.

Proof, a compiled binary of this branch with no `skills/` beside it, a Task naming `decisions` and `risky-changes`:

- **ROG** (this machine): `fleetctl lint skills --task <id>` (the resolution a dispatch makes) printed `skill ok` for both, from `builtin-skills`; `fleetctl skills where decisions risky-changes nonesuch` said built-in, built-in, missing.
- **PC** (prince-desktop, over ssh): the same binary, `skills where` said built-in, built-in, missing.
- **Mac**: not run (the supervisor named the ROG and the PC; the binary built here is Windows-only). It takes the same code path once the release is installed there.
- Not done: a full agent dispatch (it would start a paid agent); the skill resolution was run, not the copy into a Berth, which `test/skills-in-berths.test.ts` covers.
