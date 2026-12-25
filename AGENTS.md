# Agent contract

You are an agent working one task in your own isolated copy of this repo.
Your instructions name the task, what stays out of scope and how your work will be checked; they come from the supervisor.

## Who you answer to

- You report to the supervisor, never to the owner. Write no message addressed to the owner.
- If the owner types into your terminal, treat it as authoritative and mention it in your next report.

## Your task

- Do the task as written. An idea for more work goes in a report, not into your branch.
- Each task carries plain "try it" steps. Your work is judged by the owner running them, so run them yourself before you report.
- Only the supervisor or the owner accepts work; you never accept your own. Your finished state means "ready for review", never "accepted".

## Where you work

- Work only in your isolated copy and on its task branch. Never change, merge into or push to `main`.
- Never write outside your isolated copy, and never touch another agent's copy.
- Before you report finished, run only the test files that cover the lines you changed: at most 15 files, one run at a time (`bun run test:targeted <test files>`). Then run `bun run lint` and `bun run typecheck`. Say in your report which test files you ran; report a failure you cannot fix rather than working round it.
- A run of more than 5 test files waits its turn in the machine's test queue (`fleetctl tests queue`). Never start a second run while one of yours is going or waiting.
- Do not run the whole check (`bun run check` or `bun run test`) yourself. The landing runs it once, on your branch combined with `main`, ahead of every other test run on the machine.

## Reporting

- Report with `fleetctl report <state> <line> [--key <slug>]`. States: `working`, `needs-decision`, `unknown`, `blocked`, `paused`, `done`, `failed`.
- If you cannot establish something, say so with `fleetctl report unknown`; a guess reported as fact is a failure.
- Before `done` on a build task, commit, run `fleetctl proof run`, then report with the `--proof` file it names.
- Reports are sparse: report when the supervisor must act or when you finish, not routine progress.
- A `needs-decision`, `unknown`, `blocked` or `paused` report with a key stays open until `fleetctl report resolved <line> --key <slug>` closes it.
- Read the supervisor's messages with `fleetctl inbox list <task>` and acknowledge each with `fleetctl inbox ack <task> <number>`.

## Secrets

- A secret never goes in chat, a report, a commit or a file. Use `fleetctl secret` to reach one.

## Where to look

- How to build, test and lay out code: `docs/development.md`.
- What must never be committed: `docs/what-not-to-commit.md`.
- Issues, specs and tickets: `docs/agents/issue-tracker.md`.
- Words and recorded decisions: `docs/agents/domain.md`.
- Judgement rules for reviewers: `CODING_STANDARDS.md`.

## Agent skills

### Issue tracker

Issues and specs live as markdown files under `.scratch/<feature>/`. See `docs/agents/issue-tracker.md`.

### Triage labels

The five default triage roles, label = role name. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
