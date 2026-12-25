# Spec: work kicks off and is managed layer by layer

Task: P10.SS1.SH1.T214. This spec is a plan only; nothing in it is built yet.
Evidence: `gap-report.md`. Questions and answers: `grilling.md` (decisions P10.SS1.SH1.T214.D1 to D10). Picture: `layers-today-vs-vision.svg`. Tickets: `issues/`. Recorded decisions: D31 to D34 in `docs/decisions.md`.

**Status, 21 Dec 2026.** All ten questions are answered: D1 (recorded as D31), D2 (recorded as D32), D3 (an agent at every layer, always), D4 (the orchestrator prepares, the Director starts), D5 (one rank at a time), D6 (specialized agents on repeated work, plus a retro on every finished agent and every finished epic), D7 (recorded as D33: step down by proof by default, with fixed and owner-set routes as options), D8 (`unknown` report plus proof on done), D9 (a rule card per rank) and D10 (recorded as D34: the Director stays code, and the path a question climbs). Every section is built on those answers, and the tickets are in the plan (section 11).

## 1. What the owner gets

The owner's words (D31): "From top down i state my goals, and required deliverables,  if you need clarity ask, otherwise plan and delegate work down the line to get things done at a low cost withthe ecpectatiopn of high quality delivery."

1. **The owner states goals and required deliverables to one agent, the Orchestrator.** He does not mind whether it is called the Orchestrator or the First Mate.
2. **Every ask goes through grill, spec and tickets** before any build starts (D32).
3. **Every layer below the owner is an orchestrator of its own level.** Each one takes orders from the layer above, plans and delegates to the layer below, and is given only its own scope (D31).
4. **A question goes up one level at a time.** A layer answers what is in its scope and passes the rest up. Only what no layer below him can answer reaches the owner (D31).
5. **Low cost, high quality.** Every agent is built with the six fields of rule pack section 13. The lower the layer, the narrower its job, the cheaper its model and the lower its effort. A layer is woken only when something in its scope changes.
6. **Agents refuse to guess, specialize on repeated work and get cheaper by proof** (sections 6 to 9).

## 2. The chain (D31, D34)

| Level | Plain word | Screen name | One for | Holds | Takes orders from | Asks |
|---|---|---|---|---|---|---|
| 0 | owner | Fleet Admiral | | everything | nobody | nobody |
| 1 | top orchestrator | Orchestrator (also called First Mate) | the whole mesh | the owner's goals and deliverables; one line of status from each machine agent | the owner | the owner |
| 2 | director (code) | Director | the whole mesh | which machine has room, the caps and spawn order of the charter's `[director]` table | the Orchestrator | the Orchestrator |
| 3 | machine agent | First Mate of that machine | each machine (Sector) | that machine's spacedocks and their Planets | the Director | the Orchestrator |
| 4 | epic agent | Admiral | each Planet | `scopedContext` of the Planet | its machine agent | the Orchestrator |
| 5 | feature agent | Commodore (new) | each Space Station | the Space Station, its Ships by title and status | its Admiral | its Admiral |
| 6 | sprint agent | Captain | each Ship | the Ship and its Tasks | its Commodore | its Commodore |
| 7 | task agent | Commander | each Task | the Task and its Targets | its Captain | its Captain |
| 8 | work item agent | Fighter (flown by a Lieutenant) | each Target | the Target | its Commander | its Commander |

- **Names.** The owner said "i dont care what name it uses". The table keeps every screen name in use today. It adds **Commodore** for the new feature layer, the naval rank between Admiral and Captain, and calls the machine agent the "First Mate of that machine", which is what each machine's First Mate is today. Plain words in `GLOSSARY.md` follow the owner's: machine agent, epic agent, feature agent, sprint agent, task agent, work item agent.
- **What changes from D18:** a Space Station gets its own layer, and the Director becomes a layer of the chain (`src/chain.ts`, `rankForLevel`). Every other rank stays.
- **The Director (D34).** It stays code at zero tokens, as today (`src/director.ts`): "placement is arithmetic, not judgement". Its orders from the Orchestrator are the priorities, the caps and the per-machine placement in the charter, which the Orchestrator sets with `fleetctl director set`. It hands each machine agent the work placed on that machine. A placement it cannot make (no machine signed in, every cap full past a time limit) goes up to the Orchestrator as a question.
- **Orders and questions take different paths (D34).** Orders and work come down through the Director and the machine agents, because they place work on machines. Questions climb the plan: the owner's words are "the Epic Manager goes to the Fleet orchastrator, the orchjastrator comes to FirstMate/Me". So an epic agent asks the Orchestrator directly, and a machine agent's own questions (a machine down, a login lost) also go to the Orchestrator.
- **Every layer stands as an agent** for each item that is not done and has work under it in flight (D31: "Every layer beloew me is an orchestrator of that level"; D3: "An agent at every layer, always"). An orchestrator stops when its item is done. The watcher starts nothing itself: it wakes the layer above to start or stop one, at zero tokens.
- **Each layer delegates.** It reads its item's scope, plans the items below it (with try-it steps for each), sends each child orchestrator its orders, and reports one line up. It edits no code (levels 1 to 6). Only task agents and work item agents change files.
- **Cost.** Each agent is built from a template (section 13 of the rule pack). Levels 1 to 6 run on Opus at high effort (corrected 25 Dec 2026 in the review of P28.SS2.SH1.T1: an earlier draft of this line put levels 5 and 6 on Sonnet at medium effort, and rule pack section 13 wins over it), and levels 7 and 8 on whatever their template names (the route ladder, section 8). An orchestrator is woken only by the change check, never on a timer with nothing new (ADR 0004).
- **Rule pack.** Section 13 says the owner talks only to the First Mate, the Director is the First Mate's engine, and a small Ship has no Captain. D31 is newer and is his explicit word, so it wins (rule pack section 0). Section 13 is brought into line by a PRMLLMLibrary Task, which the First Mate opens.

