# 18: Workflow script runner in a deterministic sandbox

**Epic:** Conversations, questions, the board and workflows. **Feature:** Workflows (review #14). **Sprint:** Workflows.

**Plan Task:** P21.SS4.SH1.T1

**What to build:** A runner for scripts that start with export const meta = { name, description, phases } and call agent, parallel, pipeline, phase, log and budget, in a WebAssembly build of QuickJS with no clock, random or eval, a step deadline and a size cap. The call key chains the previous key, the prompt, class, model and schema, so a rerun reuses calls whose key matches up to the first that does not. Tested with a fake agent function.

**Priority:** high

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec-remaining.md

- [x] A script with parallel and pipeline runs against the fake agent in the right order
- [x] A rerun after a stop replays the finished calls and runs only the rest
- [x] Date, Math.random and eval are not available to a script
- [x] A failed call becomes null in parallel and pipeline
- [x] `bun run check` passes (19 Dec 2026 on the PC: 4414 pass, 60 skip, 0 fail)

## QuickJS package (work item TG1)

Chosen: `quickjs-emscripten-core` 0.32.0 with the `@jitl/quickjs-singlefile-mjs-release-sync` 0.32.0 build, both pinned. Checked against the current docs (Context7, `/justjake/quickjs-emscripten`) and a probe run under Bun 1.4.2 on the PC.

- `runtime.newContext({ intrinsics: { ...DefaultIntrinsics, Date: false } })` leaves `Date` out. The `Eval` intrinsic stays on, because the host's own `evalCode` needs it; the script's `eval`, `Function` and every function kind's constructor are taken away by a prelude instead.
- `runtime.setInterruptHandler`, `setMemoryLimit` and `setMaxStackSize` give the step deadline and the memory and stack caps.
- `context.newPromise()` with `runtime.executePendingJobs()` lets the sync build await host calls, so the asyncify build is not needed.
- The single-file build has the WebAssembly inside its JavaScript, so `bun build --compile` carries it and no `.wasm` file must sit beside fleetctl. The other builds load a `.wasm` file by path.

## Try it

1. bun test test/workflow-sandbox.test.ts
2. Run the sample script twice against the fake agent and see the second run replay every call

## Migration

- Moves: nothing. Kept: everything. Retired: nothing. Old records: none.

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P21.SS4.SH1.T1.TG1 | Pick the QuickJS WebAssembly package and check its current interface (Context7 or its docs); write the choice into the ticket | Mac · Claude Code · Sonnet |
| P21.SS4.SH1.T1.TG2 | Sandbox, script API and call-key chain with replay; tests with a fake agent | Mac · Claude Code · Opus |
| P21.SS4.SH1.T1.TG3 | Schema checking of call results with repair attempts; tests | Mac · Claude Code · Sonnet |
