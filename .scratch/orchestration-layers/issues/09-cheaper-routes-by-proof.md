# 09: A template steps down to a cheaper route after proven passes

**Plan Task:** (added when D1 to D9 are answered)

**Harness and model:** claude-code, sonnet

**Blocked by:** 07

**Status:** needs-info (draft, waiting on decisions P10.SS1.SH1.T214.D1 to D9; on D7's recommended option)

**Spec:** .scratch/orchestration-layers/spec.md, section 8

## What to build

Add an optional `routes` list to the template format (`class:model` entries, most capable first) and keep each template's current step and pass count in the plan home's record (`route-ladder.json`). Dispatch uses the current step. After 3 accepted Tasks in a row whose proof passed `proof check` at accept (ticket 07), the step moves down one. A rejected or failed Task moves it up one and resets the count. Rule pack section 8's caps still apply, and a step whose class is at its cap waits rather than skipping. `fleetctl agent template show` prints the ladder, the step and the record of passes and failures.

## Acceptance

- [ ] unit tests: three passes step down, one failure steps up and resets, and the bottom step stays put
- [ ] dispatch's brief "How you are built" names the route in force and why
- [ ] a template with no `routes` behaves exactly as today
- [ ] `bun run check` passes

## Try it

1. Give `test-runner` a ladder of `claude-code:haiku` then `opencode:omniroute/qwen3-coder` in a project copy, record three passing Tasks with the stand-in, and run `fleetctl agent template show test-runner`: the current step is the local model.
2. Record one failure: it is back on Haiku.