## 3. Every ask through grill, spec and tickets (D32)

- `fleetctl ask "<the ask>" [--project <name>]`, and FleetView's ask box, record the ask exactly as given. It goes to the Orchestrator.
- The Orchestrator decides where the ask belongs. A new goal gets a new Planet. A bug or a small change goes under the project's standing Planet (Bugs or Ad hoc), as its own Space Station. Either way, the first Ship is "Intake" and holds one grill, spec and tickets Task, using the grill brief in `src/brief.ts` (`grillStages()`) with no Scans.
- **Grill.** The grill's questions climb the chain like any other question (section 5): each layer above answers what it can, and only what is left reaches the owner on the Decisions page. A grill that finds nothing open writes "no open questions" with its reasons and goes straight on to the spec. This is the plan's reading of "Everything goes through grill, spec and tickets": the step always runs, but it asks the owner nothing that needs no answer.
- **Spec and tickets.** The spec is written in the item's `.scratch/<feature>/spec.md`, and the tickets in `issues/`, each with try-it steps, at most 5 Space Stations per Planet. The tickets become the build Ships' Tasks.
- **Build.** The build Ships are held until the owner's go (rule pack section 2; the same hold as Assimilation's Build). Then the work is delegated down the chain.
- **D20 changes.** D20 gave an agent started from FleetView without a Task its own Task in the Ad hoc Ship, dispatched at once. D32 ("Everything") is newer, so that start becomes an ask: it gets an Intake Ship like any other.
- A bug report (`fleetctl bug add`) follows the same path. Its Intake Task is short, because a bug usually has nothing to grill.

## 4. Delegate, then start (D31, D4)

- Each layer prepares the items below it before they start: `fleetctl task prepare <task> --agent <slug> [--model M] [--target "<text>"]... [--read <path>]... --try "<step>"...`. It sets the Task's template, model, Targets, read list and try-it steps, and marks it `prepared`. The Captain prepares its Ship's Tasks, the Commodore its Space Station's Ships, and the Admiral its Planet's Space Stations.
- The Director starts only Tasks that are ready, unblocked, unassigned **and prepared**, and places them on machines within the caps. A ready Task left unprepared for longer than `prepare_wait_minutes` (charter, default 10) wakes its Captain once.
- The brief gains a "Read first" block and puts the try-it steps under "Done means".
- `agent-suggest` no longer falls back silently to `builder` for grill, spec, research, review or docs Tasks (S2).

## 5. Questions go up one level at a time (D31, D5, D34)

- A `needs-decision` or `unknown` report is held `with: <level>`, the layer directly above the reporter on the plan's path (D34): work item agent (Fighter) to task agent (Commander) to sprint agent (Captain) to feature agent (Commodore) to epic agent (Admiral) to the Orchestrator, then to the owner. The Director and the machine agents are not on this path.
- That layer answers with `fleetctl answer <id> --by <level>` when the decision is in its scope, or passes it up with `fleetctl hold up <id> "<why>"`. The watcher wakes the layer that holds it.
- **These always reach the owner** (rule pack D9), and only the owner's Decisions page can answer them: taste (look, wording, product direction), money, job application submissions, destructive or irreversible steps, and anything outside the ask. They still climb one level at a time, but each layer may only pass them up, so the record shows the path.
- The Decisions page shows which level holds each decision, and filters to "waiting on me" by default.

## 6. "I don't know" (D8)

The owner, answering D8: "if i dont know is the truth and the alternatve is to lie, i would much rather here i dont know than to base my time and money invested in a lie."

- `fleetctl report unknown "<what could not be established>" --key <slug>` holds a question with the options "look further with <named step>", "stop here" and "ask the level above". It climbs like any question (section 5).
- `fleetctl report done "<line>" --proof <file>`. The proof file lists each try-it step with the command that was run and its output, written by `fleetctl proof run`. `report done` without proof is refused for a build Task.
- Before it accepts, `fleetctl task accept` runs the proof's commands again in the Berth and compares exit codes. A mismatch refuses the accept and rejects the Task, showing both outputs. `fleetctl proof check <task>` runs the same comparison on its own.
- Every brief carries the line: "If you cannot establish something, say so with `fleetctl report unknown`; a guess reported as fact is a failure."

