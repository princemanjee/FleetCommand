# Gap report: the owner's orchestration vision vs FleetCommand today

Task P10.SS1.SH1.T214, 20 Dec 2026. This report compares FleetCommand as it is on `main` at `6aacda64` with the owner's vision of 20 Dec. It quotes code and docs, and it marks each point **matches**, **partly** or **missing**. It builds nothing. The questions it leads to are in `grilling.md`, and each one is a held decision on the Decisions page.

Words follow `GLOSSARY.md`: Planet (epic), Space Station (feature), Ship (sprint), Task, Target (work item); First Mate, Admiral, Captain, Commander, Fighter (flown by a Lieutenant).

Picture: `layers-today-vs-vision.svg` (in this folder) shows the chain as written, the chain that really runs, and the vision.

## The vision, split into points

The owner's words are quoted in the Task (P10.SS1.SH1.T214). Split into points that can be checked:

| # | Vision point |
|---|---|
| V1 | A multi-level orchestration and agent management tool. |
| V2 | It gives optics and visibility. |
| V3 | It increases velocity. |
| V4 | It stays agnostic and flexible about providers and tools. |
| V5 | The user is the fleet commander: at the top, makes every high-level decision and manages stakeholders. |
| V6 | The user can add as many machines as they like to a mesh of resources. |
| V7 | Any machine can provide memory, compute or AI resources, operated by agents and sub-agents. |
| V8 | The hierarchy is Epics -> features -> sprints -> Tasks -> work items. |
| V9 | The user gives needs, specs and a wish list; the tool follows workflow processes through to delivery. |
| V10 | At each layer below the user is an orchestrator or a worker agent. |
| V11 | Each agent is given exactly the skills, tools and context its job needs. |
| V12 | Agents give high-quality results that do not drift, break or make mistakes. |
| V13 | "i dont know is a better answer than a lie." |
| V14 | Each layer decides, or gives the layer below the information it needs, so the goal succeeds with high probability. |
| V15 | "a slight adjustment to how processes kick off and are managed." |
| V16 | Orchestrators build agents for specialized tasks and repetitive work, to save tokens. |
| V17 | Predictable, high-quality results for a user who does not want to be an expert in every tool. |

## Summary

| # | Mark | One line |
|---|---|---|
| V1 | partly | Six ranks are written in code; only the First Mate, Commanders and a few Fighters have ever run here. |
| V2 | matches | FleetView, `fleetctl status`, the Ship's Log, the supervisor log, the Decisions page. |
| V3 | matches | The Director fills every machine to the charter's caps at zero tokens. |
| V4 | matches | Many Ship Classes, OmniRoute, local models, a fallback route. |
| V5 | partly | The owner is on top, but the docs disagree about who the owner talks to. |
| V6 | matches | `fleetctl sector add`, shared fleet membership (D30), any number of Sectors (ADR 0003). |
| V7 | partly | AI and compute come from any Sector. Memory has one host (Memory Alpha) and agents cannot ask for a resource by kind. |
| V8 | matches | The plan has five levels, Planet to Target. Ad hoc work sits flat in standing Ships. |
| V9 | partly | Assimilation runs ask, grill, spec, tickets, build, but only for studying programs. Any other ask is written into Tasks by hand. |
| V10 | partly | Admiral and Captain agents exist in code but never start on their own; the Director skips them. |
| V11 | partly | Commanders and Fighters are built from six-field templates. Admirals, Captains and the Orchestrator are not, and every agent also loads the owner's global instructions. |
| V12 | partly | There are checks, a merge guard, review, nudge limits and lessons. Nothing proves a claim before it reaches review. |
| V13 | missing | No brief, template or contract tells an agent to say "I don't know", and there is no report state for it. |
| V14 | missing | Every decision goes to the First Mate or the owner. No middle layer answers or prepares anything. |
| V15 | partly | Work kicks off as a hand-written Task in the plan, then the Director or the First Mate dispatches it. There is no intake step and no size gate. |
| V16 | partly | Templates, kits, the template draft, workflows and loops exist. Nothing builds a new agent when work repeats. |
| V17 | partly | Templates pick the skills for the job. The owner is still asked plumbing questions, and nothing tracks the success rate. |

## Each point in detail

### V1. A multi-level orchestration tool: partly

What is written:

