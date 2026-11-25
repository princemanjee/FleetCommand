# 37: Decisions carry options with a recommendation and a reason

**What to build:** The owner's words (2026-11-25): "agents give 2 to 4 options, each with a recommendation and a reason; a cheap model suggests options for decisions that have none; a drop-down, with check boxes for multi-select decisions; a write-my-own box on every decision." Three parts share one shape; this is part a, the data and the agent side.

The shape: each decision carries `options` as `[{text, recommended, reason}]` (2 to 4, at least one recommended, each with a reason), `multi` (true when the answer may pick several), and an answer of the chosen option texts plus optional own words.

- `fleetctl hold <task> --prompt <q> --option <text> --reason <why> ... --recommend <number|text> [--multi]` and `fleetctl report needs-decision <q> --key <slug> --option ... --reason ... --recommend ... [--multi]` take 2 to 4 options, each with a reason, and refuse fewer, more, an option with no reason, or none recommended, in plain words. The check is for agents' decisions, not REA tasks.
- `fleetctl answer` records the chosen option texts (`chosen`) and the owner's own words (`own`); several `--option` only on a `--multi` decision.
- `fleetctl bearings --json` shows each hold's `choices` (the shape above) and `multi`, beside the existing `options` (texts) and `recommendation`.
- Decisions made before this shape (plain option texts) still read, the first option counted as recommended.
- The Commander's brief tells agents to report decisions this way.

Parts b (a cheap model suggests options for decisions that have none) and c (the drop-down, check boxes and write-my-own box on the Decisions screen) build on this shape.

**Blocked by:** None

**Status:** ready-for-agent

- [x] hold and report needs-decision refuse fewer than 2 or more than 4 options, an option with no reason, and none recommended
- [x] `--multi` is stored; an answer records chosen options and own words
- [x] a single-select decision refuses two chosen options
- [x] an old decision with plain option texts still reads and answers
- [x] the brief names the new way

## Try it (the owner runs these)

1. `fleetctl hold <task> --prompt "Which?" --option A --option B` is refused with a plain message about options and reasons.
2. Add `--reason "why A" --reason "why B" --recommend 1` and it is held; `fleetctl bearings --json` shows both options with their flags and reasons.
3. `fleetctl answer <id> --option 1 --words "but go slowly"` records the chosen option and your own words.

## Result (agent)

- Built in `src/decision-options.ts`, `src/hold.ts`, `src/report.ts`, `src/cli.ts`, `src/plan-store.ts`; tested in `test/decision-options.test.ts`.
- The older hold form (plain `--option` with one `--reasons`) is still accepted, because FleetView's plan-blocked question uses it; part c should replace that and the form can then go.
- A `needs-decision` report is stored on the ledger record as `data.options` and `data.multi`; nothing reads it yet (part c).
