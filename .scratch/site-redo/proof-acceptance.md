# Site acceptance proof (P24.SS3.SH1.T3)

Walked through on 25 Dec 2026. Built site: commit `ca96576d` (branch `fleet/cmd/P24.SS3.SH1.T3`), from `bun run pages:publish -- --dry-run` on the Mac. **Nothing was pushed to `gh-pages`.**

## Dry run (Mac)

```
[pages] wrote _data/savings.yml (4 figures, 4 calculator ratios) into the copy
[pages] wrote 72 redirect pages for the docs' old addresses
[pages] built-site link check: 0 problem(s)
[pages] Dry run: 354 built files staged as a gh-pages commit; nothing pushed.
```

## How it was viewed

- **Mac:** Chrome 159, a separate muted window. **PC:** Chrome 159 headless (an ssh session has no desktop), reached through a tunnel; both loaded the same build from the Mac.
- 80 built pages (redirect pages left out), at 1440 and 390 px, with reduced motion off and on. Home, About and Creator also in Light, Dark and Hybrid (System resolves to Light or Dark). 344 views on each machine.
- Keyboard: Tab pressed through every page at both widths (marketing pages in Hybrid). Every control was reached and showed a focus style; no traps.
- AA: axe-core on every page at both widths and in each light setting, with the Prism contrast setting at AA. AAA was not audited. Text over gradients and pictures (86 places on About, for example) is left "undecided" by axe and was only looked at.
- Under reduced motion no animation or video was running on any page; no broken pictures.
- The screenshots were looked over as contact sheets (thumbnails), not each at full size.

## Acceptance

