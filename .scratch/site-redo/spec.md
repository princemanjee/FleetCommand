# Site redo: a marketing home page in Hyperreal 3D and Terminal

Status: ready-for-agent. Every choice, D1 to D15, answered by the owner on 19 Dec 2026 (D7 and D10, copies of D6 and D9, take their answers). The one step still to come to him is the home page's words, for his approval (ticket 08).

Plan Task: P10.SS1.SH1.T159 (grill, spec and tickets only; nothing is built or published in it).
Decision record: ADR 0011 (the site redo keeps the local Pages build and takes the design systems in as copied files). Terms: `GLOSSARY.md`.
The three `combine-*.png` pictures showed the real fleet and were removed on 25 Dec 2026 (task P24.SS3.SH1.T5); their pages are still here and draw a made-up fleet. Pictures for every choice: `.scratch/site-redo/mockups/img/`, drawn by `bash .scratch/site-redo/mockups/shoot.sh` from the mockup pages beside it. The mockups are decision aids with placeholder words, not the site.

## Problem Statement

The FleetCommand site (`https://cv.princerehman.com/FleetCommand/`) is a documentation site. Its home page explains the Starfleet chain of command and points at the Docs Library; it does not sell FleetCommand to someone who has never heard of it. The owner wants a home page that markets and demonstrates FleetCommand "as a viable product to drive coding, devops, bug tracking, agents, orchestration all in one tool" (19 Dec, 02:27), drawn in two of his own design systems, Hyperreal 3D and Terminal, and planned by grilling with the docs (02:28).

Today:

- The home page (`index.md`) leads with the rank table and the five plan levels. A newcomer must learn the vocabulary before learning what the tool does.
- Nothing on the page shows the tool working: no screenshots on the home page, no run.
- The look is the LCARS theme (`_layouts/default.html`, `assets/css`), shared by About, Creator and the Docs Library; the manuals are a separate generated site (`scripts/docs-site.ts`).
- The site is built locally by `bun run pages:publish` (Jekyll in the `ruby:3.3` image where Docker answers, pushed to `gh-pages`; never GitHub Actions), and its links are checked after the build (`scripts/check-links.ts`). `bun run check` checks the site's structure (`scripts/pages-site.ts`) but does not build it.

## Solution

A new home page, with About and Creator in the home page's style, and the docs and manuals kept in LCARS (owner's choice D11):

1. **The two design systems**, copied in from the owner's zips by a rerunnable script, never edited in place (ADR 0011). They share the page as option A (D1): Hyperreal 3D is the stage (navigation, hero, sections, cards) and Terminal is the screen (every live demo is a Terminal window standing in a Hyperreal slab).
2. **One brand hue, 263 blue** (D2), sets both systems at once through their shared Prism engine. Hyperreal opens in Hybrid (dusk) (D3); Terminal is always dark.
3. **Four stories, each in its own section and told the way that suits its delivery** (D4), all showing the five areas (coding, devops, bug tracking, agents, orchestration) in one tool, in plain words first with the Starfleet names as flavour (D5).
4. **Demonstration** (D8): a replayed terminal session recorded once from a real run, a recorded FleetView video of the same run, and an interactive sample fleet.
5. **One main call to action: install**, the one-line installer to copy (D9); GitHub, the Quick Start and a run as smaller links.6. **Real numbers** from the owner's fleet, refreshed at each publish: counts only, no money (D13: "Yes, counts only, no money").
7. **The Prism control panel** on every page (D12: "Yes, on every page").
8. **The site check** builds the site and checks every link before any publish (rule 4.6).
9. **The docs move to a subfolder** (`/docs/`) with a link from the home page's main menu (owner, 19 Dec 02:28). The site root holds only the marketing pages.
10. **A feature list in three views, separated by tabs**: by job function, by the five areas, and by team size (D14: "ALl the above, use tabs to seperate the views"), so a client or stakeholder can go straight to how FleetCommand helps their own job (owner, 02:31).
11. **Savings and productivity estimates** built from recorded data only, each labelled as an estimate with its basis (owner, 02:31; never a number from expectation), shown in tokens, hours and percentages with no dollar totals, AND a calculator the visitor fills in, seeded from ratios measured on his fleet (D15).
12. **Human-in-the-loop language** in the other sections: what work used to need a person's guidance and how FleetCommand handles it now, and what still comes to a person (owner, 02:31).

## The owner's choices