- `src/chain.ts:18` lists six ranks: `"orchestrator", "first-mate", "admiral", "captain", "commander", "fighter"`. The table at `src/chain.ts:40` gives each one its scope and the rank it reports to.
- `docs/decisions.md` D18: "Fleet Admiral (the owner) > Orchestrator (one) > First Mate (one in each fleet) > Admiral (one for each Planet) > Captain (one for each Ship) > Commander (one for each Task) > Fighter".
- Each rank has a command: `fleetctl orchestrator start`, `fleetctl admiral start <planet>`, `fleetctl captain start <sprint>`, `fleetctl dispatch <task>` and `fleetctl fighter launch --target <id>`.

What runs. These counts come from this Mac's ledger (`.fleet/ledger/` in the primary checkout: `events.jsonl` and `plan.json`) on 20 Dec 2026, and they cover this machine only:

| Record | Count |
|---|---|
| `ship.dispatch` (a Commander started) | 278 |
| `captain.message` | 0 |
| `admiral.message` | 0 |
| any record that names `orchestrator` | 0 |
| `fighter.launch` | 3 |

`fleetctl agent ls` on 20 Dec lists Commanders and two First Mates (the PC and the ROG). It lists no Captain, Admiral or Orchestrator. In practice the tool runs as two layers: First Mate, then Commanders.

### V2. Optics and visibility: matches

- `fleetctl status` answers "where are things?" in one call (`docs/supervisor-contract.md` section 5), and every report rewrites `.fleet/status.md`.
- The Ship's Log shows what agents said, their reports, the orders sent down and the supervisor log (ADR 0004).
- FleetView shows the Dashboard, Plans, the Agent map, the Decisions page and the topology. The live store keeps every machine's pages current (ADR 0012).
- There is no per-rank view yet ("what is each Captain doing for its Ship"), because no Captains run.

### V3. Velocity: matches

- `src/director.ts:1`: "the supervisor pass that keeps every machine busy. It starts ready, unblocked, unassigned Tasks itself, highest priority first, within the caps and spawn order of the charter's `[director]` table".
- The change check wakes the First Mate only when something changed (ADR 0004), so idle time costs no tokens.
- Land automation (D29) merges accepted work at once.

### V4. Agnostic about providers and tools: matches

- `src/adapters.ts` defines Ship Classes for claude-code, codex, antigravity, opencode, gemini, perplexity, cursor, hermes, droid, kimi, devin, openclaw and agent-zero.
- OmniRoute (StarFleet Command, D9) routes models. Local models run through OpenCode, and the Director has a `fallback` route (`src/director-charter.ts:8`).
- ACP programs run under an ACP host (ADR 0008).
- MCP servers and tools are listed per template (`[tools] allow`, `mcp`).

### V5. The user is the fleet commander: partly

- The owner accepts work, answers decisions and gives the go (rule pack section 2; supervisor contract section 2).
- The record disagrees with itself about who the owner talks to:
  - `GLOSSARY.md`, D18 and `src/chain.ts` put an **Orchestrator** above a First Mate on each machine.
  - The rule pack, section 13 (19 Dec 2026), says: "The owner talks to one agent: the **First Mate**". It also says the Director is the First Mate's engine, a Vice Admiral is "a watcher rule ... not an agent", and a Captain "commands a big Ship ... a small Ship has none".
  - ADR 0004 says "There is one supervisor per fleet, and it is the First Mate."
  - `agents/templates/captain.toml` says "Used for Big Ships only.", which contradicts D18's "Every Ship has a Captain".
- The owner is still asked questions an expert agent could answer (see V17).

### V6. A mesh of machines: matches

- `fleetctl sector add` joins a machine. Every machine shares the member list (D30, `fleet-members.json`).
- A Sector is named by its herdr-core machine name, and any number of Sectors may be paired (ADR 0003).
- `fleetctl exec --on <sector>`, teleport and preview work across machines.

### V7. Any machine provides memory, compute or AI: partly

- **Compute and AI:** the Director places Tasks on machines in the charter's spawn order with per-machine cloud and local caps (`src/director-charter.ts:47`, `DirectorMachineDef`). Local models run on the Mac first (rule pack section 7).
- **Services:** each service has a probe, a keeper and a host, and a movable service can change hosts (`GLOSSARY.md`: Service, Host, Movable, Locked; `fleetctl services`).
- **Memory:** Memory Alpha is one archive on one designated Sector (D10, D17). Lessons live in Hindsight with a MemPalace copy (ADR 0004).
- **Gap:** an agent cannot ask for a resource by kind ("a GPU", "a local model with 32k context", "the memory store"). The charter's spawn order places it, and the brief does not tell the agent which resources it was given.

### V8. Epics -> features -> sprints -> Tasks -> work items: matches