| Criterion | Result |
| --- | --- |
| Dry run: 0 problems in the built-site link check | Yes |
| Every page at both widths on both machines | Yes, table below |
| Home, About, Creator in the hybrid style | Yes |
| Docs and manuals in LCARS, search and Mac/PC filter working (D11) | Yes, "Controls driven" below |
| `bun run check` passes | **Not run here** (supervisor's order, message 0002): see "Check" below |
| Publish decision on the Decisions page | Raised with this Task's report |

## Check

The full `bun run check` did **not** finish on this branch. A first run, before the fixes, had no failing test and exited 1 only because this walk-through was writing screenshots into the copy while it ran. A second run waited in the one-suite-at-a-time queue until the supervisor ordered it stopped (message 0002); the landing runs the full check on this branch combined with `main`.

Run after merging `origin/main` (commit `90b6dd5c`), all passing:

```
bun run check:plain-words    pass
bun run check:secrets:all    pass
bun run lint                 pass
bun run format:check         pass
bun run typecheck            pass
bun test <38 affected files> 397 pass, 3 skip, 0 fail
```

The dry run was repeated on `90b6dd5c`: link check 0 problems, 354 files staged, nothing pushed. The screenshots are of `ca96576d`, before that merge.

## After the independent review (supervisor's message 0003)

1. Creator: the "Draft for owner review" line is removed. The page's hidden `status` stays, because the site check requires it until the owner approves the page.
2. Home: a picture slot with no picture now draws nothing. 14 slots are drawn, all with pictures; no box with a code name is left. The slots stay in `_data/home_art.yml`, so a picture added later shows.
3. Manual pictures and private addresses belong to P24.SS3.SH1.T5.
4. `NOTICE` now lists React, the two design systems and whose marks the insignia are.

The dry run was repeated (0 link problems, nothing pushed), and Home, About and Creator were captured again on both machines; their links below show the new pages.

## After the second send-back (supervisor's messages 0004 and 0005)

Home figures, one each:

| Was | Now | Source |
|---|---|---|
| -92% on the card, 94% lower on the chart | 92% lower, 13-15 Dec to 18 Dec | `_data/home_value.yml`: $472 for 9 tasks, $331 for 85 |
| "Same work" picture above a "not a controlled test" note | picture taken off the page | the chart shows the same totals |
| "the last 30 days" | 13 to 20 December 2026 | the dates in `_data/home_value.yml` |
| 281 merged against 18 merges | 281 merged tasks on three machines; the other count now says "merges by the merge command, on one machine" | `fleetctl usage` counts; this machine's ledger |
| "five tools" against "One tool instead of eight" | the heading says "many tools" | the picture names eight |
| "none is in money" beside dollar charts | "No figure in this section ... money" | the savings section itself |
| five ranks beside a nine-rank diagram | the list says it names the ones met day to day | `src/chain.ts` draws the diagram |

Also fixed: theme button no longer over text on a phone; the whole replay shows on a phone; glossary, verb map and design page tables stack on a phone; design page has a viewport and no provider count; manuals header at 390 is 112 px with contents folded; Escape closes the docs menu and theme panel (tried in Chrome); search says "422 results, showing the first 60" over 60 links; footer names Linux. Reading found two more, both fixed: the "time back" cards were one word per line (a fault from my first review fix), and the ratio table was cut off on a phone.

Dry run after the last fix: 0 link problems, nothing pushed. 15 test files, one run: 163 pass, 0 fail.

### What was read at full size (Mac Chrome)

The site is 81 pages, 1,054 full-size images. **Not every page was read edge to edge.**

- Every part, both widths: Home, About, Creator. Home's changed parts were read again after the fixes.
- Every part: the design page (`docs/readme.html`) at 390; its first two screens at 1440.
- First screen only, 390: glossary, verb map, development, manuals index, manuals site user manual, manuals site terms, QPU spec, section parts.
- First screen only, 1440: docs index, glossary, verb map, development, QPU test set.
- Not read: every other page, and the rest of the pages listed as first screen only. They were checked by script for sideways overflow: only `docs/qpu/spec.html` at 390 (8 px).
- The PC was not viewed again after these fixes.

Seen and left:

- `docs/qpu/p0.8-test-set.html` publishes the owner's search questions and local drive paths. Worth settling before any publish.
- The design page's architecture drawing has text running past its boxes.
- Verb map cells show `--flag` as a dash (`–flag`), so a copied command is wrong.
- The section parts page still previews the heading "Five jobs that usually take five tools".
- Manual screenshots show a machine name (P24.SS3.SH1.T5).

## Found and fixed here

1. Home, Light setting: the "FleetView" title on the picture frames was 2.04:1 (AA needs 4.5:1).
2. Manuals diagrams: edge labels were 4.43:1.
3. Docs on a phone: long inline code made pages scroll sideways.
4. Docs pages: placeholders such as `<name>` were read as HTML tags, so words vanished (verb map, Development; one also pushed the page 347 px sideways at 1440).
5. A dry run from an isolated copy showed 1 savings figure and no calculator, because the savings script looked for the ledger in the copy. It now reads the main checkout's.
6. Two tables had an empty column heading.

## Found and left (for the supervisor)

1. **Home page shows money**, although D13 and D15 say none: the cost chart ($52 to $4), its basis line ($472, $331) and the link preview. It came in with P24.SS2.SH1.T9. The savings section also says "none is in money".
2. The Creator page's draft line was removed after review (below); the owner's approval of that page is still not recorded.
3. At 390 px `docs/readme.html` (an old stand-alone page) and `docs/qpu/spec.html` (8 px at most) still scroll sideways.
4. `docs/readme.html` has no main landmark; the QPU handoff's task-list boxes have no labels; axe also flags scrollable code blocks as not focusable.
5. `assets/demo/SOURCE.md`, `assets/ds/SOURCE.md`, `player.html` and `sample-fleet.html` are published as pages of their own.
6. On a phone the round Prism button sits over the text at the left edge.

## Every page, both widths, both machines

Each link is a screenshot. 1440 px pictures are saved at half size and 390 px at three quarters. Marketing pages are captured to 16000 px; docs pages show their first 3600 px (the checks ran on the whole page).

| Page | Mac 1440 | Mac 390 | PC 1440 | PC 390 |
| --- | --- | --- | --- | --- |
| `about.html` | [hybrid](<shots/acceptance/mac/about-1440-hybrid.jpg>), [hybrid still](<shots/acceptance/mac/about-1440-hybrid-still.jpg>), [light](<shots/acceptance/mac/about-1440-light.jpg>), [dark](<shots/acceptance/mac/about-1440-dark.jpg>) | [hybrid](<shots/acceptance/mac/about-390-hybrid.jpg>), [hybrid still](<shots/acceptance/mac/about-390-hybrid-still.jpg>), [light](<shots/acceptance/mac/about-390-light.jpg>), [dark](<shots/acceptance/mac/about-390-dark.jpg>) | [hybrid](<shots/acceptance/pc/about-1440-hybrid.jpg>), [hybrid still](<shots/acceptance/pc/about-1440-hybrid-still.jpg>), [light](<shots/acceptance/pc/about-1440-light.jpg>), [dark](<shots/acceptance/pc/about-1440-dark.jpg>) | [hybrid](<shots/acceptance/pc/about-390-hybrid.jpg>), [hybrid still](<shots/acceptance/pc/about-390-hybrid-still.jpg>), [light](<shots/acceptance/pc/about-390-light.jpg>), [dark](<shots/acceptance/pc/about-390-dark.jpg>) |
| `creator.html` | [hybrid](<shots/acceptance/mac/creator-1440-hybrid.jpg>), [hybrid still](<shots/acceptance/mac/creator-1440-hybrid-still.jpg>), [light](<shots/acceptance/mac/creator-1440-light.jpg>), [dark](<shots/acceptance/mac/creator-1440-dark.jpg>) | [hybrid](<shots/acceptance/mac/creator-390-hybrid.jpg>), [hybrid still](<shots/acceptance/mac/creator-390-hybrid-still.jpg>), [light](<shots/acceptance/mac/creator-390-light.jpg>), [dark](<shots/acceptance/mac/creator-390-dark.jpg>) | [hybrid](<shots/acceptance/pc/creator-1440-hybrid.jpg>), [hybrid still](<shots/acceptance/pc/creator-1440-hybrid-still.jpg>), [light](<shots/acceptance/pc/creator-1440-light.jpg>), [dark](<shots/acceptance/pc/creator-1440-dark.jpg>) | [hybrid](<shots/acceptance/pc/creator-390-hybrid.jpg>), [hybrid still](<shots/acceptance/pc/creator-390-hybrid-still.jpg>), [light](<shots/acceptance/pc/creator-390-light.jpg>), [dark](<shots/acceptance/pc/creator-390-dark.jpg>) |
| `index.html` | [hybrid](<shots/acceptance/mac/index-1440-hybrid.jpg>), [hybrid still](<shots/acceptance/mac/index-1440-hybrid-still.jpg>), [light](<shots/acceptance/mac/index-1440-light.jpg>), [dark](<shots/acceptance/mac/index-1440-dark.jpg>) | [hybrid](<shots/acceptance/mac/index-390-hybrid.jpg>), [hybrid still](<shots/acceptance/mac/index-390-hybrid-still.jpg>), [light](<shots/acceptance/mac/index-390-light.jpg>), [dark](<shots/acceptance/mac/index-390-dark.jpg>) | [hybrid](<shots/acceptance/pc/index-1440-hybrid.jpg>), [hybrid still](<shots/acceptance/pc/index-1440-hybrid-still.jpg>), [light](<shots/acceptance/pc/index-1440-light.jpg>), [dark](<shots/acceptance/pc/index-1440-dark.jpg>) | [hybrid](<shots/acceptance/pc/index-390-hybrid.jpg>), [hybrid still](<shots/acceptance/pc/index-390-hybrid-still.jpg>), [light](<shots/acceptance/pc/index-390-light.jpg>), [dark](<shots/acceptance/pc/index-390-dark.jpg>) |
| `assets/demo/SOURCE.html` | [](<shots/acceptance/mac/assets-demo-source-1440.jpg>) | [](<shots/acceptance/mac/assets-demo-source-390.jpg>) | [](<shots/acceptance/pc/assets-demo-source-1440.jpg>) | [](<shots/acceptance/pc/assets-demo-source-390.jpg>) |
| `assets/demo/player.html` | [dark](<shots/acceptance/mac/assets-demo-player-1440.jpg>) | [dark](<shots/acceptance/mac/assets-demo-player-390.jpg>) | [dark](<shots/acceptance/pc/assets-demo-player-1440.jpg>) | [dark](<shots/acceptance/pc/assets-demo-player-390.jpg>) |
| `assets/demo/sample-fleet.html` | [hybrid](<shots/acceptance/mac/assets-demo-sample-fleet-1440.jpg>) | [hybrid](<shots/acceptance/mac/assets-demo-sample-fleet-390.jpg>) | [hybrid](<shots/acceptance/pc/assets-demo-sample-fleet-1440.jpg>) | [hybrid](<shots/acceptance/pc/assets-demo-sample-fleet-390.jpg>) |
| `assets/ds/SOURCE.html` | [](<shots/acceptance/mac/assets-ds-source-1440.jpg>) | [](<shots/acceptance/mac/assets-ds-source-390.jpg>) | [](<shots/acceptance/pc/assets-ds-source-1440.jpg>) | [](<shots/acceptance/pc/assets-ds-source-390.jpg>) |
| `docs/adr/0001-no-rails-on-rea-tasks.html` | [](<shots/acceptance/mac/docs-adr-0001-no-rails-on-rea-tasks-1440.jpg>) | [](<shots/acceptance/mac/docs-adr-0001-no-rails-on-rea-tasks-390.jpg>) | [](<shots/acceptance/pc/docs-adr-0001-no-rails-on-rea-tasks-1440.jpg>) | [](<shots/acceptance/pc/docs-adr-0001-no-rails-on-rea-tasks-390.jpg>) |
| `docs/adr/0002-ship-class-approvals-and-the-berth-boundary.html` | [](<shots/acceptance/mac/docs-adr-0002-ship-class-approvals-and-the-berth-boundary-1440.jpg>) | [](<shots/acceptance/mac/docs-adr-0002-ship-class-approvals-and-the-berth-boundary-390.jpg>) | [](<shots/acceptance/pc/docs-adr-0002-ship-class-approvals-and-the-berth-boundary-1440.jpg>) | [](<shots/acceptance/pc/docs-adr-0002-ship-class-approvals-and-the-berth-boundary-390.jpg>) |
| `docs/adr/0003-sectors-past-two-machines.html` | [](<shots/acceptance/mac/docs-adr-0003-sectors-past-two-machines-1440.jpg>) | [](<shots/acceptance/mac/docs-adr-0003-sectors-past-two-machines-390.jpg>) | [](<shots/acceptance/pc/docs-adr-0003-sectors-past-two-machines-1440.jpg>) | [](<shots/acceptance/pc/docs-adr-0003-sectors-past-two-machines-390.jpg>) |
| `docs/adr/0004-one-supervisor-first-mate-takes-the-director.html` | [](<shots/acceptance/mac/docs-adr-0004-one-supervisor-first-mate-takes-the-director-1440.jpg>) | [](<shots/acceptance/mac/docs-adr-0004-one-supervisor-first-mate-takes-the-director-390.jpg>) | [](<shots/acceptance/pc/docs-adr-0004-one-supervisor-first-mate-takes-the-director-1440.jpg>) | [](<shots/acceptance/pc/docs-adr-0004-one-supervisor-first-mate-takes-the-director-390.jpg>) |
| `docs/adr/0005-cloudroom-ideas-on-the-owners-own-resources.html` | [](<shots/acceptance/mac/docs-adr-0005-cloudroom-ideas-on-the-owners-own-resources-1440.jpg>) | [](<shots/acceptance/mac/docs-adr-0005-cloudroom-ideas-on-the-owners-own-resources-390.jpg>) | [](<shots/acceptance/pc/docs-adr-0005-cloudroom-ideas-on-the-owners-own-resources-1440.jpg>) | [](<shots/acceptance/pc/docs-adr-0005-cloudroom-ideas-on-the-owners-own-resources-390.jpg>) |
| `docs/adr/0006-resume-through-the-native-session.html` | [](<shots/acceptance/mac/docs-adr-0006-resume-through-the-native-session-1440.jpg>) | [](<shots/acceptance/mac/docs-adr-0006-resume-through-the-native-session-390.jpg>) | [](<shots/acceptance/pc/docs-adr-0006-resume-through-the-native-session-1440.jpg>) | [](<shots/acceptance/pc/docs-adr-0006-resume-through-the-native-session-390.jpg>) |
| `docs/adr/0007-command-guard-is-an-accident-net.html` | [](<shots/acceptance/mac/docs-adr-0007-command-guard-is-an-accident-net-1440.jpg>) | [](<shots/acceptance/mac/docs-adr-0007-command-guard-is-an-accident-net-390.jpg>) | [](<shots/acceptance/pc/docs-adr-0007-command-guard-is-an-accident-net-1440.jpg>) | [](<shots/acceptance/pc/docs-adr-0007-command-guard-is-an-accident-net-390.jpg>) |
| `docs/adr/0008-acp-programs-run-under-an-acp-host.html` | [](<shots/acceptance/mac/docs-adr-0008-acp-programs-run-under-an-acp-host-1440.jpg>) | [](<shots/acceptance/mac/docs-adr-0008-acp-programs-run-under-an-acp-host-390.jpg>) | [](<shots/acceptance/pc/docs-adr-0008-acp-programs-run-under-an-acp-host-1440.jpg>) | [](<shots/acceptance/pc/docs-adr-0008-acp-programs-run-under-an-acp-host-390.jpg>) |
| `docs/adr/0009-token-counts-come-from-the-agent-programs-own-usage.html` | [](<shots/acceptance/mac/docs-adr-0009-token-counts-come-from-the-agent-programs-own-usage-1440.jpg>) | [](<shots/acceptance/mac/docs-adr-0009-token-counts-come-from-the-agent-programs-own-usage-390.jpg>) | [](<shots/acceptance/pc/docs-adr-0009-token-counts-come-from-the-agent-programs-own-usage-1440.jpg>) | [](<shots/acceptance/pc/docs-adr-0009-token-counts-come-from-the-agent-programs-own-usage-390.jpg>) |
| `docs/adr/0010-a-new-tool-takes-over-the-old-tools-data.html` | [](<shots/acceptance/mac/docs-adr-0010-a-new-tool-takes-over-the-old-tools-data-1440.jpg>) | [](<shots/acceptance/mac/docs-adr-0010-a-new-tool-takes-over-the-old-tools-data-390.jpg>) | [](<shots/acceptance/pc/docs-adr-0010-a-new-tool-takes-over-the-old-tools-data-1440.jpg>) | [](<shots/acceptance/pc/docs-adr-0010-a-new-tool-takes-over-the-old-tools-data-390.jpg>) |
| `docs/adr/0011-site-redo-keeps-the-local-pages-build-and-copies-the-design-systems.html` | [](<shots/acceptance/mac/docs-adr-0011-site-redo-keeps-the-local-pages-build-and-copies-the-design-systems-1440.jpg>) | [](<shots/acceptance/mac/docs-adr-0011-site-redo-keeps-the-local-pages-build-and-copies-the-design-systems-390.jpg>) | [](<shots/acceptance/pc/docs-adr-0011-site-redo-keeps-the-local-pages-build-and-copies-the-design-systems-1440.jpg>) | [](<shots/acceptance/pc/docs-adr-0011-site-redo-keeps-the-local-pages-build-and-copies-the-design-systems-390.jpg>) |
| `docs/adr/0012-fleetview-reads-a-live-store-copy-not-every-machine.html` | [](<shots/acceptance/mac/docs-adr-0012-fleetview-reads-a-live-store-copy-not-every-machine-1440.jpg>) | [](<shots/acceptance/mac/docs-adr-0012-fleetview-reads-a-live-store-copy-not-every-machine-390.jpg>) | [](<shots/acceptance/pc/docs-adr-0012-fleetview-reads-a-live-store-copy-not-every-machine-1440.jpg>) | [](<shots/acceptance/pc/docs-adr-0012-fleetview-reads-a-live-store-copy-not-every-machine-390.jpg>) |
| `docs/adr/0013-template-changes-project-copy-now-fleet-wide-through-a-task.html` | [](<shots/acceptance/mac/docs-adr-0013-template-changes-project-copy-now-fleet-wide-through-a-task-1440.jpg>) | [](<shots/acceptance/mac/docs-adr-0013-template-changes-project-copy-now-fleet-wide-through-a-task-390.jpg>) | [](<shots/acceptance/pc/docs-adr-0013-template-changes-project-copy-now-fleet-wide-through-a-task-1440.jpg>) | [](<shots/acceptance/pc/docs-adr-0013-template-changes-project-copy-now-fleet-wide-through-a-task-390.jpg>) |
| `docs/adr/0014-every-machine-keeps-a-full-copy-and-only-changes-travel.html` | [](<shots/acceptance/mac/docs-adr-0014-every-machine-keeps-a-full-copy-and-only-changes-travel-1440.jpg>) | [](<shots/acceptance/mac/docs-adr-0014-every-machine-keeps-a-full-copy-and-only-changes-travel-390.jpg>) | [](<shots/acceptance/pc/docs-adr-0014-every-machine-keeps-a-full-copy-and-only-changes-travel-1440.jpg>) | [](<shots/acceptance/pc/docs-adr-0014-every-machine-keeps-a-full-copy-and-only-changes-travel-390.jpg>) |
| `docs/adr/index.html` | [](<shots/acceptance/mac/docs-adr-index-1440.jpg>) | [](<shots/acceptance/mac/docs-adr-index-390.jpg>) | [](<shots/acceptance/pc/docs-adr-index-1440.jpg>) | [](<shots/acceptance/pc/docs-adr-index-390.jpg>) |
| `docs/agents/domain.html` | [](<shots/acceptance/mac/docs-agents-domain-1440.jpg>) | [](<shots/acceptance/mac/docs-agents-domain-390.jpg>) | [](<shots/acceptance/pc/docs-agents-domain-1440.jpg>) | [](<shots/acceptance/pc/docs-agents-domain-390.jpg>) |
| `docs/agents/index.html` | [](<shots/acceptance/mac/docs-agents-index-1440.jpg>) | [](<shots/acceptance/mac/docs-agents-index-390.jpg>) | [](<shots/acceptance/pc/docs-agents-index-1440.jpg>) | [](<shots/acceptance/pc/docs-agents-index-390.jpg>) |
| `docs/agents/issue-tracker.html` | [](<shots/acceptance/mac/docs-agents-issue-tracker-1440.jpg>) | [](<shots/acceptance/mac/docs-agents-issue-tracker-390.jpg>) | [](<shots/acceptance/pc/docs-agents-issue-tracker-1440.jpg>) | [](<shots/acceptance/pc/docs-agents-issue-tracker-390.jpg>) |
| `docs/agents/triage-labels.html` | [](<shots/acceptance/mac/docs-agents-triage-labels-1440.jpg>) | [](<shots/acceptance/mac/docs-agents-triage-labels-390.jpg>) | [](<shots/acceptance/pc/docs-agents-triage-labels-1440.jpg>) | [](<shots/acceptance/pc/docs-agents-triage-labels-390.jpg>) |
| `docs/decisions.html` | [](<shots/acceptance/mac/docs-decisions-1440.jpg>) | [](<shots/acceptance/mac/docs-decisions-390.jpg>) | [](<shots/acceptance/pc/docs-decisions-1440.jpg>) | [](<shots/acceptance/pc/docs-decisions-390.jpg>) |
| `docs/design/chain-of-command.html` | [](<shots/acceptance/mac/docs-design-chain-of-command-1440.jpg>) | [](<shots/acceptance/mac/docs-design-chain-of-command-390.jpg>) | [](<shots/acceptance/pc/docs-design-chain-of-command-1440.jpg>) | [](<shots/acceptance/pc/docs-design-chain-of-command-390.jpg>) |
| `docs/design/delta-sync.html` | [](<shots/acceptance/mac/docs-design-delta-sync-1440.jpg>) | [](<shots/acceptance/mac/docs-design-delta-sync-390.jpg>) | [](<shots/acceptance/pc/docs-design-delta-sync-1440.jpg>) | [](<shots/acceptance/pc/docs-design-delta-sync-390.jpg>) |
| `docs/design/fleetview-data-model.html` | [](<shots/acceptance/mac/docs-design-fleetview-data-model-1440.jpg>) | [](<shots/acceptance/mac/docs-design-fleetview-data-model-390.jpg>) | [](<shots/acceptance/pc/docs-design-fleetview-data-model-1440.jpg>) | [](<shots/acceptance/pc/docs-design-fleetview-data-model-390.jpg>) |
| `docs/development.html` | [](<shots/acceptance/mac/docs-development-1440.jpg>) | [](<shots/acceptance/mac/docs-development-390.jpg>) | [](<shots/acceptance/pc/docs-development-1440.jpg>) | [](<shots/acceptance/pc/docs-development-390.jpg>) |
| `docs/fleet-view-carry-over.html` | [](<shots/acceptance/mac/docs-fleet-view-carry-over-1440.jpg>) | [](<shots/acceptance/mac/docs-fleet-view-carry-over-390.jpg>) | [](<shots/acceptance/pc/docs-fleet-view-carry-over-1440.jpg>) | [](<shots/acceptance/pc/docs-fleet-view-carry-over-390.jpg>) |
| `docs/glossary.html` | [](<shots/acceptance/mac/docs-glossary-1440.jpg>) | [](<shots/acceptance/mac/docs-glossary-390.jpg>) | [](<shots/acceptance/pc/docs-glossary-1440.jpg>) | [](<shots/acceptance/pc/docs-glossary-390.jpg>) |
| `docs/hyperview-base.html` | [](<shots/acceptance/mac/docs-hyperview-base-1440.jpg>) | [](<shots/acceptance/mac/docs-hyperview-base-390.jpg>) | [](<shots/acceptance/pc/docs-hyperview-base-1440.jpg>) | [](<shots/acceptance/pc/docs-hyperview-base-390.jpg>) |
| `docs/index.html` | [](<shots/acceptance/mac/docs-index-1440.jpg>) | [](<shots/acceptance/mac/docs-index-390.jpg>) | [](<shots/acceptance/pc/docs-index-1440.jpg>) | [](<shots/acceptance/pc/docs-index-390.jpg>) |
| `docs/lcars-base.html` | [](<shots/acceptance/mac/docs-lcars-base-1440.jpg>) | [](<shots/acceptance/mac/docs-lcars-base-390.jpg>) | [](<shots/acceptance/pc/docs-lcars-base-1440.jpg>) | [](<shots/acceptance/pc/docs-lcars-base-390.jpg>) |
| `docs/manuals/agents/index.html` | [](<shots/acceptance/mac/docs-manuals-agents-index-1440.jpg>) | [](<shots/acceptance/mac/docs-manuals-agents-index-390.jpg>) | [](<shots/acceptance/pc/docs-manuals-agents-index-1440.jpg>) | [](<shots/acceptance/pc/docs-manuals-agents-index-390.jpg>) |
| `docs/manuals/development/index.html` | [](<shots/acceptance/mac/docs-manuals-development-index-1440.jpg>) | [](<shots/acceptance/mac/docs-manuals-development-index-390.jpg>) | [](<shots/acceptance/pc/docs-manuals-development-index-1440.jpg>) | [](<shots/acceptance/pc/docs-manuals-development-index-390.jpg>) |
| `docs/manuals/faq/index.html` | [](<shots/acceptance/mac/docs-manuals-faq-index-1440.jpg>) | [](<shots/acceptance/mac/docs-manuals-faq-index-390.jpg>) | [](<shots/acceptance/pc/docs-manuals-faq-index-1440.jpg>) | [](<shots/acceptance/pc/docs-manuals-faq-index-390.jpg>) |
| `docs/manuals/how-to/index.html` | [](<shots/acceptance/mac/docs-manuals-how-to-index-1440.jpg>) | [](<shots/acceptance/mac/docs-manuals-how-to-index-390.jpg>) | [](<shots/acceptance/pc/docs-manuals-how-to-index-1440.jpg>) | [](<shots/acceptance/pc/docs-manuals-how-to-index-390.jpg>) |
| `docs/manuals/index.html` | [](<shots/acceptance/mac/docs-manuals-index-1440.jpg>) | [](<shots/acceptance/mac/docs-manuals-index-390.jpg>) | [](<shots/acceptance/pc/docs-manuals-index-1440.jpg>) | [](<shots/acceptance/pc/docs-manuals-index-390.jpg>) |
| `docs/manuals/installation/index.html` | [](<shots/acceptance/mac/docs-manuals-installation-index-1440.jpg>) | [](<shots/acceptance/mac/docs-manuals-installation-index-390.jpg>) | [](<shots/acceptance/pc/docs-manuals-installation-index-1440.jpg>) | [](<shots/acceptance/pc/docs-manuals-installation-index-390.jpg>) |
| `docs/manuals/instructions/index.html` | [](<shots/acceptance/mac/docs-manuals-instructions-index-1440.jpg>) | [](<shots/acceptance/mac/docs-manuals-instructions-index-390.jpg>) | [](<shots/acceptance/pc/docs-manuals-instructions-index-1440.jpg>) | [](<shots/acceptance/pc/docs-manuals-instructions-index-390.jpg>) |
| `docs/manuals/quick-start/index.html` | [](<shots/acceptance/mac/docs-manuals-quick-start-index-1440.jpg>) | [](<shots/acceptance/mac/docs-manuals-quick-start-index-390.jpg>) | [](<shots/acceptance/pc/docs-manuals-quick-start-index-1440.jpg>) | [](<shots/acceptance/pc/docs-manuals-quick-start-index-390.jpg>) |
| `docs/manuals/site/agents/index.html` | [](<shots/acceptance/mac/docs-manuals-site-agents-index-1440.jpg>) | [](<shots/acceptance/mac/docs-manuals-site-agents-index-390.jpg>) | [](<shots/acceptance/pc/docs-manuals-site-agents-index-1440.jpg>) | [](<shots/acceptance/pc/docs-manuals-site-agents-index-390.jpg>) |
| `docs/manuals/site/development/index.html` | [](<shots/acceptance/mac/docs-manuals-site-development-index-1440.jpg>) | [](<shots/acceptance/mac/docs-manuals-site-development-index-390.jpg>) | [](<shots/acceptance/pc/docs-manuals-site-development-index-1440.jpg>) | [](<shots/acceptance/pc/docs-manuals-site-development-index-390.jpg>) |
| `docs/manuals/site/faq/index.html` | [](<shots/acceptance/mac/docs-manuals-site-faq-index-1440.jpg>) | [](<shots/acceptance/mac/docs-manuals-site-faq-index-390.jpg>) | [](<shots/acceptance/pc/docs-manuals-site-faq-index-1440.jpg>) | [](<shots/acceptance/pc/docs-manuals-site-faq-index-390.jpg>) |
| `docs/manuals/site/how-to/index.html` | [](<shots/acceptance/mac/docs-manuals-site-how-to-index-1440.jpg>) | [](<shots/acceptance/mac/docs-manuals-site-how-to-index-390.jpg>) | [](<shots/acceptance/pc/docs-manuals-site-how-to-index-1440.jpg>) | [](<shots/acceptance/pc/docs-manuals-site-how-to-index-390.jpg>) |
| `docs/manuals/site/index.html` | [](<shots/acceptance/mac/docs-manuals-site-index-1440.jpg>) | [](<shots/acceptance/mac/docs-manuals-site-index-390.jpg>) | [](<shots/acceptance/pc/docs-manuals-site-index-1440.jpg>) | [](<shots/acceptance/pc/docs-manuals-site-index-390.jpg>) |
| `docs/manuals/site/installation/index.html` | [](<shots/acceptance/mac/docs-manuals-site-installation-index-1440.jpg>) | [](<shots/acceptance/mac/docs-manuals-site-installation-index-390.jpg>) | [](<shots/acceptance/pc/docs-manuals-site-installation-index-1440.jpg>) | [](<shots/acceptance/pc/docs-manuals-site-installation-index-390.jpg>) |
| `docs/manuals/site/instructions/index.html` | [](<shots/acceptance/mac/docs-manuals-site-instructions-index-1440.jpg>) | [](<shots/acceptance/mac/docs-manuals-site-instructions-index-390.jpg>) | [](<shots/acceptance/pc/docs-manuals-site-instructions-index-1440.jpg>) | [](<shots/acceptance/pc/docs-manuals-site-instructions-index-390.jpg>) |
| `docs/manuals/site/quick-start/index.html` | [](<shots/acceptance/mac/docs-manuals-site-quick-start-index-1440.jpg>) | [](<shots/acceptance/mac/docs-manuals-site-quick-start-index-390.jpg>) | [](<shots/acceptance/pc/docs-manuals-site-quick-start-index-1440.jpg>) | [](<shots/acceptance/pc/docs-manuals-site-quick-start-index-390.jpg>) |
| `docs/manuals/site/support/index.html` | [](<shots/acceptance/mac/docs-manuals-site-support-index-1440.jpg>) | [](<shots/acceptance/mac/docs-manuals-site-support-index-390.jpg>) | [](<shots/acceptance/pc/docs-manuals-site-support-index-1440.jpg>) | [](<shots/acceptance/pc/docs-manuals-site-support-index-390.jpg>) |
| `docs/manuals/site/technical/index.html` | [](<shots/acceptance/mac/docs-manuals-site-technical-index-1440.jpg>) | [](<shots/acceptance/mac/docs-manuals-site-technical-index-390.jpg>) | [](<shots/acceptance/pc/docs-manuals-site-technical-index-1440.jpg>) | [](<shots/acceptance/pc/docs-manuals-site-technical-index-390.jpg>) |
| `docs/manuals/site/terms.html` | [](<shots/acceptance/mac/docs-manuals-site-terms-1440.jpg>) | [](<shots/acceptance/mac/docs-manuals-site-terms-390.jpg>) | [](<shots/acceptance/pc/docs-manuals-site-terms-1440.jpg>) | [](<shots/acceptance/pc/docs-manuals-site-terms-390.jpg>) |
| `docs/manuals/site/user/index.html` | [](<shots/acceptance/mac/docs-manuals-site-user-index-1440.jpg>) | [](<shots/acceptance/mac/docs-manuals-site-user-index-390.jpg>) | [](<shots/acceptance/pc/docs-manuals-site-user-index-1440.jpg>) | [](<shots/acceptance/pc/docs-manuals-site-user-index-390.jpg>) |
| `docs/manuals/support/index.html` | [](<shots/acceptance/mac/docs-manuals-support-index-1440.jpg>) | [](<shots/acceptance/mac/docs-manuals-support-index-390.jpg>) | [](<shots/acceptance/pc/docs-manuals-support-index-1440.jpg>) | [](<shots/acceptance/pc/docs-manuals-support-index-390.jpg>) |
| `docs/manuals/technical/index.html` | [](<shots/acceptance/mac/docs-manuals-technical-index-1440.jpg>) | [](<shots/acceptance/mac/docs-manuals-technical-index-390.jpg>) | [](<shots/acceptance/pc/docs-manuals-technical-index-1440.jpg>) | [](<shots/acceptance/pc/docs-manuals-technical-index-390.jpg>) |
| `docs/manuals/user/index.html` | [](<shots/acceptance/mac/docs-manuals-user-index-1440.jpg>) | [](<shots/acceptance/mac/docs-manuals-user-index-390.jpg>) | [](<shots/acceptance/pc/docs-manuals-user-index-1440.jpg>) | [](<shots/acceptance/pc/docs-manuals-user-index-390.jpg>) |
| `docs/operator-guide.html` | [](<shots/acceptance/mac/docs-operator-guide-1440.jpg>) | [](<shots/acceptance/mac/docs-operator-guide-390.jpg>) | [](<shots/acceptance/pc/docs-operator-guide-1440.jpg>) | [](<shots/acceptance/pc/docs-operator-guide-390.jpg>) |
| `docs/qpu/FleetCommand Handoff QPU-Derived Improvements.html` | [](<shots/acceptance/mac/docs-qpu-fleetcommand-handoff-qpu-derived-improvements-1440.jpg>) | [](<shots/acceptance/mac/docs-qpu-fleetcommand-handoff-qpu-derived-improvements-390.jpg>) | [](<shots/acceptance/pc/docs-qpu-fleetcommand-handoff-qpu-derived-improvements-1440.jpg>) | [](<shots/acceptance/pc/docs-qpu-fleetcommand-handoff-qpu-derived-improvements-390.jpg>) |
| `docs/qpu/QPU Idea Harvest Excerpts and Analysis.html` | [](<shots/acceptance/mac/docs-qpu-qpu-idea-harvest-excerpts-and-analysis-1440.jpg>) | [](<shots/acceptance/mac/docs-qpu-qpu-idea-harvest-excerpts-and-analysis-390.jpg>) | [](<shots/acceptance/pc/docs-qpu-qpu-idea-harvest-excerpts-and-analysis-1440.jpg>) | [](<shots/acceptance/pc/docs-qpu-qpu-idea-harvest-excerpts-and-analysis-390.jpg>) |
| `docs/qpu/index.html` | [](<shots/acceptance/mac/docs-qpu-index-1440.jpg>) | [](<shots/acceptance/mac/docs-qpu-index-390.jpg>) | [](<shots/acceptance/pc/docs-qpu-index-1440.jpg>) | [](<shots/acceptance/pc/docs-qpu-index-390.jpg>) |
| `docs/qpu/p0.8-test-set.html` | [](<shots/acceptance/mac/docs-qpu-p0-8-test-set-1440.jpg>) | [](<shots/acceptance/mac/docs-qpu-p0-8-test-set-390.jpg>) | [](<shots/acceptance/pc/docs-qpu-p0-8-test-set-1440.jpg>) | [](<shots/acceptance/pc/docs-qpu-p0-8-test-set-390.jpg>) |
| `docs/qpu/phase0-report.html` | [](<shots/acceptance/mac/docs-qpu-phase0-report-1440.jpg>) | [](<shots/acceptance/mac/docs-qpu-phase0-report-390.jpg>) | [](<shots/acceptance/pc/docs-qpu-phase0-report-1440.jpg>) | [](<shots/acceptance/pc/docs-qpu-phase0-report-390.jpg>) |
| `docs/qpu/spec.html` | [](<shots/acceptance/mac/docs-qpu-spec-1440.jpg>) | [](<shots/acceptance/mac/docs-qpu-spec-390.jpg>) | [](<shots/acceptance/pc/docs-qpu-spec-1440.jpg>) | [](<shots/acceptance/pc/docs-qpu-spec-390.jpg>) |
| `docs/readme.html` | [](<shots/acceptance/mac/docs-readme-1440.jpg>) | [](<shots/acceptance/mac/docs-readme-390.jpg>) | [](<shots/acceptance/pc/docs-readme-1440.jpg>) | [](<shots/acceptance/pc/docs-readme-390.jpg>) |
| `docs/ship-classes.html` | [](<shots/acceptance/mac/docs-ship-classes-1440.jpg>) | [](<shots/acceptance/mac/docs-ship-classes-390.jpg>) | [](<shots/acceptance/pc/docs-ship-classes-1440.jpg>) | [](<shots/acceptance/pc/docs-ship-classes-390.jpg>) |
| `docs/spikes/berth-policy.html` | [](<shots/acceptance/mac/docs-spikes-berth-policy-1440.jpg>) | [](<shots/acceptance/mac/docs-spikes-berth-policy-390.jpg>) | [](<shots/acceptance/pc/docs-spikes-berth-policy-1440.jpg>) | [](<shots/acceptance/pc/docs-spikes-berth-policy-390.jpg>) |
| `docs/spikes/cross-compile.html` | [](<shots/acceptance/mac/docs-spikes-cross-compile-1440.jpg>) | [](<shots/acceptance/mac/docs-spikes-cross-compile-390.jpg>) | [](<shots/acceptance/pc/docs-spikes-cross-compile-1440.jpg>) | [](<shots/acceptance/pc/docs-spikes-cross-compile-390.jpg>) |
| `docs/spikes/first-mate-not-in-window.html` | [](<shots/acceptance/mac/docs-spikes-first-mate-not-in-window-1440.jpg>) | [](<shots/acceptance/mac/docs-spikes-first-mate-not-in-window-390.jpg>) | [](<shots/acceptance/pc/docs-spikes-first-mate-not-in-window-1440.jpg>) | [](<shots/acceptance/pc/docs-spikes-first-mate-not-in-window-390.jpg>) |
| `docs/spikes/hc-rpc.html` | [](<shots/acceptance/mac/docs-spikes-hc-rpc-1440.jpg>) | [](<shots/acceptance/mac/docs-spikes-hc-rpc-390.jpg>) | [](<shots/acceptance/pc/docs-spikes-hc-rpc-1440.jpg>) | [](<shots/acceptance/pc/docs-spikes-hc-rpc-390.jpg>) |
| `docs/spikes/index.html` | [](<shots/acceptance/mac/docs-spikes-index-1440.jpg>) | [](<shots/acceptance/mac/docs-spikes-index-390.jpg>) | [](<shots/acceptance/pc/docs-spikes-index-1440.jpg>) | [](<shots/acceptance/pc/docs-spikes-index-390.jpg>) |
| `docs/spikes/linux-smoke.html` | [](<shots/acceptance/mac/docs-spikes-linux-smoke-1440.jpg>) | [](<shots/acceptance/mac/docs-spikes-linux-smoke-390.jpg>) | [](<shots/acceptance/pc/docs-spikes-linux-smoke-1440.jpg>) | [](<shots/acceptance/pc/docs-spikes-linux-smoke-390.jpg>) |
| `docs/spikes/path-program-resolution.html` | [](<shots/acceptance/mac/docs-spikes-path-program-resolution-1440.jpg>) | [](<shots/acceptance/mac/docs-spikes-path-program-resolution-390.jpg>) | [](<shots/acceptance/pc/docs-spikes-path-program-resolution-1440.jpg>) | [](<shots/acceptance/pc/docs-spikes-path-program-resolution-390.jpg>) |
| `docs/spikes/secret-store.html` | [](<shots/acceptance/mac/docs-spikes-secret-store-1440.jpg>) | [](<shots/acceptance/mac/docs-spikes-secret-store-390.jpg>) | [](<shots/acceptance/pc/docs-spikes-secret-store-1440.jpg>) | [](<shots/acceptance/pc/docs-spikes-secret-store-390.jpg>) |
| `docs/spikes/unlanded-branches.html` | [](<shots/acceptance/mac/docs-spikes-unlanded-branches-1440.jpg>) | [](<shots/acceptance/mac/docs-spikes-unlanded-branches-390.jpg>) | [](<shots/acceptance/pc/docs-spikes-unlanded-branches-1440.jpg>) | [](<shots/acceptance/pc/docs-spikes-unlanded-branches-390.jpg>) |
| `docs/supervisor-contract.html` | [](<shots/acceptance/mac/docs-supervisor-contract-1440.jpg>) | [](<shots/acceptance/mac/docs-supervisor-contract-390.jpg>) | [](<shots/acceptance/pc/docs-supervisor-contract-1440.jpg>) | [](<shots/acceptance/pc/docs-supervisor-contract-390.jpg>) |
| `docs/verb-map.html` | [](<shots/acceptance/mac/docs-verb-map-1440.jpg>) | [](<shots/acceptance/mac/docs-verb-map-390.jpg>) | [](<shots/acceptance/pc/docs-verb-map-1440.jpg>) | [](<shots/acceptance/pc/docs-verb-map-390.jpg>) |
| `docs/what-not-to-commit.html` | [](<shots/acceptance/mac/docs-what-not-to-commit-1440.jpg>) | [](<shots/acceptance/mac/docs-what-not-to-commit-390.jpg>) | [](<shots/acceptance/pc/docs-what-not-to-commit-1440.jpg>) | [](<shots/acceptance/pc/docs-what-not-to-commit-390.jpg>) |

## Private data (supervisor's message 0006, 25 December 2026)

Nothing was published. The earlier screenshots on this page predate these changes.

### Done

- `docs/qpu/p0.8-test-set` is off the site: no page, menu entry, search entry or link. The source file is unchanged.
- The built site is rewritten by `scripts/site-scrub.ts` before the link check: home network and tailnet addresses, machine and user names, drive folders, eight other project names and the quoted words of the owner. The sources are unchanged. Dry run: 0 link problems.

### What was read, and how

- Text: every unique line of the built site (about 19,000) was searched by pattern, and the matching lines were read. **The pages were not read line by line.** A quote or a name the patterns do not know can still be there.
- Pictures: the 78 distinct manual pictures and the 15 home and demo pictures were opened one at a time on the Mac. The large PC ones were shown scaled from 4096 to 2576 pixels wide. Not opened: the insignia icons and the demo video.
- **Not done: the unread pages were not viewed again at 390 and 1440 in both looks.**

### Found in the pictures, not fixed (manual pictures are P24.SS3.SH1.T5)

A script cannot rewrite a picture. Nearly every manual picture that shows a screen of the app has at least one of these; publishing them would show them:

- Folder places with the user name: dashboard, topology and terminal pictures (Mac home folders, Windows profile folders and the work drive), and a home folder listing in `user/img/mac-editor.png`.
- Machine names and addresses: `prince-desktop`, `MacStudios-Mac-Studio.local`, `PRINCE-Desktop`, `princ@...`, `10.0.0.214`.
- Other projects and their business: the decisions, tasks, mailbox and map pictures (passive-income list, a product direction with its budget, a game's launch tasks, GitHub links, a web address of the game).
- The owner's words: chat and ship's-log pictures (a relayed instruction with typos).
- Money and accounts: spend pictures (totals since 2023, every AI service used and when), and secret names in `user/img/pc-tokens.png` (names only, no values).

### Still in the text or home pictures

- `assets/img/home/shot-plans.webp` or the board picture shows a temporary folder path.
- `savings-stack.webp`, `hero-cost-per-task.webp` and `typical-week-vs-fleet.webp` carry dollar, count and hour claims (D13, D15).

## Controls driven

**Mac**: search for "berth" gave 60 hits; filter (Mac sections, PC sections shown): both [11, 11], Mac only [11, 0], PC only [0, 11]; feature tabs by keyboard: By job → By the five areas → By team size; calculator changed with the hours; Prism panel on all three marketing pages, AAA selectable (AAA); replay characters typed over 4 s: [61, 103, 144, 185] with motion, [0, 0, 0, 0] with reduced motion (the whole session shows at once).

[manuals-search](<shots/acceptance/mac/control-manuals-search.jpg>), [manuals-filter-mac](<shots/acceptance/mac/control-manuals-filter-mac.jpg>), [manuals-filter-pc](<shots/acceptance/mac/control-manuals-filter-pc.jpg>), [feature-tabs](<shots/acceptance/mac/control-feature-tabs.jpg>), [calculator](<shots/acceptance/mac/control-calculator.jpg>), [prism-panel](<shots/acceptance/mac/control-prism-panel.jpg>)

**PC**: search for "berth" gave 60 hits; filter (Mac sections, PC sections shown): both [11, 11], Mac only [11, 0], PC only [0, 11]; feature tabs by keyboard: By job → By the five areas → By team size; calculator changed with the hours; Prism panel on all three marketing pages, AAA selectable (AAA); replay characters typed over 4 s: [59, 103, 147, 190] with motion, [0, 0, 0, 0] with reduced motion (the whole session shows at once).

[manuals-search](<shots/acceptance/pc/control-manuals-search.jpg>), [manuals-filter-mac](<shots/acceptance/pc/control-manuals-filter-mac.jpg>), [manuals-filter-pc](<shots/acceptance/pc/control-manuals-filter-pc.jpg>), [feature-tabs](<shots/acceptance/pc/control-feature-tabs.jpg>), [calculator](<shots/acceptance/pc/control-calculator.jpg>), [prism-panel](<shots/acceptance/pc/control-prism-panel.jpg>)