Each is on the Decisions page with its options, a recommendation and pictures. His taste decides them; nothing here is elected for him. Until a choice is answered, the tickets that depend on it stay blocked with that decision named.

His answers so far (19 Dec 2026, his exact words):

| Decision | His answer |
| --- | --- |
| D1 | "A: Hyperreal is the stage, Terminal is the screen" |
| D2 | "263, blue (both systems' default)" |
| D3 | "Hybrid (dusk)" |
| D4 | "Do all the above and seperate so that each tells a version of the story that best suitsa that style of delivery." (all four stories; see "The story") |
| D5 | "Plain words first, Starfleet names as flavour" |
| D6 | "Long: one scroll, about nine sections" (D7, its copy, takes the same answer) |
| D8 | "A replayed terminal session; An interactive sample fleet; A recorded video of FleetView" (FleetView screenshots were not chosen) |
| D9 | "Install: the one-line installer to copy" (D10, its copy, takes the same answer) |
| D11 | "Restyle all of them to match the new home / docs and manuals in stay in LCARS, / Home About and Creator in the home page's style (a hybrid of Hyper3d and Terminal); / the manuals keep their search and Mac/PC filter." (line breaks shown as /). Read as: the docs and manuals stay in LCARS with their search and filter; Home, About and Creator take the hybrid style. |
| D12 | "Yes, on every page" |
| D13 | "Yes, counts only, no money" |
| D14 | "ALl the above, use tabs to seperate the views" (all three groupings: by job, by the five areas tagged with who each feature helps, by team size, each a tab) |
| D15 | "Tokens, hours and percentages; no dollar totals (recommended) ... AND ... A calculator the visitor fills in, seeded from your ratios: Visitor enters team size and agent hours; the page applies ratios measured on your fleet, each with its basis" |

