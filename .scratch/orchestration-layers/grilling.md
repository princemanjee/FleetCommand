# Grilling: how work kicks off and is managed layer by layer

Task P10.SS1.SH1.T214. Each question below is one held decision on the Decisions page. Its key is in brackets, and it is posted with `fleetctl report needs-decision`. The evidence is in `gap-report.md`, and the picture is `layers-today-vs-vision.svg`, both in this folder. Answers are written under each question as they arrive. After the last answer, the spec (`spec.md`) and tickets (`issues/`) are written.

Held on 20 Dec 2026 as decisions P10.SS1.SH1.T214.D1 to D9, in question order (Q1 is D1, and so on). Q10 (D10) was added after D1's answer made the Director a layer of the chain.

Desired outcome, from the owner's words: an orchestration tool where the owner gives needs and a wish list, and each layer below is an orchestrator or worker built with exactly what its job needs. Each layer decides for, or prepares, the layer below. Orchestrators build cheap specialized agents for repeated work. Results are predictable, and "i dont know" beats a lie.

## Q1. Who does the owner talk to? [q1-top-of-chain]

Today the record contradicts itself. D18, `GLOSSARY.md` and `src/chain.ts` put one Orchestrator above a First Mate on each machine. The rule pack (section 13, 19 Dec) and ADR 0004 say the owner talks only to the First Mate. On this Mac no Orchestrator has ever run.

1. **One First Mate for the whole mesh (recommended).** It uses the Director as its engine, and each machine keeps only its watcher and Director pass. The Orchestrator rank is removed from the code and the glossary. Reason: this matches your newest words (19 Dec), costs one supervisor's tokens instead of one per machine, and gives you one voice.
2. **Keep D18:** one Orchestrator above a First Mate on each machine. Reason: each machine stays self-run if the link between machines drops.
3. **A First Mate on each machine, and you pick which one to talk to.** Reason: the least change, but you are the one who joins up the machines.

Answer (20 Dec 2026, his own words, none of the options; recorded as D31 in `docs/decisions.md`): every layer below the owner is an orchestrator of its level: Orchestrator, Director, machine agent, epic agent, feature agent, sprint agent, task agent, work item agent. Questions go up one level at a time; orders come down with goals and required deliverables. Names do not matter to him. His full words are in D31.

## Q2. How does a new ask kick off? [q2-kickoff]

Today the First Mate types Tasks into a Ship it picks, often a standing one (the Bugs Ship holds 405 Tasks, flat). Only an Assimilation runs ask, then grill, spec and tickets, then build, and it needs a program to study.

1. **A size gate at intake (recommended).** A bug or a one-Task ask goes straight to a Task as today. Anything bigger becomes its own Planet: an intake Ship runs the grill, spec and tickets (an Assimilation without Species), and the build Ships wait for your "go". Reason: big work gets the plan, and small work is not slowed down.
2. **Everything goes through grill, spec and tickets.** Reason: the most predictable, but a one-line fix waits for a grill.
3. **Keep today's flow.** The First Mate writes Tasks by hand. Reason: no build cost, and the hierarchy stays thin.

Answer (20 Dec 2026): option 2, "Everything goes through grill, spec and tickets". Recorded as D32.

## Q3. Which layers stand as agents? [q3-agent-layers]

Admiral and Captain code exists, but neither has ever started on this Mac. The Director (code, zero tokens) starts Commanders directly.

