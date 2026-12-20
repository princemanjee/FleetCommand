# 02: Every orchestrator rank starts from a six-field template

**Plan Task:** (added when D1 to D9 are answered)

**Harness and model:** claude-code, sonnet

**Blocked by:** 01

**Status:** needs-info (draft, waiting on decisions P10.SS1.SH1.T214.D1 to D9; S1 is settled, but its shape depends on D1 and D3)

**Spec:** .scratch/orchestration-layers/spec.md, section 2

## What to build

Add built-in templates `first-mate` and `admiral` (rank `first-mate` and `admiral`) beside `captain`. `fleetctl captain start` and `fleetctl admiral start` load their template (the project's copy wins, as for Commanders), launch with its class, model, effort, skills and tools, and put the "How you are built" block in the brief (`builtBlockLines` in `src/dispatch-template.ts`). `fleetctl hq` does the same for the First Mate. The template check refuses an orchestrator template that allows Edit or Write.

## Acceptance

- [ ] `fleetctl agent template list` shows `first-mate`, `admiral` and `captain`, with their ranks
- [ ] a Captain's brief has a "How you are built" block naming the `captain` template
- [ ] `--class` and `--model` on `captain start` change one run only, as dispatch does
- [ ] an orchestrator template allowing Edit is refused by `fleetctl agent template check`
- [ ] `bun run check` passes

## Try it

1. Run `fleetctl agent template show admiral`: six fields, effort high.
2. Run `fleetctl captain start <a sprint> --headless` against a test core, then read the brief: it names the template, model and effort.