- `src/plan-store.ts:55`: "The level keys, top to bottom: Planet, Space Station, Ship, Task, Target."
- `rankForLevel` (`src/chain.ts:104`) maps each level to a rank. A Space Station adds no rank.
- **Gap:** ad hoc work does not get the hierarchy. This Mac's plan has 1,226 Tasks. The standing Bugs Ship `P10.SS1.SH1`, where this Task sits, holds 405 of them. It is one flat sprint with no feature or epic above its work. Only 62 of the 1,226 Tasks name an agent template.

### V9. Needs in, workflow to delivery: partly

- **Matches, for one kind of work:** an Assimilation (`fleetctl assimilation new ... --understand <text> [--outcome <text>]`) runs Ship 1 Scans, then Ship 2 grill, spec and tickets, then Ship 3 build, which waits for the owner's Build (`GLOSSARY.md`: Assimilation). `src/brief.ts:213` (`isGrillTask`) and `grillStages()` give the grill brief: "Grill ... each round becomes a held decision ... Spec ... Tickets ... the build Ship then waits for Build." It needs at least one `--species <path>@<sector>`, a program to study.
- **Partly, for everything else:** supervisor contract section 3 (Intake): "Put every Task in the plan before it is dispatched: `fleetctl task add`, with its Ship as `--parent`". The First Mate writes the plan by hand from chat. The rule pack (section 2) asks for "write-up, grill, spec, tickets, then implement", but no code runs that flow for an ordinary ask. It is done as hand-made Tasks like this one.
- A workflow script (`fleetctl workflow run`) runs a fixed shape of agent calls, but someone has to write the script.

### V10. An orchestrator or worker agent at each layer: partly

- The code exists: `src/admiral.ts:1` (an Admiral "given only the brief of its epic ... It writes no code and dispatches no Commander itself") and `src/captain.ts:1` (a Captain "may dispatch only the Ship's own Tasks, only up to a limit").
- Nothing starts them on its own. The Director starts Commanders directly: `src/director.ts:1097` "Default start: `fleetctl [--fleet <machine>] dispatch <task> ...`". No pass in `src/director.ts` or `src/watcher.ts` calls `startCaptain` or `startAdmiral`. A Captain or Admiral starts only when the First Mate runs the command by hand, and the ledger above shows that has not happened on this Mac.
- So the Director, which is code, is the de facto layer between the First Mate and the Commanders. That is cheap and fast, but it is not an agent that can judge.

### V11. Exactly the skills, tools and context each agent needs: partly

- **Matches for Commanders and Fighters:** rule pack section 13 lists six fields (rank and role, provider and model, effort, skills, tools, what done means). `src/agent-templates.ts:1`: "One TOML file holds the six section-13 fields of one kind of agent." The brief's "How you are built" block comes from the template (`src/dispatch-template.ts`). Fighters start from Lieutenant templates only (`src/fighter.ts:97`). Kits bundle skills and tools by craft (`agents/kits/`).
- **Scoped context exists:** `scopedContext` (`src/chain.ts:189`) gives the Admiral its Planet without Task detail, the Captain its Ship's Tasks, the Commander its Task and Targets, and the Fighter its Target.
- **Gaps:**
  - Admirals, Captains and the Orchestrator start with no template. `src/admiral.ts`, `src/captain.ts` and `src/orchestrator.ts` never load one. The only orchestrator template is `captain.toml`, which nothing uses.
  - A Task's template is picked by word match (`src/agent-suggest.ts:1`: "by a word match against each Commander template's role and skills (`builder` when nothing matches)"). This Task's own brief came out as `builder` with `mattpocock-skills:tdd`, for a grill-and-spec job. That is the wrong craft.
  - Every Claude Code agent also loads the owner's global `CLAUDE.md` and, through it, the whole rule pack, about 200 lines covering job applications, GambitFighters and machine caps. A Commander needs only a few of those rules. This is context the job does not need.

### V12. High quality, no drift, no breakage: partly

- `bun run check` must pass, the merge guard needs a pass from every paired Sector (ADR 0003), guarded files are protected (D19), and the First Mate checks each Task before accepting it (supervisor contract section 2).
- Nudge limits, the supervisor log and lessons from corrections (ADR 0004) cut repeat mistakes. The command guard is an accident net (ADR 0007).
- **Gap:** nothing checks a claim at the moment it is made. `fleetctl report done "<line>"` takes any line. The owner's failure log keeps recording false "done" claims (rule pack section 4), and the fix so far has been prose rules.

### V13. "I don't know" beats a lie: missing

