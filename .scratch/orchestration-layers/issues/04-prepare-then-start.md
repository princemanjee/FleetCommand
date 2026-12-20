# 04: The orchestrator prepares a Task; the Director starts only prepared Tasks

**Plan Task:** (added when D1 to D9 are answered)

**Harness and model:** claude-code, opus

**Blocked by:** 03

**Status:** needs-info (draft, waiting on decisions P10.SS1.SH1.T214.D1 to D9; on D4's recommended option; S2 is settled)

**Spec:** .scratch/orchestration-layers/spec.md, section 4

## What to build

Add `fleetctl task prepare <task> --agent <slug> [--model M] [--target "<text>"]... [--read <path>]... --try "<step>"...`, which sets the Task's template, model, Targets, read list and try-it steps, and marks it `prepared`. The Director (`src/director.ts`) starts only prepared Tasks. A ready Task left unprepared for longer than `prepare_wait_minutes` (charter, default 10) wakes its orchestrator once. The brief gains a "Read first" block and lists the try-it steps under "Done means". S2: `src/agent-suggest.ts` stops falling back silently to `builder` for grill, spec, research, review and docs Tasks.

## Acceptance

- [ ] the Director's pass skips a ready Task that is not prepared, and records why in the supervisor log
- [ ] the wake for an unprepared Task fires once, not on every pass
- [ ] `fleetctl brief render --task <id>` shows "Read first" and the try-it steps
- [ ] a Task titled "Grill ... then spec and tickets" is not suggested `builder`
- [ ] `bun run check` passes

## Try it

1. Add a Task and run `fleetctl director plan`: the Task is listed as "waiting to be prepared".
2. Run `fleetctl task prepare <task> --agent builder --try "bun test"`, then `fleetctl director plan` again: the Task would start.
3. Run `fleetctl brief render --task <task>`: "Read first" and the try-it steps are there.
