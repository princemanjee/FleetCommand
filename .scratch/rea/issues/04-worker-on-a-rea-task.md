# 04: A worker on a REA task

**What to build:**
- **Which workers get REA's tools:** starting a worker on a REA task gives it REA's MCP server, through the worker runtime's own per-session configuration. A worker on an ordinary task never gets it, and the machine-wide agent configuration is not touched.
- **Which worker runs it:** Claude Code on Sonnet by default; Codex on oMLX may be chosen.
- **When starting is refused:** on a machine whose REA is missing or broken, naming what is missing.
- **The brief:** it carries the owner's words verbatim and adds no refusal, filter or caution wording (ADR 0001). It tells the worker to change no code and to write only the findings report at `.scratch/assimilations/<name>/report.md`, with the sections Summary, How it works, Where it lives, Evidence, Confidence, and Suggested follow-up tasks.
- **Finishing:** the task cannot be reported finished until that report exists. A task the model itself declines is reported as declined, in the model's words. Follow-up tasks are never added to the plan automatically.

**Spec:** `.scratch/rea/spec.md`; decisions in `.scratch/rea/report.md`; `docs/adr/0001-no-rails-on-rea-tasks.md`.

**Blocked by:** 01, 03

**Status:** ready-for-agent

- [ ] A REA task's launch command includes the REA MCP server; an ordinary task's does not
- [ ] Sonnet by default; Codex with oMLX when chosen
- [ ] Refused, with the reason named, on a machine without a working REA
- [ ] The brief has the owner's words verbatim and no refusal wording
- [ ] `fleetctl report done` is refused for a REA task with no report
- [ ] Tested at the `fleetctl` command line with a fake `rea`
- [ ] Try it: dispatch the example task from ticket 03 on the Mac and see the worker list REA's tools; dispatch an ordinary task and see it has none
