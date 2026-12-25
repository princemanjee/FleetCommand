# Spec: QPU-derived improvements (cost layer, contradiction-aware retrieval, triple mining)

Status: ready for agent, gated on the Phase 0 report (owner's go or no-go per workstream).
Sources: docs/qpu/FleetCommand Handoff QPU-Derived Improvements.md, docs/qpu/QPU Idea Harvest Excerpts and Analysis.md, docs/qpu/QPU.js (design sketch, does not run), and the owner's grilling answers of 2026-11-29.

## Problem Statement

The owner pays for model calls and memory lookups that a cheap deterministic layer could often answer: repeated prompts, arithmetic, fixed lookups and confirmations still go to a model. MemPalace search returns drawers that assert facts which have since changed, and it has no way to tell a query about a "race" (contest) from one about a "race" (people). The palace already holds a temporal knowledge graph, but it fills only when an agent remembers to call `kg_add`, so most facts in 3.8 million drawers never reach it. The QPU design sketch has the right ideas for all three problems, but its code does not parse and cannot be ported.

## Solution

Three workstreams, each behind its own config flag, off by default, measured against a Phase 0 baseline before it is merged:

- **A. Cost layer in OmniRoute.** OmniRoute (on the Mac, the fleet's StarFleet Command) answers what it can before calling a model: a normalized cache key, deterministic short-circuits, an exact cache, a semantic cache, rule routing and in-flight dedup. Configuration first; code only where OmniRoute lacks a capability.
- **B. Retrieval in the owner's MemPalace fork.** One search entry point adds sense-filtered query expansion, a contradiction penalty in reranking and diversity in the final top k, on top of MemPalace's existing hybrid search.
- **C. Mining in the owner's MemPalace fork.** An incremental pass extracts subject, predicate, object triples from drawers, normalizes them, gates them by confidence and writes them to the existing knowledge graph with the source drawer recorded.

The owner sees fewer model calls and tokens per day, search results that stop surfacing superseded facts, and a knowledge graph that grows on its own with every triple traceable.

## User Stories

1. As the Fleet Admiral, I want a Phase 0 report before anything is built, so that I decide per workstream from measured data rather than guesses.
2. As the Fleet Admiral, I want the report to show where my token spend actually goes per worker, route and model over 7 days, so that the cost layer targets real spend.
3. As the Fleet Admiral, I want the share of exact-duplicate prompts measured, so that I know whether a cache is worth building.
4. As the Fleet Admiral, I want the share of trivial requests measured with the rule written down, so that short-circuits are justified.
5. As the Fleet Admiral, I want to know what OmniRoute already does for caching and routing, so that nothing is rebuilt.
6. As the Fleet Admiral, I want every workstream off by default behind its own flag, so that turning one on is a deliberate act.
7. As the Fleet Admiral, I want each workstream reported with its own metric, sample size and date range, so that claims are checkable.
8. As a worker routed through OmniRoute, I want identical requests to reuse a prior answer, so that the same question is not paid for twice.
9. As a worker, I want a cache key that includes the model, system prompt, tool schema version and temperature, so that I never receive an answer meant for a different context.
10. As a worker, I want volatile fields such as timestamps and request IDs removed before keying, so that equivalent requests hit the cache.
11. As a worker, I want "two plus two" and "2+2" treated the same, so that math normalization raises hit rates.
12. As a worker, I want arithmetic answered by a safe parser, never by evaluating code, so that short-circuits cannot be exploited.
13. As a worker, I want fixed lookups answered from a config table, so that known facts never cost a model call.
14. As a worker, I want confirmations answered from templates only on an exact pattern match, so that a short-circuit never guesses.
15. As the Fleet Admiral, I want every short-circuit logged with its handler name, so that I can audit what bypassed the model.
16. As the Fleet Admiral, I want only opted-in call sites cached, and never a turn that triggers side-effecting tool calls, so that a cache never replays an action.
17. As a worker, I want semantically equivalent prompts to hit a semantic cache scoped per call site and model, so that paraphrases are cheap too.
18. As the Fleet Admiral, I want the semantic cache to reuse the embedding model the palace already runs, so that no new model is added.
19. As the Fleet Admiral, I want a false-positive audit log for semantic hits, so that wrong reuse is caught.
20. As the Fleet Admiral, I want routing rules with stable IDs, first match wins, falling through to today's behavior, so that routing is predictable.
21. As the Fleet Admiral, I want routing rules written as OmniRoute configuration, so that one system owns routing.
22. As a worker, I want identical in-flight requests to share one model call, so that a burst of duplicates costs once.
23. As the Fleet Admiral, I want bumping a source version to invalidate every cache entry tied to it, so that stale answers stop being served.
24. As the Fleet Admiral, I want tokens avoided per day and hit rates per call site on the Spend page or in fleetctl spend, so that savings are visible where I already look.
25. As the Fleet Admiral, I want added latency on a miss measured at p50 and p95, so that the layer does not slow normal requests.
26. As the Fleet Admiral, I want Claude and Antigravity subscriptions left on their own logins, so that the cost layer creates no subscription risk.
27. As an agent searching the palace, I want one search entry point that adds the new stages, so that every agent gets the same improved search.
28. As an agent, I want query expansion that keeps only terms close to the whole query and drops wrong-sense terms, so that expanded queries do not drift.
29. As an agent, I want the original query's results always kept when expansion runs, so that expansion can only add.
30. As an agent, I want expanded results merged by reciprocal rank fusion, so that ranking stays stable.
31. As an agent, I want drawers that assert a since-invalidated knowledge-graph fact pushed down, so that I am not told outdated facts.
32. As an agent, I want a drawer that gives a different object for the same subject and predicate as the current fact penalized, so that contradictions rank lower.
33. As an agent, I want negation mismatches penalized, so that "we do not use X" does not answer "do we use X".
34. As an agent, I want near-duplicate drawers kept from filling every top slot, so that results cover more ground.
35. As an agent, I want the same query to return the same ranked drawers every time, so that results are reproducible.
36. As the Fleet Admiral, I want the existing LLM rerank kept as a separate comparison mode, so that the new deterministic path can be judged against it.
37. As the Fleet Admiral, I want a 50-query test set of real questions, reviewed by me once, so that recall is measured on what I actually ask.
38. As the Fleet Admiral, I want a retrieval stage merged only if it raises recall at 5 or cuts contradicted results in the top 5, so that only proven stages ship.
39. As the Fleet Admiral, I want the knowledge graph filled automatically from drawers, so that facts become queryable without agents remembering kg_add.
40. As the Fleet Admiral, I want mining to process only new or changed drawers, so that each pass is cheap.
41. As the Fleet Admiral, I want deterministic patterns tried before any model, so that extraction is cheap and repeatable.
42. As the Fleet Admiral, I want entities, dates, numbers and predicates normalized to a fixed vocabulary, so that the graph does not fragment.
43. As the Fleet Admiral, I want unknown predicates and low-confidence or conflicting triples sent to a review queue, so that nothing wrong is written silently.
44. As the Fleet Admiral, I want nothing invalidated automatically, so that the graph never loses a fact without review.
45. As the Fleet Admiral, I want every mined triple to record its source drawer, so that I can trace any fact and B3 can use the link.
46. As the Fleet Admiral, I want extraction precision reported before recall on 100 drawers I help choose, so that a wrong fact costs more than a missing one.
47. As the Fleet Admiral, I want all MemPalace work on local branches of my fork, never pushed to the public project without my word, so that my changes stay mine.
48. As the Fleet Admiral, I want OmniRoute code changes on local branches only, never pushed to its third-party project without my word, so that upstream is not touched.
49. As the Fleet Admiral, I want workers to log their own mistakes in my master failure log with an estimated cost, so that waste stays visible.
50. As the Fleet Admiral, I want no em dashes in any prose, docs, comments or commit messages from this work, so that the house style holds.
51. As the Fleet Admiral, I want each commit to cite the QPU.js line range its idea came from, so that the lineage is recorded.
52. As the Fleet Admiral, I want none of QPU's jitter, random picks, output synonym swaps or fire-once blocking carried forward, so that caching and ranking stay deterministic.

## Implementation Decisions

- **Phase 0 gates everything.** One read-only Task covering FleetCommand, OmniRoute and MemPalace produces the report in the FleetCommand docs; build Tasks start per workstream only after the owner's go.
- **Workstream A lives in OmniRoute, not FleetCommand.** FleetCommand's only direct model call is the Decisions option suggester; worker spend is inside the harnesses, and the routable part passes through OmniRoute (StarFleet Command, on the Mac, HTTPS with the owner's local certificate authority). FleetCommand already connects to it and reads usage with the admin key.
- **Configuration before code.** OmniRoute already has a cache (dashboard Cache page and Cache settings); Phase 0 records what it does. A1 to A6 are built only where it falls short, in OmniRoute's own style.
- **A1 cache key:** a hash of the normalized prompt plus model, system-prompt hash, tool-schema version and temperature. Normalization trims, collapses whitespace, maps number words to digits and strips volatile fields.
- **A2 short-circuits** fire only on an exact pattern match; arithmetic uses a safe expression parser, never evaluation.
- **A3 exact cache** stores key, response, model, created, last hit, hit count, TTL and source version; opt-in per call site; never caches a turn with side-effecting tool calls.
- **A4 semantic cache** is scoped per call site and model and reuses the palace's embedding model. The library choice (OmniRoute's own cache, RedisVL, GPTCache or a small in-house index) is the owner's decision after Phase 0.
- **A5 router** is OmniRoute configuration: ordered rules with stable IDs, first match wins, default falls through.
- **A6 dedup and invalidation:** identical in-flight requests share one call; a source-version bump invalidates its entries.
- **Workstreams B and C live in the owner's MemPalace fork** (installed from his checkout, 3.12.0 base, ChromaDB backend, CPU embeddings) on new local branches. Never pushed upstream without his yes.
- **B1:** one search entry point that FleetCommand agents call instead of raw search; the new stages run after MemPalace's existing hybrid retrieval.
- **B2 expansion:** keep a term only if its embedding similarity to the whole query clears a threshold and it is not on that word's wrong-sense list; run original and kept expansions; merge by reciprocal rank fusion; original results always kept.
- **B3 contradiction penalty:** rerank score equals similarity minus a weighted contradiction score; signals cheapest first: asserts an invalidated triple, a different object for a current subject and predicate, negation mismatch. Lands after C5. A local NLI model is optional and flagged.
- **B4 diversity:** MMR on the final top k.
- **B5 determinism:** fixed weights from config, ties broken by drawer ID, no LLM in the default path.
- **C1 incremental:** track the last processed content hash per drawer.
- **C2 extraction:** deterministic patterns first ("X uses Y", "switched from X to Y", "decided to X", "X is a Y"), optional local model after; each candidate carries subject, predicate, object, valid_from, source drawer ID and confidence.
- **C3 normalization:** canonical entity IDs with an alias table, ISO dates, numbers with units, a fixed predicate vocabulary.
- **C4 review gate:** below-threshold, unknown-predicate or conflicting candidates go to a review queue; no automatic invalidation.
- **C5 provenance:** writes use MemPalace's own knowledge-graph add operation with the source drawer ID.
- **Glossary homes:** retrieval and mining terms (drawer, triple, contradiction penalty, sense filter) go in a new glossary in the MemPalace fork; cost-layer terms (cost layer, short-circuit, cache key) in OmniRoute's; FleetCommand's glossary stays FleetCommand-only.
- **Supervision:** workers bring unclear points to the First Mate; only the handoff's listed decisions go to the owner, each asked once.