| Decision | Choice | Recommended | Pictures |
| --- | --- | --- | --- |
| D1 | How Hyperreal 3D and Terminal share the page: A stage and screen; B Terminal page with Hyperreal product shots; C one system per page; D a visitor switch | A | `combine-a-stage.png`, `combine-b-terminal.png`, `combine-c-split.png` |
| D2 | Brand hue: 263 blue (default); 145 phosphor green; 45 amber (today's LCARS and FleetView orange) | 45 amber | `hue-263-blue.png`, `hue-145-green.png`, `hue-45-amber.png` |
| D3 | Hyperreal light setting: System; Light; Dark; Hybrid | Light | `hue-263-blue.png`, `mode-dark.png`, `mode-hybrid.png` |
| D4 | The story: one bug from report to merge; five pillars side by side; your machines, models and costs; the Starfleet chain of command | One bug from report to merge | `combine-a-stage.png`, `current-home.png` |
| D5 | Words: plain words first with Starfleet names as flavour; Starfleet names throughout; plain words only | Plain words first | |
| D6 | Page length: long (about nine sections); medium (six); short (four). See "Page sections" | Long | `combine-a-stage.png` |
| D8 | Demonstration (any of): real FleetView screenshots; a replayed terminal session; a recorded video of FleetView; an interactive sample fleet | Screenshots and the replayed session | `docs/manuals/user/img/` |
| D9 | Main call to action: install (one line to copy); see it on GitHub; read the Quick Start; watch a run | Install | `combine-a-stage.png` |
| D11 | Existing pages: restyle all to match; new home only; new home now, the rest later; fold About and Creator into the home and restyle the docs | Restyle all | `current-home.png`, `current-docs.png`, `docs-terminal.png` |
| D12 | Prism control panel: every page; docs pages only; nowhere | Every page | the design gallery |
| D13 | Real numbers from his fleet: counts only; counts and costs; none | Counts only | |
| D14 | Feature list grouping: by job (developers, DevOps, QA and bug triage, leads and project managers, finance and cost owners, executives); by the five areas tagged with who it helps; by team size | By job | "Features by job function" below |
| D15 | Savings and productivity estimates: tokens, hours and percentages with no dollar totals; with dollar figures from his recorded spend; a calculator seeded from his ratios | Tokens, hours and percentages | "Savings and productivity estimates" below |

D7 and D10 are copies of D6 and D9, held twice by a race in FleetCommand's decision holding; the First Mate closes the copies (reported with this Task).

Known preferences that are not reopened: Hyperreal's shadow and extrusion angle is 225 degrees and any gradient angle is 135 degrees (failure log, 8 Oct 2026). The first ticket checks the shipped Hyperreal 3D files against them and puts any difference on the Decisions page; it never changes the design system itself.

## Page sections

The long page (D6: "Long: one scroll, about nine sections"), top to bottom:

1. **Hero**: the headline, one sentence, the main call to action with the one-line installer (D9), and a live run (a Terminal window replaying a real `fleetctl` session).
2. **Story one, one bug from report to merge**: one bug followed from `fleetctl bug add` to a merged fix, each step a short panel naming which of the five areas it is, told by the replayed session and the FleetView video (D4, D8).
3. **Story two, the five areas side by side**: coding, devops, bug tracking, agents and orchestration, a card each with its own small demo, each linking to its manual section.
4. **Features** (D14): the feature list in three tabs, by job, by the five areas and by team size, so a reader picks their own view; see the next section.
5. **Savings and productivity** (D15): estimates from recorded data in tokens, hours and percentages (no dollar totals), each with its basis, and the visitor calculator; see "Savings and productivity estimates".
6. **Story three, your machines, your models, your costs**: the interactive sample fleet (D8), a clickable plan and agent map over sample Mac, PC and Linux machines and local and cloud models; costs in tokens and percentages only (D13, D15).
7. **Story four, the chain of command (How it works)**: the chain of command in plain words (owner, supervisor, agents in isolated copies), with the Starfleet names beside them as flavour (D5), and what still comes to a person.
8. **Numbers** (D13): counts from the owner's fleet at the last publish; no money.
9. **Works with**: agent programs (the Ship Classes in `src/adapters.ts`: Claude Code, Codex, Antigravity, OpenCode, Gemini CLI, Perplexity in Chrome and Pi, plus local models) and machines (macOS, Windows, Linux).
10. **Install**: the three installers (`install.sh`, `install.ps1`, `install.cmd`) already served from the site, and the Quick Start.
11. **Questions**: five or six short answers (is it free and open source, what does it run on, does it need a cloud service, which models).

The main menu on every marketing page carries: Product (the home page), Features, Savings, Docs (`/docs/`), GitHub, and the main call to action (D9).

## The story

The owner chose all four stories (D4: "Do all the above and seperate so that each tells a version of the story that best suitsa that style of delivery."). Each has its own section and is told by the delivery that suits it:

| Story | Section | Told by |
| --- | --- | --- |
| One bug from report to merge | 2 | the replayed terminal session and the FleetView video of the same real run, step panels naming each of the five areas |
| The five areas side by side | 3 | five cards, each with its own small demo and manual link |
| Your machines, your models, your costs | 6 | the interactive sample fleet; costs as tokens and percentages, never dollars (D13, D15) |
| The Starfleet chain of command | 7 (How it works) | plain words with the Starfleet names as flavour (D5), and what still comes to a person |

This pairing of story and delivery is the spec's reading of his words; the copy that tells each story comes to him for approval (ticket 08), where he can move a story to another delivery.

## Features by job function

The owner chose all three groupings, separated by tabs (D14: "ALl the above, use tabs to seperate the views"):

- **By job** (the first tab): developers, DevOps, QA and bug triage, leads and project managers, finance and cost owners, executives; the draft table below.
- **By the five areas**: coding, devops, bug tracking, agents, orchestration as the headings, each feature tagged with the roles it helps.
- **By team size**: solo developer, small team, organisation.

Each feature is one FleetCommand capability as it is today, named in plain words and linked to the manual section that shows it; a feature sits under every job, area and team size it fits. Each group opens with one line on the guidance that reader used to give by hand and now gets from FleetCommand (see "Human-in-the-loop language"). The catalogue is one data file (`_data/features.yml`: feature, one line, jobs, area, team sizes, manual link); each tab is a view of the same file. The tabs work by keyboard, and without JavaScript all three views show one after another.

| Job | Features (draft) |
| --- | --- |
| Developers | Agents work Tasks in isolated copies of the repository (Berths); every report pushes the branch, and the watcher pushes any branch that differs every five minutes; agents ask a question once on the Decisions page instead of stopping; secret requests put a key in the copy without it entering a transcript; previews of a dev server running on another machine |
| DevOps and platform | One fleet across Mac, Windows and Linux machines (Sectors); the merge guard needs a passing check on the paired machines before a merge; one-line installers; resume, sleep and teleport of a running agent between machines; disk guard and command guard; scheduled loops |
| QA and bug triage | `fleetctl bug add` makes the fix Task at once in the Bugs list; acceptance runs through try-it steps; a Task is accepted only by the owner or the supervisor; the Ship's Log records every report and order |
| Leads and project managers | The five-level plan (epic, feature, sprint, task, work item) with dependencies; one supervisor (the First Mate) plans, dispatches, nudges stopped agents and reviews; the Decisions page holds everything that waits on a person, with options and a recommendation; plan health and search across the plan, ledger and memory |
| Finance and cost owners | Spend and token usage per day, project and agent program (`fleetctl usage`, the Spend page); budget shields per sprint; a cheaper model or a local model per work item; the change check skips supervisor passes when nothing changed; the cost of failures tile (Dollars wasted) |
| Executives and stakeholders | One screen (FleetView) over every project and machine; the Dashboard's tiles; decisions recorded with their answer and who gave it; work runs on the organisation's own machines and models, with no third-party service in the loop |

The feature ticket checks every entry against the manuals and the code; anything not shipped is removed, not promised.

## Savings and productivity estimates

The owner wants the page to show "estimated savings and productivity increases": tokens saved, workflow and productivity metrics, fewer mistakes and costly tokens (19 Dec 02:31). Rules:

- **Only recorded data.** Every figure is computed by a rerunnable script (`scripts/savings-estimates.ts`) from data FleetCommand already records, at publish, into `_data/savings.yml`. No figure is typed by hand or taken from expectation.
- **Every figure is labelled "Estimate"** and carries its basis in one line beside it: the source, the period, the sample size and the method (the shape, with the counts filled in by the script: "Estimate. Basis: <n> supervisor passes skipped by the change check between <date> and <date>, times the median tokens of a delivered pass in the same period").
- **Tokens, hours and percentages; no dollar totals** (D15). No money figure is written or shown; the owner's spend stays private (as with D13).
- **AND a calculator the visitor fills in, seeded from his ratios** (D15): the visitor enters team size and agent hours; the page applies ratios measured on his fleet (for example tokens not spent per skipped supervisor pass, unattended agent hours per Task, share of Tasks merged without a redo), each shown with its basis. The script writes the ratios into `_data/savings.yml` beside the figures; the calculator's results are in tokens, hours and percentages too. Without JavaScript the ratios show as a table with their bases.

Recorded sources, as found on 19 Dec 2026:

| Source | What it records | Example of what it supports |
| --- | --- | --- |
| `fleetctl usage` | tokens and an estimated cost per day, per project and agent program (8 days to 19 Dec: about 2.47 billion tokens, about $803) | tokens per Task; share of work on cheaper or local models |
| The Spend page and budget shields | spend per sprint against its shield | spend kept under a set budget |
| The ledger (`.fleet/ledger/`) | every dispatch, report, decision, nudge and merge with times; change-check skips with counts | hours agents worked unattended; time from bug report to merge; supervisor passes skipped (tokens not spent); decisions answered without a stop |
| The plan | Tasks, their status and timings (`fleetctl plan detail`) | Tasks done per week; share accepted without a redo |
| The failure log (`fleetctl waste`) | each recorded failure with an estimated cost (670 failures, 605 costed, on 19 Dec) | the kinds of mistake FleetCommand's guards now stop (each guard tied to the failures it answers) |
| The cloudroom cost sheet | named by the owner; not found on 19 Dec (the cloudroom review in his cloudroom clone has no cost figures) | the savings ticket asks the First Mate where it is before using it; until then it is not a source |

A savings figure that needs a comparison (for example "less than doing it by hand") is shown only when both sides are recorded; otherwise the page shows the measured figure alone.

## Human-in-the-loop language

The owner wants "language in other sections that can help them manage internally where they once needed human in the loop guidance" (19 Dec 02:31). In each job group, in "How it works" and in the story, the copy says plainly:

- **what used to need a person**: someone to start each agent, watch it, answer its questions, push its work, review and merge it, file the bug, chase the stalled one, keep the cost in check;
- **who handles it now**: the First Mate and the watcher (start, nudge, retry, push, check, merge after the guard), the Decisions page (a question asked once, with options and a recommendation), the change check and budget shields (cost);
- **what still comes to a person**, and why: taste (look, wording, product direction), money, irreversible steps, acceptance of finished work. This keeps the claim honest: FleetCommand takes the routine guidance off people; it does not remove the person.

Words come from FleetCommand's own records (the supervisor contract, ADR 0004, the rule pack's decision rules), never invented capabilities.