1. **Size-gated orchestrators (recommended).** A Captain stands only for a big Ship (the charter's `ship.big_task_threshold`, today 3 Tasks). An Admiral stands only for a Planet with more than one Space Station in flight. Otherwise the First Mate holds that layer itself. Reason: judgement where the work is big enough to need it, and no tokens spent on a two-Task Ship. It matches rule pack section 13.
2. **An agent at every layer, always** (D18 as written). Reason: the purest form of your vision, at the highest token cost.
3. **Code only between the First Mate and the Commanders.** The Director and fleetctl do all the middle work. Reason: the cheapest, but nobody in the middle can judge.

Answer (20 Dec 2026): option 2, "An agent at every layer, always (D18 as written)". This agrees with D31.

## Q4. Who starts a Commander, and who prepares its work? [q4-who-starts]

Today the Director picks ready Tasks and dispatches them itself, and a template is chosen by word match (this Task got `builder` with the tdd skill, for a grill job).

1. **The orchestrator prepares, the Director starts (recommended).** The Ship's Captain, or the First Mate when there is no Captain, sets each Task's template, model, Targets, try-it steps and the files to read. The Director starts a Task only once it is marked prepared, and places it on a machine within the caps. Reason: judgement goes into the brief, and the zero-token Director keeps velocity.
2. **The Captain dispatches its own Ship.** The Director only tells it how many slots it may use. Reason: one owner per Ship, but the Captain spends tokens on timing and capacity.
3. **Keep the Director as is.** Reason: no change, but briefs stay as good as the word match.

Answer (20 Dec 2026): option 1, the orchestrator prepares and the Director starts.

## Q5. Who answers an agent's decision? [q5-decision-routing]

Today every `needs-decision` goes to the First Mate or to you. No middle layer answers or prepares anything.

1. **One rank at a time (recommended).** Commander to Captain to Admiral to First Mate to you. Each rank answers what is in its own scope and passes the rest up. Your list (taste, money, applications, irreversible steps, anything outside the ask) always reaches you. Reason: decisions are answered by whoever holds the context, and fewer reach you.
2. **Keep today's routing.** Everything goes to the First Mate, which answers routine ones. Reason: one place to look, but the First Mate holds the least context about a Task.

Answer (21 Dec 2026, given in chat because the Decisions page would not save): option 1, one rank at a time. This agrees with D31.

## Q6. When should an orchestrator build a new specialized agent? [q6-build-agents]

Today templates, kits, `fleetctl agent template draft` and workflows exist, but only a person starts any of them.

1. **On repeated work, checked before it is reused (recommended).** When an orchestrator sees the same kind of Task 3 times, it drafts a narrow template (or a workflow) on the cheapest route. It proves the template on one item, saves it for this project (ADR 0013), and the First Mate checks it. A change for every project still goes through a Task. Reason: it saves tokens on repeated work without an untested agent spreading.
2. **Orchestrators make and use templates freely.** Reason: the fastest, but an unchecked template can repeat a mistake across many Tasks.
3. **Only you make templates, as today.** Reason: full control, but you become the expert on every tool.

Answer (20 Dec 2026): option 1. He also added these words to option 2's text, quoted exactly: "so a retro should run on every finished agent or finished epic so that mistakes are caught and eliminated." The spec reads this as: option 1 is the rule for specialized agents, and a retro runs on every finished agent and every finished epic (spec section 7, tickets 13 and 14).

## Q7. How does repetitive work get cheaper? [q7-cheap-routes]

Today the Director's fallback route uses a local model only when cloud slots run out, and routes are not chosen by evidence.

1. **Step down by proof (recommended).** A repeated kind of work starts on its template's model. After it passes its try-it steps N times in a row (default 3) on a cheaper route (Haiku, then a local model through OmniRoute), the template moves to that route. One failure moves it back up. Reason: predictable quality at the lowest cost that has been shown to work.
2. **A fixed route per rank** (rule pack section 13 table only). Reason: simple, but it never learns which work a cheap model can do.
3. **The owner sets each template's route.** Reason: full control, at the cost of your time.

Answer (21 Dec 2026, on the Decisions page; recorded as D33 in `docs/decisions.md` in his words): option 1 is the default, and options 2 and 3 stay available as options.

## Q8. How do we make "I don't know" beat a lie? [q8-honesty]

Today no brief, template or contract says it. There is no report state for it, and `report done` takes any line.

1. **A brief line only.** Every brief says "I don't know" is a valid answer and a guess is a failure. Reason: free, but it is a prose rule, and those have failed before.
2. **A brief line plus an `unknown` report.** `fleetctl report unknown "<what could not be established>"` holds a decision instead of guessing. Reason: it gives the agent a way out that is not a lie.
3. **Option 2, plus proof on done (recommended).** `report done` needs the try-it commands that were run and their output. The First Mate's check runs them again, and a claim with no evidence is refused. Reason: it puts the rule into code ("make the rule follow the rules") and stops false "done" claims at the source.

Answer (21 Dec 2026, given in chat because the Decisions page would not save): option 3, the `unknown` report plus proof on done. His words, quoted exactly: "If you dont know saying I dont know is true, telling the truth is good, it demonstrates integrity, with no integrity, you have no vlaue to anyone. so if i dont know is the truth and the alternatve is to lie, i would much rather here i dont know than to base my time and money invested in a lie."

## Q9. Which standing rules does each agent load? [q9-rule-context]

Today every Claude Code agent loads your global `CLAUDE.md` and, through it, the whole rule pack (job applications, GambitFighters, machine caps and more), whatever its job.

1. **A rule card per rank (recommended).** It is generated from the rule pack by a rerunnable script and holds only the rules for that rank. It goes into the brief, and the global instructions are off for Commanders and Fighters. The First Mate keeps the whole pack. Reason: smaller context, fewer tokens and less drift, and the pack stays the source.
2. **Keep loading the whole pack everywhere.** Reason: no agent can miss a rule, but every agent pays for all of them.

Answer (21 Dec 2026, given in chat because the Decisions page would not save): option 1, a rule card per rank.

## Q10. Is the Director layer an agent or code? [q10-director-layer]

In D31 the Director sits between the Orchestrator and the machine agents. Today the Director is code that places ready Tasks on machines within the caps, at zero tokens.

1. **Code that takes the Orchestrator's orders (recommended):** priorities, caps and which machine. It hands each machine agent its work, and a placement it cannot make goes up to the Orchestrator as a question. Reason: the same job at zero tokens. Placement is arithmetic, not judgement, which matches the low-cost aim.
2. **An agent** that reads every machine's load and decides placement itself. Reason: it can judge odd cases, but it spends tokens on every placement and adds a layer that can drift.

Answer (21 Dec 2026, on the Decisions page; recorded as D34 in `docs/decisions.md` in his words): option 1, the Director stays code. He added the path a question climbs: work item agent, task, sprint, feature, epic manager, the Fleet orchestrator, then the First Mate and him.

All ten questions are answered.