## Testing Decisions

- A good test exercises external behavior at the seam and never internals: send a request, read the answer and the metrics; run a search, read the ranked drawer IDs; run a mining pass, query the graph.
- **Three seams, one per workstream:**
  - A: OmniRoute's OpenAI-style request endpoint, driven with recorded request samples; asserts hits, short-circuit answers, tokens avoided and that misses pass through unchanged.
  - B: the single search entry point in the MemPalace fork, driven by the reviewed 50-query test set; asserts recall at 5 and 10, contradicted results in the top 5, and identical ranked IDs across 10 runs.
  - C: the mining pass entry point against a throwaway palace seeded with the 100 labeled drawers; asserts triples written, precision, provenance on every triple and that conflicts land in review.
- **A2 correctness:** short-circuit answers are replayed against the model's answers on a sample; any difference fails.
- **Determinism tests** run each B and C path repeatedly and require identical output.
- **No test touches the real palace or a real provider:** throwaway palaces, fake providers, the same isolation rules FleetCommand's preload enforces.
- **Prior art:** FleetCommand's route and StarFleet tests (fake core, private servers, throwaway homes); MemPalace's own test suite in the fork for search and knowledge-graph behavior; OmniRoute's unit tests beside its cache dashboard.
- Pass bars marked "Set by the owner" in the handoff are set by the owner after Phase 0; none are guessed.

## Out of Scope

- Porting any QPU.js code (it does not parse; the main path returns nothing).
- QPU traffic sigils, `&automata` spawning, the invariant observer and image nodes.
- Confidence jitter, random picks among qualifiers, output synonym swaps, fan-out on the cost path, fire-once blocking.
- Replacing MemPalace storage, embeddings or palace hierarchy.
- Routing Claude Code or Antigravity subscriptions through OmniRoute.
- Pushing anything to the public MemPalace or OmniRoute projects without the owner's word.
- GitHub Actions of any kind; everything builds and checks locally.

## Further Notes

- Phase 0 is running (FleetCommand Task P8.SS1.SH1.T79). The P0.8 test set had only 8 real searches in 2,506 transcripts; the First Mate directed it to reach 50 with the owner's own past-event questions rewritten as searches, each row marked with its source, for the owner's one review.
- The palace is 26 GB and a full mine is running; Phase 0 and C's evaluation use read-only queries or throwaway palaces.
- The fleet's failure log is W:\Code\GitHub\PRMLLMLibrary\wiki\FAILURE-LOG.md (the handoff's C: path is a pointer only).
