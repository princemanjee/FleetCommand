# Spec: work kicks off and is managed layer by layer

Task: P10.SS1.SH1.T214. This spec is a plan only; nothing in it is built yet.
Evidence: `gap-report.md`. Questions and answers: `grilling.md` (decisions P10.SS1.SH1.T214.D1 to D9). Picture: `layers-today-vs-vision.svg`. Tickets: `issues/`.

**Status: draft.** It was written on 20 Dec 2026 while D1 to D9 were still open, and it assumes the recommended option of each one. When an answer differs, the sections and tickets marked with that decision are rewritten before any ticket goes into the plan. No ticket is added to the plan until all nine are answered.

## 1. What the owner gets

The owner gives an ask in plain words: a need, a spec or a wish list. FleetCommand then:

1. **Sizes the ask.** A bug or a one-Task ask becomes a Task. Anything bigger becomes a Planet with an intake Ship that grills, writes the spec and writes the tickets, then waits for the owner's go.
2. **Puts a judging agent on a layer only where the work is big enough.** A Captain stands for a big Ship, an Admiral for a Planet with more than one Space Station in flight. Otherwise the First Mate holds that layer itself.
3. **Prepares each Task before it starts.** The orchestrator above a Task sets its template, model, Targets, try-it steps and the files to read. The Director, which is code and costs no tokens, starts only prepared Tasks and places them on machines within the caps.
4. **Answers decisions where the context is.** A decision climbs one rank at a time. Each rank answers what is in its scope, and the owner's own list always reaches the owner.
5. **Refuses to guess.** An agent can report `unknown`. A `done` report must carry the try-it commands that were run and their output, and the check runs them again.
6. **Gets cheaper on repeated work.** After three Tasks of one kind, an orchestrator drafts a narrow template and proves it on one item. A template steps down to a cheaper route after three passes in a row, and goes back up on one failure.
7. **Gives each agent only the rules of its rank,** as a generated rule card in the brief.

The owner talks to one agent, the First Mate, for the whole mesh (D1).

## 2. The chain after this spec (D1, D3)

| Rank | Stands when | Built from | Holds | Reports to |
|---|---|---|---|---|
| Fleet Admiral | always (the owner) | | everything | nobody |
| First Mate | always: one for the mesh, using the Director as its engine | `first-mate` template | the fleet: spacedocks, Planets, Admirals, and every layer with no orchestrator of its own | the owner |
| Admiral | a Planet with 2 or more Space Stations that are not done and have a Task in flight | `admiral` template | `scopedContext` of the Planet | the First Mate |
| Captain | a Ship with `ship.big_task_threshold` or more open Tasks (charter, default 3) | `captain` template | `scopedContext` of the Ship | its Admiral, or the First Mate when there is none |
| Commander | one per started Task | the Task's template | its Task and Targets | its Captain, or the next orchestrator up |
| Fighter (Lieutenant) | when a Commander starts one | a Lieutenant template | its Target | its Commander |

- The Orchestrator rank is removed: `src/chain.ts`, `src/orchestrator*.ts`, `fleetctl orchestrator`, `GLOSSARY.md`, D18's entry (marked "changed by") and the supervisor contract. Each machine keeps its watcher and its Director pass. Only the First Mate's own machine runs the First Mate (D1).
- "Stands when" is checked by code in the watcher, at no token cost. The First Mate is woken to start, or to stop, an orchestrator when the rule changes for a Planet or a Ship.
- Every rank that stands as an agent starts from a template with the six fields of rule pack section 13. New built-in templates `first-mate` and `admiral` are added, and `captain.toml` is used by `fleetctl captain start` (S1).

## 3. Intake (D2)

- `fleetctl ask "<the ask>" [--project <name>]`, and the same from FleetView's ask box, records the ask exactly as given and sizes it.
- **Sizing** is a short call on the First Mate's cheap route, with no tools. It answers `task` or `planet`, with a one-line reason. The First Mate may overrule it with `--as task|planet`. A bug report (`fleetctl bug add`) is always `task`.
- **`task`:** a Task in the Ad hoc Ship (or the Bugs Ship for a bug), as today.
- **`planet`:** a new Planet titled from the ask, with Ship 1 "Intake", which holds one grill, spec and tickets Task (the Assimilation grill brief, `grillStages()` in `src/brief.ts`, without Scans). Each ticket becomes a Task under a Space Station and Ship that the spec names, with at most 5 Space Stations per Planet. The build Ships stay held until the owner's go, the same hold as Assimilation's Build.
- The ask text and the sizing reason are kept on the Planet or Task, so the Ship's Log shows why it was sized that way.

## 4. Prepare, then start (D4, S2)

