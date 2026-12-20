# 09: Agent templates: measure tokens and time with and without a template

**Plan Task:** P23.SS1.SH1.T9

**Harness and model:** claude-code, sonnet

**Blocked by:** 04 (Agent templates: a worker loads only its template's skills and the settings it needs), plan P23.SS1.SH1.T4; 05 (Agent templates: dispatch --agent, the Task agent field, the brief block and the refusals), plan P23.SS1.SH1.T5

**Status:** ready-for-agent

**Spec:** .scratch/agent-templates/spec.md

## What to build

Answer the owner's question "would it save time and tokens" with numbers. Dispatch the same three small scratch Tasks (a test run, a code search, a small fix) twice each: once as today (no template, harness defaults) and once from their templates. Compare tokens, cost and minutes from fleetctl usage and the ledger, and record the table and the reading in the spec's section 1, replacing "no numbers have been measured yet".

## Acceptance

- [ ] a table of tokens, cost and minutes per Task, with and without a template
- [ ] the commands and run ids that produced each number
- [ ] the spec's answer updated with the result, good or bad
- [ ] `bun run check` passes

## Try it

1. Open .scratch/agent-templates/spec.md section 1: the savings answer gives the measured numbers and the run ids.
2. Run fleetctl usage for one of the listed runs: the number matches.