## 7. Specialized agents from repeated work, and retros (D6)

- The watcher counts accepted Tasks by kind (the template plus the top title words, using `agent-suggest`'s word match). When three Tasks of one kind were done by `builder`, it wakes the Captain holding the next such Task with a proposal.
- The Captain runs `fleetctl agent template draft --from <three tasks>` on the cheapest route, saves the draft with `--scope project` (ADR 0013) as a `trial` template, and proves it on one Task. The First Mate of that machine checks the result before the template is used again.
- A fleet-wide copy is still made only through a Task (ADR 0013).
- **Retros.** The owner added, answering D6: "a retro should run on every finished agent or finished epic so that mistakes are caught and eliminated." So:
  - **Every finished agent.** When an agent at any level reports done, or is closed after failing, a retro runs before its item is accepted. It is a short pass on a cheap route that reads the item's reports, the decisions it raised, the rejections, the proof (section 6) and its diff. It writes `.fleet/retros/<item>.md` with what went wrong, why, and a proposed fix. A fix is one of: a lesson (ADR 0004), a change to the agent's template (ADR 0013, project scope, as a `trial`), or a follow-up Task. The level above reads the retro with the work, and a retro that names a real defect blocks the accept until the defect is fixed or recorded as a follow-up.
  - **Every finished epic.** When a Planet's last Space Station is done, its Admiral runs an epic retro over every agent retro of that Planet. It finds mistakes that repeated, proposes fixes, and reports them up the chain. Fixes that need the owner (his rules, the rule pack) reach him as one choice on the Decisions page, like the lesson scan.
  - The REA brief's Retro stage (`src/brief.ts`) and the library's retrospective pages (`src/library-lessons.ts`) are the existing pieces this reuses. An agent retro's lessons go into the fleet's lessons, and the library stays read-only.

## 8. Cheaper routes by proof (D7, recorded as D33)

- Each template has a route mode: `step-down` (the default), `fixed` or `owner`. The owner's answer keeps all three: step down by proof is the default, and a fixed route and a route he sets are options.
- `fixed` takes the route from the rank's row of the rule pack section 13 table and never steps. `owner` takes the route he sets with `fleetctl agent template route <slug> <route>` and never steps. Setting a route by hand puts the template in `owner` mode; `fleetctl agent template route <slug> --mode step-down|fixed` switches it back.
- In `step-down` mode, each template keeps a route ladder (for example `routes = ["claude-code:sonnet", "claude-code:haiku", "opencode:omniroute/qwen3-coder"]`) and a current step.
- After 3 accepted Tasks in a row whose proof passed at accept, the next Task of that template runs one step down. One rejected or failed Task moves it back up a step and resets the count.
- `fleetctl agent template show` prints the mode, the ladder, the current step and its record.
- The provider caps in rule pack section 8 still bound every step.

## 9. Rule cards per level (D9)

- `scripts/rule-cards.ts` reads the rule pack and writes one card per level from tags in the pack. A tag naming an unknown level fails the script. The cards are rerunnable output, never hand-edited.
- The brief includes the level's card. Task agents and work item agents start with global instructions off. The Orchestrator keeps the full pack.
- Tagging the rule pack is a PRMLLMLibrary Task.

## 10. What stays out

- Building anything is out of scope for P10.SS1.SH1.T214.
- No change to the Berth sandbox, land automation or the merge guard.
- No new screens beyond the Decisions page's holder column and filter, the ask box, and the new levels in the chain and topology views.

## 11. Planets and tickets (at most 5 Space Stations per Planet)

Added to the plan on 21 Dec 2026 as Planets P28 and P29, one Ship per Space Station. Each Task's description carries its ticket's build notes, acceptance and try-it steps, and its `after` list follows the ticket's "Blocked by".

| Planet | Space Station | Tickets | Plan Tasks |
|---|---|---|---|
| P28. Every layer an orchestrator of its level (D31, D34) | P28.SS1. The chain in code and docs, with the Director as a layer | 01, 02 | P28.SS1.SH1.T1, T2 |
| | P28.SS2. Every level built from a template | 03 | P28.SS2.SH1.T1 |
| | P28.SS3. Feature agents, and an orchestrator standing at every level | 04, 05 | P28.SS3.SH1.T1, T2 |
| | P28.SS4. Delegate, then start | 06 | P28.SS4.SH1.T1 |
| | P28.SS5. Questions go up one level at a time | 07 | P28.SS5.SH1.T1 |
| P29. Every ask through grill, spec and tickets; honest, cheaper agents (D32, D33) | P29.SS1. Intake: every ask through grill, spec and tickets (D32) | 08 | P29.SS1.SH1.T1 |
| | P29.SS2. "I don't know" and proof on done (D8) | 09 | P29.SS2.SH1.T1 |
| | P29.SS3. Specialized agents from repeated work, and retros (D6) | 10, 13, 14 | P29.SS3.SH1.T1, T2, T3 |
| | P29.SS4. Cheaper routes by proof (D33) | 11 | P29.SS4.SH1.T1 |
| | P29.SS5. Rule cards per level (D9) | 12 | P29.SS5.SH1.T1 |
