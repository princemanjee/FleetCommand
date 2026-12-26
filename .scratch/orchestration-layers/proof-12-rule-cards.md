# Proof for ticket 12: a rule card per level (P29.SS5.SH1.T1)

Written by the Task's builder for the reviewer, 25 Dec 2026. `fleetctl task note` answers "no plan in this repository yet" from the isolated copy, so the notes are here.

The principle the second review set: any doubt means a launch with the owner's full global instructions.

## What was run

- Plain-words, lint, format and the type check: pass, after merging `origin/main`.
- One run of 8 test files: `agent-contract`, `rule-cards`, `rule-cards-launch`, `dispatch`, `fighter`, `resume-same-launch`, `harness-limits`, `resume`: 164 pass, 0 fail. `brief` passed in the run before it, on the same source.
- Real Claude Code launches on the PC, cheapest model, listed under point 8.
- Not run: the whole `bun run check` (the landing runs it), a launch on the Mac itself, a launch in a separate home folder.

## Second review (of 86a7479d), points 1 to 8

**1. A resume whose conversation is lost started with the global instructions off and no card.** Fixed. A fresh start sends the card again with its message; when there is no card now, it starts with the global instructions on, with a template or without (`limitsWith` and `freshLimits` in `src/resume.ts`). Evidence: `test/resume-same-launch.test.ts`, "a lost conversation: ...", four launches (card and no card, no template and template).

**2. Any file newer than the pack was trusted as a card.** Fixed. The file's time is no longer read. A card's second line names its level, its machine, the hash of the pack and the hash of its own text, and a launch uses it only when all four match (`cardHolds` in `src/rule-cards.ts`). Evidence: `test/rule-cards.test.ts`, "a file that is only newer than the pack is not trusted": a hand-written file, another level's card, another machine's card and a changed card, each dated an hour ahead, are each made again and none of their text reaches the brief.

**3. A missing or unreadable `~/.claude/settings.json` lost the owner's hooks, deny rules and denied servers while the user scope was off.** Fixed. When the file is missing, not JSON or not an object, `--setting-sources` is not passed, with a template or without (`claudeSettingsRead`). A templated launch that does read it now also gets his deny rules and denied MCP servers back. Evidence: `test/rule-cards-launch.test.ts`, "when his settings file is missing or cannot be read ..." and "a templated claude-code launch keeps what he refused ...".

