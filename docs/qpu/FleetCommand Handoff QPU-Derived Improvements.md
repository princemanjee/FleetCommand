# FleetCommand Handoff: QPU-Derived Improvements

Nov 29, 2026 · the owner

## Mission and scope

Build three improvements derived from QPU: a cost layer in front of FleetCommand's model calls, a contradiction-aware retrieval stage for MemPalace, and automatic triple mining into MemPalace's existing knowledge graph. Background, excerpts and the defect list are in [QPU Idea Harvest: Excerpts and Analysis](https://claude.ai/artifact/34YxxbTQGYF77Y36ZErmCa).

**In scope**

- Workstream A: FleetCommand cost layer (exact cache, semantic cache, deterministic short-circuits, rule router).
- Workstream B: MemPalace retrieval additions (sense-filtered query expansion, dissimilarity penalty in rerank).
- Workstream C: MemPalace mining addition (SPO extraction from drawers into the existing knowledge graph).

**Out of scope**

- Porting any QPU.js code. It does not parse (line 18) and its main path returns nothing.
- QPU traffic sigils, `&automata` spawning, the invariant observer, and image nodes.
- Replacing MemPalace's storage, embeddings or palace hierarchy. These already exist upstream.

**Unknown when this was written** (Phase 0 resolves each)

- FleetCommand's language, how it calls models, and where its token spend concentrates.
- Whether MemPalace runs as upstream 3.12.0 or a fork, and which backend and embedding model it uses.
- How OmniRoute already routes requests, which may overlap Workstream A's router.

## Ground rules for agents

Every agent working this handoff follows these rules; they exist because earlier sessions broke them.

1. **Measure before claiming.** No savings, hit rate, recall or line count goes in a report unless it was measured on this run. Estimates are labeled as estimates.
2. **Discover before building.** Phase 0 runs first. If a capability already exists in FleetCommand, OmniRoute or MemPalace, configure it instead of rebuilding it.
3. **Deterministic by default.** Same input, same cache key, same ranked output. No jitter, random picks or output rewording anywhere in these workstreams.
4. **No QPU code.** Implement from the ideas. Cite the QPU.js line range an idea came from in the commit message or PR description.
5. **Do not fork MemPalace casually.** Prefer its plugin points, MCP tools, config and backend interface. A change to upstream code needs the owner's yes first.
6. **Ask when intent is unclear.** If a task can be read two ways, stop and ask the owner rather than picking one.
7. **Report what was done, not what was intended.** If a step was skipped or partial, say so plainly.
8. **Log your own mistakes.** Append each one to the owner's central error log (C:\\sample\\.claude\\FAILURE-LOG.md) the moment it is noticed, with date, project, what was claimed, what was true and the cause.
9. **No em dashes** in any prose, docs, comments or commit messages.

## Phase 0: discovery before building

Phase 0 produces one written report and no code; Workstreams A to C do not start until the owner has read it. Each task names what to record.

- [ ] **P0.1 FleetCommand call map.** Find every place FleetCommand sends a request to a model. Record the language, the client library, the model per call site, and whether a request passes through OmniRoute.
- [ ] **P0.2 Spend profile.** From logs or a 7-day sample, record requests and tokens per call site and per model. Rank call sites by tokens. If no logs exist, add request logging first and say so.
- [ ] **P0.3 Repeat rate.** On the same sample, count exact-duplicate prompts after whitespace and case normalization. This number decides whether Workstream A is worth building.
- [ ] **P0.4 Trivial share.** Count requests that are greetings, confirmations, yes/no, arithmetic or fixed lookups. Record the rule used to classify them.
- [ ] **P0.5 OmniRoute overlap.** Check the installed OmniRoute version and config for routing strategies, prompt compression and any response or semantic cache. A third-party listing describes a Redis-backed semantic cache, but the part of the README read for this handoff did not mention one. Record what is actually present and enabled.
- [ ] **P0.6 MemPalace build.** Record the version, whether it is upstream or a fork, the backend, the embedding model, and whether "Hybrid v4" and LLM rerank are on for normal `mempalace search`.
- [ ] **P0.7 Knowledge graph state.** Count triples in the knowledge graph and record how existing ones were added (manual `kg_add`, an agent, or automatic). Check the installed source for any existing triple extraction before Workstream C.
- [ ] **P0.8 Retrieval baseline.** Build a test set of at least 50 real queries the owner would ask MemPalace, each with the drawer IDs that should come back. Record recall at 5 and recall at 10 with current settings. The owner reviews the set before it is used.

The report ends with a go or no-go recommendation per workstream, based on P0.3, P0.4, P0.5 and P0.8.

## Workstream A: FleetCommand cost layer

A thin layer runs before every model call and answers what it can without one; anything it cannot answer passes through unchanged. Source ideas: QPU.js lines 89 to 99 and 357 to 361 (exact then fuzzy lookup), 286 to 302 and 472 (math normalization), 94 to 95 (pattern nodes), 340 and 355 (fire-once).

Build order follows Phase 0: start with whichever of A2, A3 or A5 covers the most tokens in P0.2 to P0.4. A1 comes first regardless, since the others depend on it.

&#91;embedded content: cost layer request path · 3 checks before the model\]

A hit at A2, A3 or A4 ends the request; only a miss on all three reaches the router and a model.

- [ ] **A1 Normalizer and cache key.** Produce a canonical request: trimmed, whitespace collapsed, number words mapped to digits, volatile fields (timestamps, request IDs) removed. The key is a hash of the normalized prompt plus model, system-prompt hash, tool-schema version and temperature. A key that ignores context will serve wrong answers.
- [ ] **A2 Deterministic short-circuits.** Handlers for arithmetic (a safe expression parser, never `eval`), fixed lookups from a config table, and template replies for confirmations. A handler fires only on an exact pattern match. Every short-circuit is logged with the handler name.
- [ ] **A3 Exact cache.** Local SQLite table: key, response, model, created, last hit, hit count, TTL, source version. Cache only call sites that opt in, and never a turn that triggers tool calls with side effects.
- [ ] **A4 Semantic cache.** Embedding similarity over prior prompts, scoped per call site and model. Reuse the embedding model MemPalace already runs locally (P0.6) rather than adding one. Tune the threshold on labeled pairs from P0.3 and keep a false-positive audit log. Library choice is a decision for the owner.
- [ ] **A5 Rule router.** Ordered pattern-to-target rules, each with a stable ID, first match wins, default falls through to today's behavior. If OmniRoute already routes these calls (P0.5), write rules as OmniRoute config instead.
- [ ] **A6 In-flight dedup and invalidation.** QPU's fire-once idea, inverted: identical requests in flight share one model call; bumping a source version invalidates every entry tied to it.

Each task ships behind its own config flag, off by default, with a metric for hits and tokens avoided.

## Workstream B: MemPalace retrieval

Add two things upstream MemPalace does not have: sense-filtered query expansion and a contradiction penalty in reranking. Vector search, keyword and temporal boosting, and an optional LLM rerank already exist in MemPalace 3.12.0 ([PyPI](https://pypi.org/project/mempalace/)), so nothing here replaces them. Source ideas: QPU.js lines 253 to 284 (fan-out with anti-thesaurus) and 80 to 83, 388 to 400 (similarity minus dissimilarity).

- [ ] **B1 Wrapper, not a fork.** Build both stages as a post-retrieval layer that calls MemPalace through its Python API or MCP tools. Expose it as one search entry point FleetCommand agents call instead of raw `mempalace search`.
- [ ] **B2 Sense-filtered expansion.** Generate candidate expansion terms for each query. Keep a term only if its embedding similarity to the whole query clears a threshold and it is not on that word's wrong-sense list (QPU's anti-thesaurus, e.g. "race" as contest vs "race" as people). Run the original and kept expansions, then merge results by reciprocal rank fusion. The original query's results always stay in the set.
- [ ] **B3 Contradiction penalty.** Rerank score = similarity minus a weighted contradiction score. Signals, cheapest first: a drawer asserting a knowledge-graph triple that has since been invalidated; a different object for the same subject and predicate as the current fact; negation mismatch. The triple signals need C5's drawer-to-triple links, so B3 lands after C5. A small local NLI model is optional and gated behind a flag.
- [ ] **B4 Diversity.** Apply MMR to the final top k so near-duplicate drawers do not fill every slot.
- [ ] **B5 Determinism.** Fixed weights from config, ties broken by drawer ID, no LLM in the default path. The existing LLM rerank stays available as a separate mode for comparison.

Every stage is measured against the P0.8 baseline. A stage that does not raise recall at 5 or cut contradicted results in the top 5 is not merged.

## Workstream C: MemPalace mining

Fill MemPalace's existing temporal knowledge graph automatically from drawers, with every triple traced to its source. The graph already stores subject, predicate, object and a validity window ([docs](https://mempalace-docs.netlify.app/concepts/knowledge-graph)); the pages read for this handoff do not say how triples get in, so P0.7 must confirm nothing like this exists. Source ideas: QPU.js lines 144 to 231 (SPO tunnels) and 286 to 302 (normalization before storage).

- [ ] **C1 Incremental pass.** Process only drawers whose content hash is new or changed since the last run. Record the last processed hash per drawer.
- [ ] **C2 Extraction, cheapest first.** Deterministic patterns for common statements ("X uses Y", "switched from X to Y", "decided to X", "X is a Y"), then an optional local model for what patterns miss. Each candidate carries subject, predicate, object, `valid_from`, source drawer ID and a confidence score.
- [ ] **C3 Normalization.** Canonical entity IDs with an alias table, ISO dates, numbers with units, and a fixed predicate vocabulary. An unknown predicate goes to review rather than into the graph.
- [ ] **C4 Review gate.** Only candidates above a confidence threshold are written. Anything below it, or anything that conflicts with a current triple, goes to a review queue. Nothing is invalidated automatically.
- [ ] **C5 Write with provenance.** Use MemPalace's own knowledge-graph add operation and store the source drawer ID with each triple. Workstream B3 depends on that link.

Extraction is evaluated on 100 hand-labeled drawers chosen with the owner. Precision is reported before recall, because a wrong fact in the graph costs more than a missing one.

## Do not port

These QPU behaviors stay out of every workstream, because each one breaks caching or ranked retrieval.

| QPU behavior | QPU.js lines | Why it stays out |
| --- | --- | --- |
| Confidence jitter | 106, 233 to 251 | Same input gives different scores, so cache keys and rankings drift |
| Random pick among qualifying actions | 133 to 137 | Serves a random answer instead of the best one |
| Synonym swaps in output | 315 to 339 | Stored answers change on every serve |
| Fan-out on the cost path | 253 to 284 | Multiplies work per request; allowed only inside B2 |
| Node fires once per session | 340, 355 | Blocks repeat answers, the exact thing a cache exists to serve |
| Any QPU.js code | whole file | Does not parse, and the main path returns nothing (see defects 1 to 5 and 10 in the companion doc) |

## Acceptance criteria and metrics

A task is done only when its metric is measured on real traffic or the P0.8 test set and beats the Phase 0 baseline. Numeric pass bars are left for the owner to set once the baseline exists; none are guessed here.

| Area | Metric | How it is measured | Pass bar |
| --- | --- | --- | --- |
| A, all | Tokens avoided per day | Sum of tokens the layer answered without a model call, from A's metrics | Set by the owner after P0.2 |
| A3, A4 | Cache hit rate | Hits divided by eligible requests, per call site | Set by the owner after P0.3 |
| A4 | False-positive rate | Manual audit of a random 50 semantic hits per week | Set by the owner; zero tolerance on side-effect call sites |
| A2 | Short-circuit errors | Handler answers that differ from the model's answer on a replayed sample | Zero |
| A, all | Added latency on a miss | p50 and p95 before and after, same sample | Set by the owner |
| B | Recall at 5 and at 10 | P0.8 test set, before and after each stage | Higher than baseline, or the stage is not merged |
| B3 | Contradicted results in top 5 | Count of drawers asserting invalidated facts in the top 5, P0.8 set | Lower than baseline |
| B, all | Determinism | Same query run 10 times returns the same ranked IDs | Identical every run |
| C | Triple precision | Correct triples divided by triples written, on the 100 labeled drawers | Set by the owner |
| C | Provenance coverage | Share of new triples carrying a source drawer ID | 100% |

Every report states the sample size and the date range it covers.

## Decisions for the owner

Five choices are his to make; agents stop and ask at each one rather than choosing.

- [ ] **Go or no-go per workstream** after reading the Phase 0 report.
- [ ] **Semantic cache library for A4:** RedisVL `SemanticCache` (needs Redis 8 or Redis Cloud), GPTCache's get and set API (maintainers no longer add support for new APIs or models), OmniRoute's own cache if P0.5 finds one, or a small in-house index on MemPalace's embedding model.
- [ ] **Where the router lives:** FleetCommand rules or OmniRoute config, depending on P0.5.
- [ ] **Upstream changes to MemPalace:** whether B or C may ever modify MemPalace itself, or must stay a wrapper.
- [ ] **Pass bars** for every metric marked "Set by the owner" in the acceptance table.

## Sources

- [GPTCache on GitHub](https://github.com/zilliztech/GPTCache)
- [RedisVL: Cache LLM Responses](https://redis.io/docs/latest/develop/ai/redisvl/user_guide/how_to_guides/llmcache/)
- [MemPalace on PyPI](https://pypi.org/project/mempalace/)
- [MemPalace knowledge graph docs](https://mempalace-docs.netlify.app/concepts/knowledge-graph)
- [OmniRoute on GitHub](https://github.com/diegosouzapw/OmniRoute) (first 100,000 characters of the README read)
- [OmniRoute listing on Unraid](https://ca.unraid.net/apps/omniroute-0xaw9j90ngrts1) (third-party description of a semantic cache)
