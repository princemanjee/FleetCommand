# Site redo: a marketing home page in Hyperreal 3D and Terminal

Status: waiting on the owner's choices (Decisions page, P10.SS1.SH1.T159.D1 to D13), then ready-for-agent.

Plan Task: P10.SS1.SH1.T159 (grill, spec and tickets only; nothing is built or published in it).
Decision record: ADR 0008 (the site redo keeps the local Pages build and takes the design systems in as copied files). Terms: `GLOSSARY.md`.
Pictures for every choice: `.scratch/site-redo/mockups/img/`, drawn by `bash .scratch/site-redo/mockups/shoot.sh` from the mockup pages beside it. The mockups are decision aids with placeholder words, not the site.

## Problem Statement

The FleetCommand site (`https://cv.princerehman.com/FleetCommand/`) is a documentation site. Its home page explains the Starfleet chain of command and points at the Docs Library; it does not sell FleetCommand to someone who has never heard of it. The owner wants a home page that markets and demonstrates FleetCommand "as a viable product to drive coding, devops, bug tracking, agents, orchestration all in one tool" (19 Dec, 02:27), drawn in two of his own design systems, Hyperreal 3D and Terminal, and planned by grilling with the docs (02:28).

Today:

- The home page (`index.md`) leads with the rank table and the five plan levels. A newcomer must learn the vocabulary before learning what the tool does.
- Nothing on the page shows the tool working: no screenshots on the home page, no run.
- The look is the LCARS theme (`_layouts/default.html`, `assets/css`), shared by About, Creator and the Docs Library; the manuals are a separate generated site (`scripts/docs-site.ts`).
- The site is built locally by `bun run pages:publish` (Jekyll in the `ruby:3.3` image where Docker answers, pushed to `gh-pages`; never GitHub Actions), and its links are checked after the build (`scripts/check-links.ts`). `bun run check` checks the site's structure (`scripts/pages-site.ts`) but does not build it.

## Solution

