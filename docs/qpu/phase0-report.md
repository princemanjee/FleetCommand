# QPU Phase 0 report

Task P8.SS1.SH1.T79, written 2026-11-29. Scope: discovery only, no code changed in any repo. Handoff: [FleetCommand Handoff QPU-Derived Improvements.md](FleetCommand%20Handoff%20QPU-Derived%20Improvements.md).

Sample window for every traffic number below: 2026-11-22 00:00 to 2026-11-29 (local time, the day of writing included). Every number was measured on this run unless it is labelled an estimate.

Owner decisions this report follows (2026-11-29): Workstream A is OmniRoute, not a layer inside FleetCommand. MemPalace work (B and C) happens in the owner's fork on local branches, never pushed upstream.

## Summary

| Item | Finding |
| --- | --- |
| P0.1 | FleetCommand (TypeScript on Bun, plain `fetch`, no SDK) makes one kind of production model call, the decision-option suggester. It goes straight to a provider (oMLX first), not through OmniRoute. |
| P0.2 | OmniRoute served 0 real requests in the window (320 rows, all its own health probes, 0 tokens). The fleet's real spend is Claude Code sessions whose calls never reached OmniRoute: 11,347 requests, 2.33 billion tokens, 98.2% of them cache reads. FleetCommand's own suggester made 4 calls. |
| P0.3 | Not measurable at OmniRoute (no prompt bodies stored, no traffic). On Claude Code user turns: 26.1% exact repeats, but 152 of the 190 repeats are one automated nudge; human-typed repeats are 38 of 575 (6.6%). |
| P0.4 | 14 of 727 user turns (1.9%) are trivial by the rule below. |
| P0.5 | OmniRoute v3.8.54 already has an exact cache (on), a semantic cache (off), prompt compression (off), in-flight dedup and 20+ routing strategies (no combos configured). |
| P0.6 | MemPalace 3.12.0, editable install from the fork, chroma backend, `all-MiniLM-L6-v2` on CPU. Normal search is vector plus BM25 hybrid (0.6 / 0.4). "Hybrid v4" and LLM rerank exist only in the benchmark scripts. |
| P0.7 | The knowledge graph holds 0 triples and 0 entities. No automatic extraction runs; one unused plugin point exists for it. |
| P0.8 | 50-query draft test set for the owner's single review: `p0.8-test-set.md` (kept off the site). 6 rows are the only real agent palace searches in 2,506 transcripts; 44 are the owner's own past-event questions rewritten as searches (First Mate's decision). 87 expected drawer IDs, each read back. Baseline not run, by instruction. |

## P0.1 FleetCommand call map

Language: TypeScript, run by Bun. Client: the built-in `fetch`, OpenAI-compatible `/chat/completions` bodies. No model SDK is used anywhere in `src/`.

| Call site | What it is | Model | Through OmniRoute? |
| --- | --- | --- | --- |
| `src/decision-options.ts` `ask()` (called by `suggestOptions`, `ensureOptions`, wrapped by `src/decision-suggest-cache.ts`) | Suggests 2 to 4 options for a decision that has fewer than two. `max_tokens` 4000. | The first model the provider lists at call time. Providers are tried in order: the free oMLX route first, then each other configured provider. | No. It calls each provider's own base URL (`reachProvider`), with an SSH tunnel when the provider is on another Sector. |
| `src/providers.ts` `completeThroughGateway()` (from `fleetctl route provider complete`) | Operator test call: "Reply with the single word: ready", `max_tokens` 32. | `<provider>/<model>` given or first listed. | Yes, by design: it posts to the gateway URL. Manual only. |
| `src/dev-gate4.ts` | Test harness for dev gate 4 (stand-in harness posts to `ANTHROPIC_BASE_URL/v1/messages`; a fake provider). | Test fixtures. | Test only, not production traffic. |

Everything else that spends tokens is the agents themselves (Claude Code, Codex) that FleetCommand launches. Their model traffic is made by the agent harness, not by FleetCommand code. FleetCommand can route a launched agent through OmniRoute (`src/route.ts`, default gateway `http://127.0.0.1:20128`), but in the window no worker was routed (P0.2).

The suggester already has a cache: `src/decision-suggest-cache.ts` keeps answers in `decision-suggestions.json` in the fleet home, so a screen refresh never asks again.

## P0.2 Spend profile

### OmniRoute (Mac, port 20128)

Read from a copy of `~/.omniroute/storage.sqlite` (table `call_logs`) taken to `/tmp` on the Mac; SELECT only; the copy was deleted afterwards.

| Group | Requests | Tokens | Cost |
| --- | --- | --- | --- |
| Health probes to ollama-local (200) | 164 | 0 | none recorded |
| Health probes to oMLX (200) | 145 | 0 | none recorded |
| Health probes to oMLX (401) | 11 | 0 | none recorded |
| Total | 320 | 0 | 0 |

All 320 rows are OmniRoute's own `/api/providers/test` probes (model `connection-test`), about two per hour, with no key name, session tag or combo. The only real requests ever logged are 4 smoke tests on 2026-11-13, outside the window. The one current API key (`lan-clients`) has never been used. So there is no per-worker or per-route spend at OmniRoute to rank.

`fleetctl spend --period 7d` could not read the gateway either: the local gateway on this PC is not running, and the Mac's answers 401 because no `starfleet-admin` secret is saved. Nothing was changed to get past that.

Request logging at OmniRoute:

- On, metadata only: every request writes a `call_logs` row (model, provider, tokens, key, combo, session tag), plus `usage_history` and `~/.omniroute/logs/application/app.log`. Retention 7 days (default in `src/lib/logEnv.ts`).
- Off, prompt and response bodies: `request_detail_logs` has 0 rows and `has_request_body` is 0 on every row. The stored setting `call_log_pipeline_enabled` (namespace `settings`, table `key_value`) is `0`.
- To enable (not done): set `ENABLE_REQUEST_LOGS=true` in OmniRoute's environment, which overrides the stored value (`src/lib/logEnv.ts`, `resolveCallLogPipelineEnabled`), or use the detailed-logs toggle in the dashboard. Without bodies, P0.3 and P0.4 cannot be measured at the gateway.

### The fleet's real spend: agent session logs

Source: the Claude Code and Codex session logs, read the way `fleetctl usage` reads them, plus a per-project tally of the Claude Code logs (176 log files, assistant messages deduped by message and request ID).

| Measure | Value |
| --- | --- |
| Requests (assistant messages) | 11,347 |
| Tokens, all kinds | 2,328,238,905 (per-project tally); `fleetctl usage` gives 2,349,012,857 for the same days |
| Cache reads | 2,287,328,205 (98.2% of the tally, the same share as `fleetctl usage`) |
| Cache writes | 34,659,269 |
| Output | 6,227,972 |
| Uncached input | 23,459 |
| Cost | $4,053.57, an estimate from `fleetctl usage`'s list-price table, not a bill |
| Codex | 29,494 tokens on one day (2026-11-27), local model, $0 |

By model (Claude Code):

| Model | Requests | Tokens | Share |
| --- | --- | --- | --- |
| claude-opus-5-5 | 9,240 | 2,028,897,254 | 87.1% |
| claude-sonnet-5-5 | 1,789 | 235,792,550 | 10.1% |
| claude-fable-5-2 | 256 | 58,951,104 | 2.5% |
| claude-haiku-5-5 | 56 | 4,597,997 | 0.2% |

By worker (project folder, top 10 of 111):

| Worker | Requests | Tokens |
| --- | --- | --- |
| firstmate `projects/FleetCommand` | 1,811 | 434,721,292 |
| FleetCommand `.fleet/home/first-mate` (First Mate) | 1,147 | 308,681,210 |
| berth `cmd-P8.SS1.SH1.T10` | 713 | 295,855,583 |
| fleet home `first-mate` (AppData) | 1,207 | 212,830,757 |
| berth `cmd-P8.SS1.SH1.T65` | 220 | 62,954,166 |
| firstmate (root) | 282 | 60,024,672 |
| berth `cmd-P8.SS1.SH1.T48` | 218 | 46,850,773 |
| berth `cmd-P8.SS1.SH1.T50` | 215 | 40,543,714 |
| berth `cmd-P8.SS1.SH1.T73` | 144 | 37,012,850 |
| berth `cmd-P8.SS1.SH1.T52` | 161 | 34,195,297 |

The four First Mate folders in this table (firstmate projects/FleetCommand, firstmate root, and the two first-mate homes) together are 43.6% of all tokens. Spend is driven by long agent contexts re-read on every turn, which the provider's prompt cache already discounts.

### FleetCommand's own call site

`decision-suggestions.json` holds 4 entries, all answered, all on 2026-11-26 (07:43 to 11:08 UTC). Token counts for them are not recorded anywhere (no logging on that path, and the providers it reached are local). By request count the suggester is 4 against 11,347 agent requests.

## P0.3 Repeat rate

At OmniRoute: not measurable. No prompt bodies are stored and no real requests arrived in the window.

On the agent traffic, where the spend is, a whole request can never repeat exactly: each one carries the full conversation so far. The closest measurable thing is the user turn that starts each agent step. Measured on all 727 user-typed turns in the window (tool results, slash commands, system reminders and task notifications left out), normalized by collapsing whitespace and lowercasing:

| Measure | Value |
| --- | --- |
| User turns | 727 |
| Distinct after normalization | 537 |
| Turns that repeat an earlier one | 190 (26.1%) |
| Of those, the automated "you have gone 45 minutes without a result" nudge | 152 |
| Human-typed repeats | 38 of 575 (6.6%) |

The top human repeats are short instructions ("commit push and merge work" 8, "yes" 6, "status?", "go", "accepted", "merge and push" 3 each). None of these can be answered from a cache, because the right answer depends on the session's state, not the words.

## P0.4 Trivial share

Rule (normalized text, 40 characters or fewer, first match wins):

- greeting: `^(hi|hello|hey|yo|good (morning|afternoon|evening)|thanks|thank you|thx|ty)[.!]*$`
- confirmation or yes/no: `^(yes|y|yep|yeah|ok|okay|k|sure|go|go ahead|do it|continue|proceed|approved?|lgtm|done|no|n|nope|stop|keep going|carry on)[.!]*$`
- arithmetic: `^[\d\s+\-*/().^%=?]+$` or `^what is [\d\s+\-*/().^%]+\??$`
- fixed lookup: no rule; no fixed lookup table exists to match against.

Result: 14 of 727 user turns (1.9%): 13 confirmations, 1 arithmetic, 0 greetings. In an agent session a confirmation is not a request to answer locally: "yes" tells the agent to carry out the step it proposed, so a short-circuit reply would be wrong.

At OmniRoute: not measurable (no bodies, no traffic).

## P0.5 OmniRoute overlap

Runtime: `~/OmniRoute-runtime` on the Mac, `node bin/omniroute.mjs serve`, port 20128. Installed version v3.8.54 (`package.json`, `.omniroute-release-tag`, git HEAD `1c880c5c Release v3.8.54`). The source checkout `~/Documents/GitHub/OmniRoute` is on branch `release/v3.8.52` at `c754707d0e`, so the runtime is two patch releases ahead of the source. `/api/version` needs a login (401) and was not used.

Settings live in the `key_value` table of `~/.omniroute/storage.sqlite`; defaults in `src/types/databaseSettings.ts`.

| Feature | Present | Enabled now | Values and notes | Source (runtime tree) |
| --- | --- | --- | --- | --- |
| Exact response cache (semantic cache layer 1) | Yes | Yes | Max 100 entries (default 1000), TTL 30 min. Caches only requests that set `temperature: 0`. Table `semantic_cache` has 0 rows; lifetime 0 hits, 4 misses. | `src/lib/semanticCache.ts`, `open-sse/handlers/chatCore/semanticCache.ts` |
| Vector semantic cache (layer 2, memory or Redis) | Yes | No | Backend memory, threshold 0.8, embedding provider `lemonade` (not set up), Redis URL empty; no Redis on the Mac. | `open-sse/services/cache/semanticCacheManager.ts`, `redisVectorStore.ts` |
| Provider prompt caching | Yes | Yes | Strategy `auto`; client cache markers kept (`auto`). | `open-sse/services/compression/cachingAware.ts` |
| Idempotency window | Yes | Always on | 5 seconds. | `src/lib/idempotencyLayer.ts` |
| In-flight duplicate merging | Yes | Yes | In memory, one process. | `open-sse/services/requestDedup.ts` |
| Prompt compression | Yes | No | Master switch off, default mode off; a "Standard Savings" compression combo exists. | `open-sse/services/compression/` |
| Routing strategies | Yes | None configured | 20+ strategies (priority, weighted, round-robin, cost-optimized, auto with rules, cost and latency modes, intent and complexity routing). Combo and routing-rule tables are empty. | `src/shared/constants/routingStrategies.ts`, `open-sse/services/combo/`, `intentClassifier.ts`, `autoCombo/complexityRouter.ts` |
| Greeting or arithmetic short-circuit | Partial | n/a | The intent classifier tags greetings as simple and can route them to a cheaper model. Nothing answers them locally. | `intentClassifier.ts` |

Against the handoff's Workstream A: A3 (exact cache), A4 (semantic cache, including the Redis option the third-party listing described), A5 (rule router) and A6 (in-flight dedup) already exist in OmniRoute. A2 (deterministic short-circuits) does not. Provider connections are all local (ollama-local and oMLX active, lm-studio inactive).

## P0.6 MemPalace build

| Item | Finding | Evidence |
| --- | --- | --- |
| Version | 3.12.0 | `pyproject.toml`; `mempalace.__version__` |
| Upstream or fork | The owner's clone at `W:\Code\Github\mempalace`, editable install into the `mempalace` venv. Branch `fix/extract-mode-honors-project-config`, HEAD `027b0754` ("Miner changes in progress ... saved locally 2026-11-29") on top of upstream merge `84582fb0`. Its only remote is upstream `MemPalace/mempalace`. | `git log`, `git remote -v`, `mempalace.__file__` |
| MCP server | `mempalace-mcp.exe` from that venv (stdio) | Claude Code MCP config |
| Palace | `W:\Mempalace\palace`; `chroma.sqlite3` is 27,777,875,968 bytes (25.9 GiB, the "26 GB"); 33 GB on disk with segment folders | `config.json` `palace_path`, `ls`, `du` |
| Backend | chroma (chromadb 1.5.9) | palace layout, `pip list` |
| Embedding model | `minilm` = `all-MiniLM-L6-v2`, 384 dimensions, for drawers and closets | `palace/mempalace_embedder.json`, `mempalace/embedding.py` |
| Device | CPU: plain `onnxruntime` 1.31.1 is installed, not `onnxruntime-gpu` | `pip list` |
| Normal `mempalace search` | Vector candidates (top `n_results x 4`, strategy `vector`), then hybrid rerank with BM25, weights 0.6 vector / 0.4 BM25 (defaults; no `MEMPALACE_HYBRID_*` override set) | `searcher/query.py`, `searcher/ranking.py`, `config.py` |
| "Hybrid v4" | Not in normal search. It is `build_palace_and_retrieve_hybrid_v4` in `benchmarks/longmemeval_bench.py` only. | grep over `mempalace/` and `benchmarks/` |
| LLM rerank | Not in normal search. `llm_rerank` exists in the benchmark scripts, off by default (`llm_rerank_enabled=False`). | `benchmarks/longmemeval_bench.py` |

Palace size from `mempalace_status` (took over 120 seconds while the mine runs): 3,942,317 drawers in 22 wings, the largest `firstmate` (2,055,155) and `pc_code` (1,494,904); it reports backend chroma, embedding device cpu, serving mempalace 3.12.0 with chromadb 1.5.9. It also reported that the shared MemPalace hub was not running, so the calling session loaded the palace index itself; anyone running B or C should check the hub is up first.

Already in the source and relevant to Workstream B3: `mempalace/fact_checker.py` checks text against the knowledge graph for `relationship_mismatch` and `stale_fact` (a fact the graph marks closed). That is the triple signal B3 describes; it needs triples to exist (P0.7).

## P0.7 Knowledge graph state

| Measure | Value |
| --- | --- |
| Entities | 0 |
| Triples | 0 |
| Current / expired facts | 0 / 0 |
| Relationship types | none |

Evidence: `mempalace_kg_stats` (read-only path, `read=True`), and no `knowledge_graph.sqlite3` file exists in the palace folder, beside it, or at the legacy `~/.mempalace` path. So no triple was ever added, by hand, by an agent or automatically.

Existing extraction in the installed source:

- Mining writes no triples. `mempalace mine` passes the graph to source adapters, and an adapter that declares `supports_kg_triples` may call `add_triple` (`mempalace/sources/context.py`, RFC 002). No adapter in the tree declares it. This is the plugin point Workstream C can use without changing MemPalace.
- `kg_extract` / `kg-extract` is referenced in `mempalace/cli/_hub.py` and one test, but no command line parser defines it. It is a leftover, not a feature.
- `KnowledgeGraph.seed_from_entity_facts` bootstraps people from `fact_checker.ENTITY_FACTS`; only tests call it.
- The Hermes integration (`mempalace/integrations/hermes/__init__.py`) mirrors that agent's memory writes as `user asserted <text>` triples. It is not used here (graph is empty).
- `general_extractor.py` classifies text into decisions, preferences, milestones, problems and emotional notes by pattern; it produces drawers, not triples.
- The schema already has `source_drawer_id`, `adapter_name`, `confidence` and the validity window, so C5's provenance needs no schema change.

Confirmed: no automatic triple extraction runs today.

## P0.8 Retrieval baseline

Draft test set: `p0.8-test-set.md` (kept off the site), 50 rows, for the owner to review once.

- 2,506 session transcripts were scanned (2,350 under `~/.claude/projects`, 156 under `W:\TRANSCRIPTS`), plus the non-JSONL exports there and `~/.codex/sessions`.
- They hold only 6 real palace searches (5 CLI calls on 2026-11-18, 1 MCP call on 2026-11-28), all issued by agents, 3 because the owner asked. A second, independent grep found the same handful. These are rows 1 to 6, marked "agent search".
- To reach 50, the First Mate decided (supervisor message 0001) to add the owner's own past-event questions from the transcripts, rewritten as palace queries. A narrow past-event filter matched 57 typed owner lines and a broader question filter 325, read by hand; about 55 were shortlisted and 42 kept. With the owner's two phrasings of the agent searches, 44 rows are marked "owner question", each with his original line.
- Expected drawer IDs (1 to 5 per row, 87 in all) were found with reworded read-only searches, never by copying the row's own top results, and every one was read back with `mempalace_get_drawers` (0 errors). Two were spot-checked again for this report. Confidence: 36 high, 12 medium, 2 low.
- Left out on purpose: personal contact details, secrets, and legal, family or health matters.

Limits the owner should know before the baseline:

- Most sessions after about 2026-11-16 and the FleetCommand repo are not in the palace yet (the mine is still running), so the set leans to September to mid-November work and has almost no FleetCommand questions.
- Many answers are mined session transcripts whose drawer starts with the owner's question quoted, so his exact words can match the question rather than the answer.
- The same content is mined many times (one episode page twice, one prompt more than 10 times); the owner must say whether a hit on any copy counts.
- Some rows are flagged in the file: how-to rather than past-event questions, answers no longer true, and topic names added to lines that made no sense outside their session.
- Seen, not measured: the default search (strategy `vector`) missed some intents during the mine where `candidate_strategy: union` found them. Drawer IDs should be re-checked just before the baseline in case the mine re-chunks sources.

Recall at 5 and at 10 were not measured: the baseline runs only after the owner's review, by instruction.

## Go or no-go per workstream

**Workstream A (cost layer in OmniRoute): no-go now.**
The traffic it would save on does not pass through OmniRoute: in the window OmniRoute carried 0 real requests, FleetCommand's own suggester made 4, and the 2.33 billion tokens are Claude Code sessions whose calls never reached OmniRoute, already 98% served from the provider's prompt cache. Agent turns cannot be answered from an exact or semantic cache (each carries a new context), repeats among human-typed turns are 6.6% and trivial turns 1.9%, and those few are commands whose right answer depends on session state. OmniRoute already has A3, A4, A5 and A6; only A2 is missing, and P0.4 gives it almost nothing to catch. Revisit only if the owner decides to route workers through OmniRoute: then turn on body logging for a week (`ENABLE_REQUEST_LOGS=true`) and measure P0.3 and P0.4 again before configuring anything.

**Workstream B (MemPalace retrieval): conditional go, for B1, B2, B4 and B5 only, after the owner reviews the P0.8 set and the baseline is measured.**
Nothing like sense-filtered expansion or MMR exists in normal search, and the baseline is what each stage must beat. B3 is no-go until Workstream C has written triples: the graph is empty, so the triple signals have nothing to compare. When it lands, it should call the existing `fact_checker.py` rather than rebuild it.

**Workstream C (MemPalace mining): go.**
P0.7 confirms the graph is empty and nothing fills it. A source adapter that declares `supports_kg_triples` is an existing plugin point, and the schema already carries `source_drawer_id`, so C can be built in the fork without changing MemPalace's core. Wait for the running mine to finish before any write to the palace, and pick the 100 labelled drawers with the owner first, as the handoff says.