**4. Turn the kept list round.** Done. A launch with no template gets every key of his settings but a short named list, `CLAUDE_LEFT_OUT`: `env` (it goes into the launch's environment) and his two co-author keys (replaced). Evidence: the test "every other setting of his comes back, one never heard of included" checks `sandbox`, `cleanupPeriodDays`, `model` and a key that does not exist yet.

**5. More rules on every card.** Done. Four keys were added to `MUST_RULES`: `public-changes`, `permanent-deletion`, `spending-money`, `job-application-submit`. A pack without a line for one of the twelve is refused with its name. Evidence: `test/rule-cards.test.ts`, "a pack without a line for one of those rules is refused with its name" (each of the twelve in turn). This changes the ticket's try-it step 2: the job-application rule is now on the Task agent's card, by this order.

**6. The Fighter card said push at once while its brief forbids git; a card never says the opposite of the brief.** Fixed. `MUST_NOT_FOR` leaves a must-keep rule off the card of a level it would contradict, and off no other: `push-at-once` off the Fighter's; `own-copy` off the Orchestrator's, the Director's and the First Mate's; `never-address-owner` off the Orchestrator's and the First Mate's. Evidence: `test/rule-cards.test.ts`, "a card never says the opposite of its level's brief", which goes through all eight levels and renders the Fighter's and the Commander's real briefs. The last two exemptions are the builder's reading of `src/chain.ts`, not an order: the reviewer should confirm them.

Not resolved here: the `no-full-check` rule against `AGENTS.md`, which still says "Run `bun run check` before you report finished". That file is the agent contract and was left alone.

**7. Write cards to a temporary file and rename; `launchFighter` uses the fleet home it is given; `brief render` writes nothing.** Done. `storeRuleCards` writes `<card>.<pid>.tmp` and renames it. `FighterDeps.fleetHome` is passed to `launchRuleCard`. `fleetctl brief render` calls it with `write: false`. Evidence: `test/rule-cards.test.ts` ("nothing temporary is left beside the cards", "asked not to write, nothing is written", "fleetctl brief render shows the card and writes nothing into the fleet home") and `test/fighter.test.ts` ("the rule card comes from the fleet home the launch is given").

**8. One real launch in a throwaway home: does Claude Code leave the global file out with `claudeMdExcludes` through `--settings`, and does the env arrive?**

Yes to both, with one part that could not be done as asked.

- *Not done as asked:* a launch in a separate home folder holding a made-up global file. A throwaway home has no login (`Not logged in`), and the builder was not allowed to use a stored token for it. So the global file in these launches is the owner's real one, and the question asked only for its first heading.
- *The global file, eight launches from one script, same question:*

| Where | Arguments | Global file loaded |
| --- | --- | --- |
| under the home folder | none | yes |
| under the home folder | `--setting-sources project,local` | yes |
| under the home folder | the same, plus `claudeMdExcludes` in `--settings` | no |
| under the home folder | `claudeMdExcludes` only (user scope kept) | no |
| under the home folder | the program's own arguments (`globalInstructionsOff`) | no |
| on another drive | none | yes |
| on another drive | `--setting-sources project,local` | no |

- *Why the home folder matters is not established.* A made-up `CLAUDE.md` and `.claude/CLAUDE.md` in another folder above the working folder were not loaded in any of these launches, so "every folder above is read" is not the reason. An earlier note of the builder's that said so was wrong and is corrected in `docs/development.md` and ADR 0002.
- *The env:* a made-up settings file with `env.FC_PROBE_VALUE = arrived-7391` was read by `globalInstructionsOff`, the value was passed in the launch's environment and not in `--settings`, and the agent's own `printenv FC_PROBE_VALUE` printed `arrived-7391`.
- *The four cases, from a throwaway fleet home, on the final code:* tagged pack: card in the brief, global file not loaded, last rule quoted back. Untagged pack: no card, global file loaded. Card from an earlier pack: made again, the rule added later quoted back, global file not loaded. Missing pack: no card, global file loaded.
- *Not done:* a launch on the Mac itself. The rows "under the home folder" are what stands in for it.

## First review (of 5a4a4212), points 1 to 8

1. Global instructions went off for every launch: fixed; they go off only with a card that holds, and with none the launch and the brief are as before the task (`test/dispatch.test.ts`, `test/fighter.test.ts`, `test/resume-same-launch.test.ts`, each with and without a card).
2. Private text in the public repo: `agents/rule-cards/` and the embedded copy are removed; cards go into the fleet home; the script refuses a folder inside a git repository; the dispatch record keeps `rule_card: true` only; a test fails on a tracked card file.
3. A card older than its pack, and a missing pack: now by hash, see point 2 above; a pack that cannot be made into cards, and a missing pack, give no card and the global instructions stay.
4. Rules no agent may lose: `MUST_RULES`, twelve now.
5. Fighter wiring test: `test/fighter.test.ts` fails with the wiring removed.
6. A copy under the home folder: see the table above.
7. `claudeKeptSettings` dropped settings: see point 4 above.
8. Merged `origin/main`; real launches above.

## Merge of main at 34508a35 (unread orders, P30.SS1.SH1.T83)

- The one clash, `src/resume.ts`, keeps both sides: the launch's environment worked out per launch (this task) and the inbox hook written into the isolated copy (T83). They fit: the hook is in `.claude/settings.local.json`, and a launch with a card still reads `local`.
- What a restarted agent sees: its first message, with the rule card in it when the conversation is a fresh one (a resumed conversation has it from the brief), then every unread order after its first tool call. New test in `test/resume-same-launch.test.ts`, "gets its rule card in the first message and its unread orders at its first step, resumed or started afresh". It runs the real hook code on a fake core; no real agent was launched for this merge.
- Run one file at a time, all pass: `resume-same-launch`, `resume`, `acp-resume`, `dispatch`, `dispatch-template`, `dispatch-local`, `rule-cards`, `rule-cards-launch`, `fighter`, `harness-limits`, `brief`, `agent-contract`, `inbox`, `t83-inbox-next-step`, `p18-inbox-receipts`, `p18-inbox-queue-control`, `inbox-behind-shell`. Lint, format, types, secrets and `bun run check:public` pass. The full `bun run check` was not run, by order.
- No window proof was recorded for this task, and the branch changes nothing under `mods/`.

## Open, for the supervisor

- The marks `<!-- ranks: ... -->` and `<!-- must: <key> -->` have to be added to the real pack by the PRMLLMLibrary Task. Until then, and until a fleet home has `rule_pack` set, no card is made anywhere and every launch is as it was.
- A templated launch on a drive outside the home folder starts without the global file, card or no card. That comes from the agent-template work (`--setting-sources project,local`, decision D-AT1), not from this task, and it does not meet the principle above. It needs a decision: keep D-AT1 strict, or put the user scope back when there is no card.
- The line budgets (`commander` 80, `fighter` 60) are the builder's numbers; the spec gives none.