- A search of `src/`, `agents/`, `skills/`, `AGENTS.md` and `docs/supervisor-contract.md` for "don't know", "do not know", "guess", "honest" and "unsure" finds no rule in any brief, template or contract. The only hits are unrelated (`skills/file-tree`).
- The report states are `working`, `needs-decision`, `blocked`, `paused`, `done` and `failed`. None of them means "I could not establish this". `AGENTS.md` comes closest: "report a failure you cannot fix rather than working round it".

### V14. Each layer decides for, or informs, the layer below: missing

- Supervisor contract section 5: a `needs-decision` report "is held as a decision on the Commander's Task the moment it is made, so it is on the Decisions page". Rule pack D9: "the First Mate answers routine ones ... and records the rest".
- `src/report.ts` and `src/hold.ts` never mention a Captain or an Admiral. No middle layer can answer a decision, and none prepares the next Task's context (which files, which template, which Targets) before the Commander starts.

### V15. How processes kick off and are managed: partly

How it works today:

1. The owner says something in chat to the First Mate, or presses a FleetView button (D20: an ad hoc Task in the Ad hoc Ship).
2. The First Mate writes a Task with `fleetctl task add` into a Ship it picks. That is usually a standing Ship: Bugs, Ad hoc or Workflows.
3. The Director, or the First Mate by hand, runs `fleetctl dispatch <task>`. The brief comes from `fleetctl brief render`, with a template chosen by word match.
4. The Commander works, reports and is checked. The First Mate accepts, and land automation merges.

What is missing: no size gate (a one-line fix and a new subsystem start the same way), no intake that turns a wish list into a Planet with its Space Stations, and no step where an orchestrator prepares the work before the Director starts it.

### V16. Orchestrators build agents for specialized and repetitive work: partly

- These exist: 15 built-in templates (`agents/templates/`), project copies and fleet-wide changes through a Task (ADR 0013), `fleetctl agent template draft` (`src/agent-template-draft.ts:1`, where a Haiku drafts a template from "the job in words" and "Nothing is ever saved"), kits, workflows and loops.
- **Gap:** only a person starts any of this. No orchestrator notices "this is the fourth Task of the same kind", drafts a narrow template or workflow on a cheaper route, proves it on one item, then reuses it.

### V17. Predictable results for a non-expert owner: partly

- Templates carry the craft (a database agent gets Postgres skills, and so on), so the owner need not know the tool.
- **Gaps:** decisions still reach the owner with technical options (Landlock or bubblewrap, D28, was answered by the supervisor, but many are not). The plan does not record each template's first-time success rate, so "predictable" cannot be measured.

## Settled without asking (obvious recommendations, rule pack section 2)

These are recorded here and carried into the spec. They are not on the Decisions page.

- **S1.** Every rank that stands as an agent is built from a template with the six fields, Admirals, Captains and the top orchestrator included. Section 13 of the rule pack already orders this for "every agent and sub-agent".
- **S2.** Template choice stops falling back silently to `builder` for work that is not a build. A Task whose title or description says grill, spec, research or review gets the matching template, or dispatch asks.
- **S3.** The glossary, D18, `src/chain.ts` and `captain.toml` will be made to agree with whatever the owner answers in Q1 and Q3. Today they contradict each other.

## Questions for the owner

Each question is held on the Decisions page under this Task. The full text with options, reasons and the recommendation is in `grilling.md`.

| Key | Question | Vision points |
|---|---|---|
| q1-top-of-chain | Who does the owner talk to? | V5, V1 |
| q2-kickoff | How does a new ask kick off? | V9, V15, V8 |
| q3-agent-layers | Which layers stand as agents? | V10, V1 |
| q4-who-starts | Who starts a Commander, and who prepares its work? | V11, V14, V3 |
| q5-decision-routing | Who answers an agent's decision? | V14, V5 |
| q6-build-agents | When does an orchestrator build a new specialized agent? | V16, V17 |
| q7-cheap-routes | How does repetitive work get cheaper? | V16, V4, V7 |
| q8-honesty | How is "I don't know" made to beat a lie? | V13, V12 |
| q9-rule-context | Which standing rules does each agent load? | V11, V12 |
| q10-director-layer | Is the Director layer an agent or code? (added after D1's answer) | V10, V3 |

D1 and D2 were answered on 20 Dec 2026 and are recorded as D31 and D32 in `docs/decisions.md`. The spec builds on them. D3, D4 and D6 were answered on 20 Dec, and D5, D7 (recorded as D33), D8, D9 and D10 (recorded as D34) on 21 Dec; `grilling.md` records each answer. All ten are answered.