## The docs subfolder

The owner wants "a plan to move the docs site to a subfolder with a link from the main menu" (19 Dec 02:28). Today the Docs Library is already served at `/docs/`, but the site root also holds About, Creator and the LCARS navigation that lists every manual, so the docs and the marketing pages are one site. After the move:

- the root holds only marketing pages: the home page, About and Creator, all in the home page's hybrid style (D11);
- everything documentation lives under `/docs/`: the Docs Library, the manuals site, decisions, ADRs, the glossary and the guides, with its own navigation, still in LCARS (D11), the manuals keeping their search and Mac/PC filter;
- the marketing main menu has a Docs link to `/docs/`; the docs navigation has a link back to the home page;
- every address that changes keeps working through a redirect page, and the built-site link check (rule 4.6) passes;
- the installers stay at the root (`/install.sh`, `/install.ps1`, `/install.cmd`), because the one-line install commands in the manuals and the README name those addresses.

## User Stories

1. As a visitor, I want to know in one sentence what FleetCommand does, so that I can decide in seconds whether to read on.
2. As a visitor, I want to see it work (a real run and real screens) before I install anything, so that I believe it is a working product.
3. As a visitor, I want to see coding, devops, bug tracking, agents and orchestration handled by one tool, so that I understand why I would replace several tools with it.
4. As a visitor, I want plain words before the Starfleet vocabulary, so that I am not lost on the first screen (D5).
5. As a visitor, I want to copy one line to install it, so that trying it costs me a minute.
6. As a visitor on a phone, I want the page to read well at narrow widths, so that a shared link works anywhere.
7. As a visitor who uses a keyboard or a screen reader, I want visible focus, real headings and text alternatives for the replayed run, captions on the video and a keyboard path through the sample fleet, so that I can use the page.
8. As a visitor who prefers reduced motion, I want the replay and every transition still, so that the page does not move at me.
9. As a docs reader, I want the manuals to stay in LCARS with their search, Mac and PC filter and diagrams working after the move to `/docs/`, so that the docs lose nothing (D11).
10. As the owner, I want the page in my own design systems at my chosen hue, so that the site shows my design work too (D1, D2).
11. As the owner, I want the design systems copied in by a script from my zips, so that a new version of a system is one rerun, and the site never drifts from the system.
12. As the owner, I want the replay and the video made from a real run, never invented output, and the sample fleet plainly labelled as sample data, so that what the page shows is true.
13. As the owner, I want the site built and every link checked before any publish, so that a broken page never goes live (rule 4.6).
14. As the owner, I want the site to build on my own machines and publish to `gh-pages` as today, never through GitHub Actions.
15. As the owner, I want no private detail on the page (no machine names, paths, keys or costs: D13 and D15 keep money off), so that the public site leaks nothing.
16. As the owner, I want the home page's text to come to me for approval before it is published, so that the words are mine.
17. As a client or stakeholder, I want the features in tabs by job function, by area and by team size, so that I can narrow straight to how FleetCommand helps my job (D14).
18. As a buyer, I want estimated savings and productivity gains with the data each comes from, so that I can judge them myself (D15).19. As the owner, I want every savings or productivity number computed from recorded data and labelled as an estimate with its basis, so that the page never claims what was not measured.
20. As a manager, I want to read which guidance a person used to give by hand is now handled by FleetCommand, and what still comes to a person, so that I can plan how my team works with it.
21. As a visitor, I want the docs in their own subfolder with a Docs link in the main menu, so that the marketing pages and the manuals don't mix.
22. As a docs reader, I want every old docs address to still reach its page after the move, so that saved links and the manuals' install commands keep working.
23. As a buyer, I want to enter my team size and agent hours and see what the ratios measured on a real fleet would give me, with each ratio's basis, so that I can estimate it for my own team (D15).

