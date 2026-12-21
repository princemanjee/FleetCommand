# 11: A template steps down to a cheaper route after proven passes

**Plan Task:** (added when the open decisions are answered)

**Harness and model:** claude-code, sonnet

**Blocked by:** 09

**Status:** needs-triage (D7, recorded as D33: step down by proof is the default; fixed and owner-set routes are options)

**Spec:** .scratch/orchestration-layers/spec.md, section 8

## What to build

Add an optional `routes` list to the template format (`class:model` entries, most capable first). Keep each template's current step and pass count in the plan home's record (`route-ladder.json`). Dispatch uses the current step. After 3 accepted Tasks in a row whose proof passed `proof check` at accept (ticket 09), the step moves down one. A rejected or failed Task moves it up one and resets the count. Rule pack section 8's caps still apply, and a step whose class is at its cap waits rather than skipping. Each template also has a route mode, `step-down` (default), `fixed` or `owner` (D33). `fixed` takes the route from the rank's row of the rule pack section 13 table; `owner` takes the route set with `fleetctl agent template route <slug> <route>`. Neither steps. `fleetctl agent template route <slug> --mode step-down|fixed` switches the mode. `fleetctl agent template show` prints the mode, the ladder, the step and the record of passes and failures.

## Acceptance

- [ ] unit tests: three passes step down, one failure steps up and resets, and the bottom step stays put
- [ ] the brief's "How you are built" block names the route in force and why
- [ ] unit tests: a `fixed` or `owner` template never steps, whatever its record
- [ ] a template with no `routes` behaves exactly as today
- [ ] `bun run check` passes

## Try it

1. Give `test-runner` a ladder of `claude-code:haiku` then `opencode:omniroute/qwen3-coder` in a project copy, record three passing Tasks with the stand-in, and run `fleetctl agent template show test-runner`: the current step is the local model.
2. Record one failure: it is back on Haiku.
3. Run `fleetctl agent template route test-runner claude-code:sonnet`, record three passes, and show it again: the mode is `owner` and the route is still Sonnet.
