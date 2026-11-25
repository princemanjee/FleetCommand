# 04: A worker on a REA task

**What to build:**
- **Which workers get REA's tools:** starting a worker on a REA task gives it REA's MCP server, through the worker runtime's own per-session configuration. A worker on an ordinary task never gets it, and the machine-wide agent configuration is not touched.
- **Which worker runs it:** Claude Code on Sonnet by default; Codex on oMLX may be chosen.
- **When starting is refused:** on a machine whose REA is missing or broken, naming what is missing.
- **The brief:** it carries the owner's words verbatim and adds no refusal, filter or caution wording (ADR 0001). It tells the worker to change no code and to write only the findings report at `.scratch/assimilations/<name>/report.md`, with the sections Summary, How it works, Where it lives, Evidence, Confidence, and Suggested follow-up tasks.
- **Finishing:** the task cannot be reported finished until that report exists. A task the model itself declines is reported as declined, in the model's words. Follow-up tasks are never added to the plan automatically.

**Spec:** `.scratch/rea/spec.md`; decisions in `.scratch/rea/report.md`; `docs/adr/0001-no-rails-on-rea-tasks.md`.

**Blocked by:** 01, 03

**Status:** ready-for-review

- [x] A REA task's launch command includes the REA MCP server; an ordinary task's does not
- [x] Sonnet by default; Codex with oMLX when chosen
- [x] Refused, with the reason named, on a machine without a working REA
- [x] The brief has the owner's words verbatim and no refusal wording
- [x] `fleetctl report done` is refused for a REA task with no report
- [x] Tested at the `fleetctl` command line with a fake `rea`
- [ ] Try it: dispatch the example task from ticket 03 on the Mac and see the worker list REA's tools; dispatch an ordinary task and see it has none

## Result

- A REA task's dispatch adds REA's MCP server to that one launch only: Claude Code gets `--mcp-config` (inline JSON), Codex gets `-c mcp_servers.rea.*`. Ordinary tasks and the machine-wide config are untouched. Antigravity cannot be given one and is refused for a REA task.
- Claude Code on Sonnet is the default for a REA task; `--class codex --model <oMLX model>` works.
- A REA task on a machine whose REA is missing or whose MCP server does not answer is refused (`rea_unavailable`) before a berth is taken, with the reasons named.
- The brief carries the task text, program and feature as stored, plus the report path `.scratch/assimilations/<task id>/report.md`, the six sections and "change no code". No refusal wording.
- `fleetctl report done` is refused for a REA task until some `.scratch/assimilations/<name>/report.md` exists in the berth. `report failed` is unchanged, so a declined task is reported in the model's words.
- Assumption to check on the Mac: the REA MCP server is started as `rea mcp` (only `rea mcp doctor` is seen in this repo's tests). Change `REA_MCP_SERVER` in `src/rea.ts` if it differs.
- Tests: `test/rea-worker.test.ts` (fake `rea`); lint, format, typecheck and the brief, report, rea, rea-task, dispatch tests pass. The Mac try-it step is not run.