- A Task gets a `prepared` mark. It is set by `fleetctl task prepare <task> --agent <slug> [--model M] [--target "<text>"]... [--read <path>]... --try "<step>"...`, run by the orchestrator above the Task (the Captain, otherwise the First Mate).
- The Director starts only Tasks that are ready, unblocked, unassigned **and prepared**. A Task that is not prepared and has been ready for longer than `prepare_wait_minutes` (default 10) wakes its orchestrator once.
- The brief gains a "Read first" block listing the `--read` paths, and puts the try-it steps under "Done means".
- **S2:** `agent-suggest` no longer falls back silently to `builder` when the title or description says grill, spec, research, review or docs. It picks the matching template, or leaves the Task unprepared, which wakes the orchestrator.

## 5. Decisions climb one rank at a time (D5)

- A `needs-decision` report goes to the nearest standing orchestrator above the reporter: the Captain, else the Admiral, else the First Mate. It is held as today, with a new field `with: <rank>`.
- That rank answers with `fleetctl answer <id> --by captain|admiral|first-mate` when the decision is inside its scope, or passes it up with `fleetctl hold up <id> "<why>"`.
- **These always go straight to the owner** (rule pack D9), and only the owner's Decisions page can answer them: taste (look, wording, product direction), money, job application submissions, destructive or irreversible steps, and anything outside the ask. A decision carries its category, and `--by` refuses a rank that may not answer it.
- The Decisions page shows who holds each decision. Its default filter is "waiting on me".

## 6. "I don't know" (D8)

- `fleetctl report unknown "<what could not be established>" --key <slug>` holds a decision with the options "look further with <named step>", "stop here" and "ask the owner". It closes like a `needs-decision`.
- `fleetctl report done "<line>" --proof <file>`. The proof file lists each try-it step with the command that was run and its output, and is written by `fleetctl proof run`, which runs the Task's try-it commands and records them. `report done` without proof is refused for a build Task.
- Before it accepts, `fleetctl task accept` runs the proof's commands again in the Berth and compares the exit codes. A mismatch refuses the accept and rejects the Task, showing both outputs. `fleetctl proof check <task>` runs the same comparison on its own.
- Every brief carries the line: "If you cannot establish something, say so with `fleetctl report unknown`; a guess reported as fact is a failure."

## 7. Specialized agents from repeated work (D6)

- The watcher counts accepted Tasks by kind: the template they used, plus the top words of their titles, the same word match as `agent-suggest`. When three Tasks of one kind were done by a general template (`builder`), it wakes the orchestrator with a proposal.
- The orchestrator runs `fleetctl agent template draft` with those three Tasks as examples, saves the draft with `--scope project` (ADR 0013), and proves it with one Task. The First Mate checks the result before the template is used again.
- A fleet-wide copy is still made only through a Task (ADR 0013).

## 8. Cheaper routes by proof (D7)

- Each template keeps a route ladder, for example `routes = ["claude-code:sonnet", "claude-code:haiku", "opencode:omniroute/qwen3-coder"]`, and a current step.
- After 3 accepted Tasks in a row whose proof passed the check on the current step, the next Task of that template runs on the next step down. One rejected or failed Task moves it back up a step and resets the count.
- `fleetctl agent template show` prints the ladder, the current step and the record behind it. This gives the per-template success rate the gap report found missing (V17).
- The provider caps in rule pack section 8 still bound every step.

## 9. Rule cards per rank (D9)

- `scripts/rule-cards.ts` reads the rule pack and writes one card per rank (`first-mate`, `admiral`, `captain`, `commander`, `lieutenant`) from tags in the pack. A tag that names an unknown rank fails the script. The cards are rerunnable output and are never hand-edited.
- The brief includes the rank's card. Commanders and Fighters start with global instructions off (`--setting-sources project` for Claude Code, the matching flag for each Ship Class), and so without the full pack. The First Mate keeps the full pack.
- Tagging the rule pack is a change in PRMLLMLibrary, made by its own Task.

## 10. What stays out

- Building anything is out of scope for P10.SS1.SH1.T214.
- No change to the Berth sandbox, to land automation or to the merge guard.
- No new screens beyond the Decisions page's holder column and filter, and the ask box.

## 11. Planets and tickets (at most 5 Space Stations per Planet)

| Planet | Space Station | Ticket |
|---|---|---|
| Command chain that matches the vision | One First Mate for the mesh (D1, S3) | 01 |
| | Orchestrators built from templates and stood up by size (D3, S1) | 02, 03 |
| | Prepare, then start (D4, S2) | 04 |
| | Decisions climb one rank at a time (D5) | 05 |
| | Intake with a size gate (D2) | 06 |
| Honest, specialized, cheaper agents | "I don't know" and proof on done (D8) | 07 |
| | Specialized agents from repeated work (D6) | 08 |
| | Cheaper routes by proof (D7) | 09 |
| | Rule cards per rank (D9) | 10 |