## Implementation Decisions

- **Build and publish stay as they are**: Jekyll through `bun run pages:publish` where Docker answers, pushed to `gh-pages`. No new site generator, no GitHub Actions (ADR 0011).
- **Design systems copied by a script** (`scripts/vendor-design-systems.ts`, new): reads the two zips from a path given on the command line, copies `tokens.css`, `components/bundle.css` and `components/bundle.js` of each into `assets/ds/hyperreal/` and `assets/ds/terminal/`, and writes a `SOURCE.md` naming the zip, its date and each file's hash. React 18 UMD (needed only by Hyperreal's components) is copied into `assets/ds/vendor/`. The site loads nothing from a CDN.
- **Static first**: content is static HTML and Markdown that uses the systems' material and type classes (`hyp-m-panel`, `hyp-m-card`, `hyp-display`, `t-panel`, `t-titlebar` and so on), so every page reads without JavaScript. Scripts are only for the Prism control panel (on every page, D12), the replayed run, the feature tabs (D14) and the savings calculator (D15).
- **Two systems on one page** (D1 option A: Hyperreal owns the page, Terminal is the guest): both define the same custom-property names on the root element, and each Prism engine writes them there. The page's own system owns the root; the other system's tokens are rescoped to a wrapper class (`ds-terminal` or `ds-hyperreal`) by the copy script, and the guest system's token values are computed from the same Prism state (`Terminal.engine` or `Hyperreal3D.engine.compute`) and written on the wrapper, so one hue colours both. Only one Prism control panel per page.
- **The replayed run** is recorded once from a real `fleetctl` session (its ledger and terminal text), saved as a small JSON file of timed lines in `assets/demo/`, and played by a short script into a Terminal window. With reduced motion, or with no JavaScript, the whole session shows at once. Every line comes from the recording; nothing is typed by hand.
- **The FleetView video** (D8) is a short, muted, captioned screen recording of FleetView during the same real run as the replay, with a poster image; it never autoplays under reduced motion, and without JavaScript the poster and captions text show. Anything private in it is re-recorded, never blurred over.
- **The interactive sample fleet** (D8) is a small in-browser plan and agent map over a static sample-data file shaped like FleetCommand's plan and ledger records, every name, path and cost replaced by a sample one and labelled "Sample data" on screen; no network calls; without JavaScript a static picture shows.
- FleetView screenshots were not chosen for the home page (D8).
- **Numbers** (D13, counts only, no money): `scripts/fleet-numbers.ts` reads the plan and ledger at publish and writes `_data/fleet_numbers.yml` with counts only (Tasks done, merges, agents run, machines); the home page reads it with Liquid.
- **Pages** (D11): `index.md` is rewritten on a new `_layouts/home.html`; About and Creator move onto the same layout. `_layouts/default.html` and the manuals site template in `scripts/docs-site.ts` stay in LCARS; the manuals keep search, the term index, the Mac and PC filter and Mermaid. The docs restyle Task (P24.SS3.SH1.T1) is not needed and waits for the First Mate to close it.
- **The site check** (rule 4.6): `bun run check` gains a site test that checks the new pages the way `scripts/pages-site.ts` checks today's (front matter, layouts, includes, navigation links) and also that every asset a page names exists and no page loads from a CDN. Today `bun run pages:publish` checks the source copy (`checkPagesSite`, and `checkSiteLinks` over the Markdown and the manuals site) and then runs the Jekyll build, but nothing checks the links in the HTML Jekyll writes, so a broken `href` or `src` in a layout, or a missing asset, would publish. A new check reads every page of the built site (`.fleet/pages/site`) and refuses the push when any link or asset inside the site does not resolve. The dry run (`bun run pages:publish -- --dry-run`, on the Mac, where Docker runs) is then the build-and-links check every page ticket runs.
- **Copy**: the home page's words are drafted from the chosen story and words, then put on the Decisions page for the owner's approval before the page is published (his taste: wording).