A new home page, and (owner's choice D11) the rest of the site brought into the same look:

1. **The two design systems**, copied in from the owner's zips by a rerunnable script, never edited in place (ADR 0008). How they share the page is the owner's choice (D1); the recommended answer is option A: Hyperreal 3D is the stage (navigation, hero, sections, cards, product shots) and Terminal is the screen (every live demo of `fleetctl` is a Terminal window standing in a Hyperreal slab).
2. **One brand hue** (D2) sets both systems at once through their shared Prism engine. Hyperreal opens in the light setting the owner picks (D3); Terminal is always dark.
3. **A story** (D4) that shows all five areas (coding, devops, bug tracking, agents, orchestration) in one tool, in the words the owner picks (D5).
4. **Demonstration** (D8) from real material: FleetView screenshots that already exist in the manuals, and a replayed terminal session recorded once from a real run.
5. **One main call to action** (D9), the others as smaller links.
6. **Real numbers** from the owner's fleet, refreshed at each publish, if he wants them (D13).
7. **The Prism control panel** on the pages he picks (D12).
8. **The site check** builds the site and checks every link before any publish (rule 4.6).

## The owner's choices

Each is on the Decisions page with its options, a recommendation and pictures. His taste decides them; nothing here is elected for him. Until a choice is answered, the tickets that depend on it stay blocked with that decision named.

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

D7 and D10 are copies of D6 and D9, held twice by a race in FleetCommand's decision holding; the First Mate closes the copies (reported with this Task).

Known preferences that are not reopened: Hyperreal's shadow and extrusion angle is 225 degrees and any gradient angle is 135 degrees (failure log, 8 Oct 2026). The first ticket checks the shipped Hyperreal 3D files against them and puts any difference on the Decisions page; it never changes the design system itself.

## Page sections

The long page, top to bottom. Medium drops "How it works", "Numbers" and "Works with"; short also drops "The story" and "Questions".

1. **Hero**: the headline, one sentence, the main call to action with the one-line installer, and a live run (a Terminal window replaying a real `fleetctl` session).
2. **The story** (D4): with the recommended answer, one bug followed from `fleetctl bug add` to a merged fix, each step a short panel naming which of the five areas it is.
3. **The five areas**: coding, devops, bug tracking, agents and orchestration, a card each, each linking to its manual section.
4. **FleetView tour**: four to six real screenshots (Dashboard, Agent map, Plan, Decisions, Bugs, Ship's Log) in slabs, each with one line.
5. **How it works**: the chain of command in plain words (owner, supervisor, agents in isolated copies), with the Starfleet names beside them (D5).
6. **Numbers** (D13): counts from the owner's fleet at the last publish.
7. **Works with**: agent programs (the Ship Classes in `src/adapters.ts`: Claude Code, Codex, Antigravity, OpenCode, Gemini CLI, Perplexity in Chrome and Pi, plus local models) and machines (macOS, Windows, Linux).
8. **Install**: the three installers (`install.sh`, `install.ps1`, `install.cmd`) already served from the site, and the Quick Start.
9. **Questions**: five or six short answers (is it free and open source, what does it run on, does it need a cloud service, which models).

## User Stories

1. As a visitor, I want to know in one sentence what FleetCommand does, so that I can decide in seconds whether to read on.
2. As a visitor, I want to see it work (a real run and real screens) before I install anything, so that I believe it is a working product.
3. As a visitor, I want to see coding, devops, bug tracking, agents and orchestration handled by one tool, so that I understand why I would replace several tools with it.
4. As a visitor, I want plain words before the Starfleet vocabulary, so that I am not lost on the first screen (subject to D5).
5. As a visitor, I want to copy one line to install it, so that trying it costs me a minute.
6. As a visitor on a phone, I want the page to read well at narrow widths, so that a shared link works anywhere.
7. As a visitor who uses a keyboard or a screen reader, I want visible focus, real headings and text alternatives for every screenshot and the replayed run, so that I can use the page.
8. As a visitor who prefers reduced motion, I want the replay and every transition still, so that the page does not move at me.
9. As a docs reader, I want the manuals' search, Mac and PC filter and diagrams to keep working after the restyle, so that the docs lose nothing (D11).
10. As the owner, I want the page in my own design systems at my chosen hue, so that the site shows my design work too (D1, D2).
11. As the owner, I want the design systems copied in by a script from my zips, so that a new version of a system is one rerun, and the site never drifts from the system.
12. As the owner, I want the demo made from real runs and real screenshots, never invented output, so that what the page shows is true.
13. As the owner, I want the site built and every link checked before any publish, so that a broken page never goes live (rule 4.6).
14. As the owner, I want the site to build on my own machines and publish to `gh-pages` as today, never through GitHub Actions.
15. As the owner, I want no private detail on the page (no machine names, paths, keys or, unless D13 says so, costs), so that the public site leaks nothing.
16. As the owner, I want the home page's text to come to me for approval before it is published, so that the words are mine.

## Implementation Decisions

- **Build and publish stay as they are**: Jekyll through `bun run pages:publish` where Docker answers, pushed to `gh-pages`. No new site generator, no GitHub Actions (ADR 0008).
- **Design systems copied by a script** (`scripts/vendor-design-systems.ts`, new): reads the two zips from a path given on the command line, copies `tokens.css`, `components/bundle.css` and `components/bundle.js` of each into `assets/ds/hyperreal/` and `assets/ds/terminal/`, and writes a `SOURCE.md` naming the zip, its date and each file's hash. React 18 UMD (needed only by Hyperreal's components) is copied into `assets/ds/vendor/`. The site loads nothing from a CDN.
- **Static first**: content is static HTML and Markdown that uses the systems' material and type classes (`hyp-m-panel`, `hyp-m-card`, `hyp-display`, `t-panel`, `t-titlebar` and so on), so every page reads without JavaScript. Scripts are only for the Prism control panel (D12) and the replayed run.
- **Two systems on one page** (only with D1 option A or B): both define the same custom-property names on the root element, and each Prism engine writes them there. The page's own system owns the root; the other system's tokens are rescoped to a wrapper class (`ds-terminal` or `ds-hyperreal`) by the copy script, and the guest system's token values are computed from the same Prism state (`Terminal.engine` or `Hyperreal3D.engine.compute`) and written on the wrapper, so one hue colours both. Only one Prism control panel per page.
- **The replayed run** is recorded once from a real `fleetctl` session (its ledger and terminal text), saved as a small JSON file of timed lines in `assets/demo/`, and played by a short script into a Terminal window. With reduced motion, or with no JavaScript, the whole session shows at once. Every line comes from the recording; nothing is typed by hand.
- **Screenshots** are chosen from `docs/manuals/*/img/`, copied at publish (as the manuals' pictures are today), each with an `alt` text naming what it shows. Any picture that shows a private detail is retaken or cropped before it goes on the home page.
- **Numbers** (D13): `scripts/fleet-numbers.ts` reads the plan and ledger at publish and writes `_data/fleet_numbers.yml` with counts only (Tasks done, merges, agents run, machines); the home page reads it with Liquid. With "none", no script.
- **Pages**: `index.md` is rewritten on a new `_layouts/home.html`. With D11 "restyle all", `_layouts/default.html` and the manuals site template in `scripts/docs-site.ts` move to the chosen system; the manuals keep search, the term index, the Mac and PC filter and Mermaid.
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
