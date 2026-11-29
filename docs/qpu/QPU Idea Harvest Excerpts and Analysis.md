# QPU Idea Harvest: Excerpts and Analysis

Nov 29, 2026 · @Prince Rehman Manjee

## Purpose and sources

QPU is worth mining for four retrieval ideas and three cost-layer ideas, but not worth porting as code. This doc collects the evidence for that verdict in one place: excerpts from the QPU design file, excerpts from the earlier Claude conversation that evaluated it, and a fresh line-by-line check of both.

The companion doc, [FleetCommand Handoff: QPU-Derived Improvements](https://claude.ai/artifact/HjzJBAVSdWPoxmNAdyZLX9), turns these findings into build tasks.

| Source | What it is | Status |
| --- | --- | --- |
| QPU.js (535 lines) | Prince's pseudocode schematic of the Quorum Processing Unit, written with JavaScript syntax for highlighting | Design sketch, not runnable |
| Prior conversation (65 lines) | Claude's evaluation of QPU for FleetCommand token savings and for MemPalace mining and search | Written without access to FleetCommand or MemPalace internals |

Line numbers below refer to QPU.js as uploaded. Excerpts are quoted exactly, including original spelling.

## QPU in one page

QPU is a deterministic pattern-matching engine with deliberate randomness layered on top: a hash table of pattern-to-action nodes, a scoring pass, and an orchestrator that varies the wording of what it returns. Each input runs this path, per `QPU()` at lines 12 to 43:

1. **Write to rolling memory.** The input lands in a `tempMem` section of the hash table, capped at 100,000 entries, with `pinInput()` exempting chosen entries from rollover (lines 18 to 23, 45 to 49).
2. **Fan out.** `fanOut()` creates synonym variants of the input from a thesaurus, filtered by an anti-thesaurus, over a random slice rather than the full list (lines 253 to 284).
3. **Normalize math.** `mathReplace()` swaps number and operator words for sigils, so "two plus two" and "2+2" both become `&n&op&n` (lines 286 to 302).
4. **Split into triples.** `relationalTriples()` assigns each variant to Subject, Predicate and Object tunnels, with four traffic sigils (`>` redirect, `?` gate, `^` feedback, `!` lock) altering the flow (lines 144 to 231).
5. **Resolve patterns.** `patternResolve()` pulls candidates from `NODETABLE`, scores each with `deepScan()`, adds jitter to uncertain ones, keeps scores above 60, removes structural duplicates, and picks one at random (lines 77 to 142).
6. **Enforce invariants.** `invariantEnforcer()` is a self-observer that defers corrections unless an emergency tripwire fires (lines 51 to 75).
7. **Execute.** `automata()` resolves `&` node sigils as macros, runs the steps, swaps random words for synonyms unless the node is `NOTOUCH`, and marks the node as fired for the session (lines 312 to 341).

The adaptive retrieval mode is the most transferable design choice. The file states it this way:

```text
the wildcard lookup should include cheap context scan. there iss an algorithm that examines a given input. determines if its better to pattern scan it
or context scan, or a hybrid of both. if its a context scan hash lookup uses a cheap context evaluation of inputs to give a sparse candidate set
```

(lines 357 to 358)

The scoring rule that rewards overlap and penalizes contradiction is stated in `deepScan()`:

```text
// confidence = clamp(normalize(sim - dis), 0, 100)   // dissimilarity SUBTRACTS
```

(line 398)

The anti-staleness intent, which is the part that conflicts with caching, is stated plainly:

```text
if action array contains multiple posssible actions to take select one stochastically (spinbotttle)
the point of duplicates is a simple anti staleness measure.
```

(lines 136 to 137)

The file also outlines reserved node sigils (`&calc`, `&LookUp`, `&ifThen`, `&automata` and others at lines 468 to 480), a thread pool of 8 for spawned automata (line 483), and an image-node plan using SDF parameters and RGB tunnels (lines 489 to 530). The image plan is out of scope for this handoff; the file itself defers it (line 512).

## Conversation excerpts: FleetCommand token optimization

The earlier verdict for FleetCommand was: adopt QPU's layering, build it from proven components, and leave QPU's code behind. The core recommendation:

> The useful move QPU embodies is a cheap deterministic layer that sits in front of the expensive model and answers whatever it can without calling it.

It named three jobs for that layer, in rough order of payoff:

> Semantic cache. Hash the incoming request, look for a prior match, return the stored answer on a hit.

> Router / intent gate. Use a pattern match to decide which agent, model, or tool should handle a request, instead of spending an LLM call just to classify it.

> Short-circuit the trivia. Greetings, confirmations, yes/no, and especially arithmetic and lookups (QPU's mathReplace and &calc ideas) never need a frontier model.

It rejected a direct port because QPU optimizes for varied output, not cheap repeatable output:

> Jitter, the spinbottle random pick, and the synonym swaps in automata all inject nondeterminism. A cache wants the opposite: same input, same key, same hit.

Its harvest list for FleetCommand:

- The hash-table router as the first stage (exact key, then fuzzy).
- "Fire once" bookkeeping, repurposed as cache invalidation and dedup.
- Math and lookup normalization so deterministic requests skip the model entirely.
- The sigil macro idea as a cheap local templating and tool-dispatch syntax, if FleetCommand needs one.

The conversation flagged its own limit: it reasoned without seeing how FleetCommand decides when to call a model or where its spend concentrates.

## Conversation excerpts: MemPalace mining and search

The earlier verdict was that QPU fits MemPalace better than FleetCommand, because memory retrieval rewards query broadening and structured extraction, which are QPU's strongest ideas.

On search, it endorsed QPU's two-stage shape:

> Its "cheap context scan to get a sparse candidate set, then deepScan to rerank" is the classic coarse recall then expensive rerank pattern that good retrieval systems use.

It reclassified `fanOut` from a cost to a feature in this setting, and singled out the anti-thesaurus:

> The genuinely clever bit is the anti-thesaurus / word-sense disambiguation ("human race" vs "running a race"), because naive expansion is what makes expanded queries drift.

It kept the contradiction penalty, mapping it to contradiction-aware reranking and MMR-style diversity selection. It dropped the randomness:

> Returning a random qualifying memory instead of the best one is the opposite of what a search layer should do.

On mining, it called `relationalTriples` the most on-target idea, since SPO extraction is how a knowledge graph gets built from raw text, while noting the parser itself was never implemented.

Its recommended modern mapping:

| QPU idea | Build it with |
| --- | --- |
| Coarse recall, then rerank | Vector search plus a reranker, with the dissimilarity penalty in the rerank |
| Query expansion with sense disambiguation | Keep the idea; drive it with embeddings rather than a flat thesaurus |
| Triple extraction | An open information extraction step feeding a graph |

As with FleetCommand, it had not seen MemPalace's internals: what it stores per item, or how a lookup works today.

## Verified defects in QPU.js

As written, the main path returns nothing even if every stub were filled in: defects 1 to 5 and 10 each stop it on their own. This list comes from a fresh read of the file for this doc. The earlier conversation mentioned "sequencing bugs I flagged earlier", but that earlier message was not in the pasted text, so these are not checked against it.

| # | Lines | Defect | Effect | Severity |
| --- | --- | --- | --- | --- |
| 1 | 18 | `hashWrite(inputPattern. "tempMem")` uses a period where a comma belongs | Syntax error; the file does not parse | Blocking |
| 2 | 25, 144 | `relationalTriples()` is `async` but is not awaited | `inputTunnels` is a Promise, so `inputTunnels[0]` is undefined | Blocking |
| 3 | 26, 77 | `patternResolve()` is `async` but is not awaited | `actionPacket` is a Promise: always truthy, `.length` undefined, so the loop never runs and `tempList` stays empty | Blocking |
| 4 | 27 to 33 | Even when awaited, `patternResolve()` returns one packet or `false`, not an array, so `actionPacket.length > 1` tests the packet, not the result count | A single matching tunnel is never buffered; tunnel 0 is resolved twice when the loop does run | Blocking |
| 5 | 26, 77, 89 | Called with two arguments, declared with one; `wildcard` at line 89 is never declared | ReferenceError on the first lookup | Blocking |
| 6 | 101 | Loop counter `i` is never declared | Implicit global in sloppy mode; ReferenceError in a module or strict mode | Major |
| 7 | 133, 308 to 310 | `jrand(0, aLen)` is inclusive of `aLen`, and `aLen` is the length before `duplicateCleanup()` shrinks the array | Some picks return `undefined` instead of an action | Major |
| 8 | 233 to 251, 113 | Jitter's floor check runs after the decrement and tests `=== 60`; the keep threshold is `> 60` | A score of exactly 60 falls up to 20 points; any jittered score that stops at 60 is then discarded | Minor |
| 9 | 157, 186 to 224 | Traffic sigils run before the tunnels are assigned, while all three are still `null` | Every `?` gate short-circuits; `>` copies `null`; `!S` or `!P` locks `null`, and line 226 then drops the triple | Blocking for sigil inputs |
| 10 | 253 to 302, 221, 429 | `fanOut()` and `mathReplace()` produce strings, but `relationalTriples()` reads `variant.extractedSubject` and `variant.tokens` | All fields are undefined, so line 226 filters out every variant; no SPO parser exists anywhere in the file | Blocking |
| 11 | 419 to 423 | Trim to 20, then a cap at 200 | The 200 cap can never fire; the comments at lines 127 to 128 give both numbers | Minor |
| 12 | 205 | `reflectQueue` is never declared | ReferenceError on any `^` sigil | Major |
| 13 | 113, 510, 515 | Text nodes need above 60; image nodes say "60 or higher" and "surpass 60" | Inconsistent thresholds across node types | Minor |
| 14 | 278 to 279 | Each variant swaps one word, first occurrence only | No multi-word combinations, despite the comment at line 264 | Minor |

Two items are design conflicts rather than bugs. Fire-once per session (lines 340, 355) means a node can answer a repeated question only once, which suits a chatbot and breaks a cache. `invariantEnforcer()` and `automata()` are pure pseudocode, so the file has no executable core to port.

## Checks on the prior conversation's claims

The FleetCommand advice holds up; the MemPalace advice overstated the gap, because upstream MemPalace already ships most of the "modern stack" the conversation proposed adding. MemPalace is a public, documented project, so this could have been checked at the time.

| Claim in the conversation | What the sources show | Verdict |
| --- | --- | --- |
| Semantic-cache libraries like GPTCache already package embedding-based caching | GPTCache uses embeddings and a vector store for similarity hits. Its README also says maintainers no longer add support for new APIs or models and recommends its get and set API ([GitHub](https://github.com/zilliztech/GPTCache)) | True, with a maintenance caveat |
| A small embedding model plus vector similarity is the established approach for a semantic cache | RedisVL's `SemanticCache` does exactly this, with distance thresholds, TTL and tag filters, but needs Redis 8 or Redis Cloud ([Redis docs](https://redis.io/docs/latest/develop/ai/redisvl/user_guide/how_to_guides/llmcache/)) | True |
| MemPalace should move to embeddings plus a vector store | MemPalace 3.12.0 (Nov 12, 2026) already uses vector search over verbatim drawers, ChromaDB by default, with Qdrant, pgvector, Milvus and exact SQLite backends ([PyPI](https://pypi.org/project/mempalace/)) | Already done upstream |
| Add a reranker | MemPalace has a "Hybrid v4" pipeline with keyword and temporal boosting, plus an optional LLM rerank over the top 20 sessions ([PyPI](https://pypi.org/project/mempalace/)) | Partly done; the contradiction penalty is still new |
| Feed SPO triples into a graph | MemPalace already has a temporal SPO knowledge graph in SQLite with add, query, invalidate and timeline ([docs](https://mempalace-docs.netlify.app/concepts/knowledge-graph)). The pages read do not say how triples get extracted | Graph exists; automatic extraction is the open gap |
| QPU's thesaurus approach "predates" embeddings | QPU is recent; the technique (thesaurus expansion) is older than embedding retrieval | Imprecise wording, same conclusion |

One thing remains unverified: whether Prince runs upstream MemPalace unchanged or a fork. The handoff makes this its first discovery task.

## Keep, adapt, drop

Seven QPU ideas carry forward; four are dropped outright. This is the reconciled list after the checks above.

| QPU idea | Where in QPU.js | Decision | Target | Why |
| --- | --- | --- | --- | --- |
| Exact key, then fuzzy lookup, chosen adaptively | 89 to 99, 357 to 361, 372 to 386 | Keep | FleetCommand pre-filter | Cheapest possible hit path before any model call |
| Math and lookup normalization | 286 to 302, 472 | Keep | FleetCommand short-circuit | Deterministic requests skip the model entirely |
| Pattern-to-action nodes with stable IDs | 94 to 95 | Adapt | FleetCommand router rules | Intent routing without an LLM classification call |
| Fire-once bookkeeping | 340, 355 | Adapt | Cache dedup and invalidation | Inverted: track what was served, do not block repeats |
| Anti-thesaurus sense filter | 255 to 257, 273 to 274 | Keep | MemPalace query expansion | Stops expanded queries from drifting to the wrong sense |
| Similarity minus dissimilarity | 80 to 83, 388 to 400 | Keep | MemPalace rerank | The one rerank signal upstream does not already have |
| SPO triple extraction | 144 to 231 | Adapt | MemPalace knowledge graph | The graph exists; filling it automatically does not |
| Confidence jitter | 106, 233 to 251 | Drop | None | Breaks cache keys and ranked results |
| Random pick among qualifiers | 133 to 137 | Drop | None | Returns a random answer instead of the best |
| Output synonym swaps | 315 to 339 | Drop | None | Changes stored answers on every serve |
| Input fan-out on the cost path | 253 to 284 | Drop for FleetCommand | None | Multiplies work per request; keep it only inside retrieval |

Out of scope for now: traffic sigils, `&automata` spawning, the invariant observer and the image-node plan. None has a runnable definition yet, and none is needed for the seven kept ideas.
