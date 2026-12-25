# 03: Every orchestrator level starts from a six-field template

**Plan Task:** P28.SS2.SH1.T1

**Harness and model:** claude-code, sonnet

**Blocked by:** 01

**Status:** needs-triage (built on D31 and S1; waits for the owner's go)

**Spec:** .scratch/orchestration-layers/spec.md, section 2

## What to build

Add built-in templates `orchestrator`, `machine` (the First Mate of a machine), `admiral` and `commodore` beside `captain`, with the ranks of ticket 01 and the models and efforts of spec section 2 (Opus and high for levels 1 to 6; corrected 25 Dec 2026 in review, rule pack section 13 wins over the first draft's Sonnet and medium for 5 and 6). `fleetctl orchestrator start`, `fleetctl hq`, `fleetctl admiral start`, `fleetctl commodore start` (ticket 04) and `fleetctl captain start` load their template (the project's copy wins), launch with its class, model, effort, skills and tools, and put the "How you are built" block in the brief (`builtBlockLines`, `src/dispatch-template.ts`). The template check refuses an orchestrator-level template that allows Edit or Write.

## Acceptance

- [ ] `fleetctl agent template list` shows a template for every level from Orchestrator to Captain
- [ ] each orchestrator's brief has a "How you are built" block naming its template
- [ ] `--class` and `--model` on a start change one run only, as dispatch does
- [ ] an orchestrator-level template allowing Edit is refused by `fleetctl agent template check`
- [ ] `bun run check` passes

## Try it

1. Run `fleetctl agent template show commodore`: six fields, Opus, high effort, no Edit (corrected in review, as above).
2. Start a Captain against a test core with `--headless` and read its brief: it names the template, model and effort.