## Testing Decisions

- A good test checks what a visitor or the publish sees, not how a page is put together.
- `bun run check` must pass on every ticket. New tests: the copy script (copies, rescopes, writes `SOURCE.md`, refuses a zip without the expected files); the site test above; the numbers script (counts only, no money fields, private names absent).
- Every page ticket runs `bun run pages:publish -- --dry-run` on the Mac and reads its link-check result.
- Acceptance looks at the built pages in Chrome at 1440 px and 390 px wide, in each Hyperreal light setting in use, with reduced motion on and off, keyboard only through the page, and AA contrast in Prism; screenshots go to `.scratch/site-redo/proof-acceptance.md`.
- Prior art: `test/pages-site.test.ts`, `scripts/check-links.ts`, `test/docs-site*.test.ts`.

## Out of Scope

- Publishing. The acceptance ticket ends by holding the docs update decision for the owner; nothing here pushes to `gh-pages` by itself.
- Changing either design system. Differences or bugs found in them become tickets in the Design Systems repo, not edits here.
- New FleetCommand features for the demo; the demo shows the tool as it is.
- Analytics beyond the tag the site already carries.
- A blog, pricing page or sign-up form.

## Further Notes

- Tickets: `.scratch/site-redo/issues/`, generated with the plan entries by `bun .scratch/site-redo/make-tickets.ts` from `.scratch/site-redo/tickets.json`.
- FleetCommand is public later: this folder holds no secret and no private detail.
