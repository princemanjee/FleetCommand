# The site redo keeps the local Pages build and takes the design systems in as copied files

Status: accepted. Decided for plan Task P10.SS1.SH1.T159 on 2026-12-19. The owner's words that day: "i want to re-do that site, using the hyperreal 3d and the terminal design systems i want to create a home page for marketing and demonstrating the FleetCommand Tool". Spec: `.scratch/site-redo/spec.md`. The look itself (how the two systems share a page, the hue, the story) is the owner's to choose on the Decisions page; this record covers only how the site is built.

## What was the choice

The new home page uses two of the owner's design systems, Hyperreal 3D and Terminal, each shipped as a zip with `tokens.css`, `components/bundle.css` and `components/bundle.js`. Hyperreal's components render with React 18; Terminal's are plain CSS classes with a small script. Open questions:

- keep Jekyll and `bun run pages:publish`, or move the site to another generator;
- load the systems from their public gallery or a CDN, or copy them into the repository;
- render pages with React, or as static HTML using the systems' classes;
- how two systems that define the same custom-property names live on one page.

## Decision

1. **The build stays**: Jekyll through `bun run pages:publish`, where Docker answers, pushed to `gh-pages`. Never GitHub Actions.
2. **The systems are copied in by a script** (`scripts/vendor-design-systems.ts`) from the owner's zips into `assets/ds/`, with a `SOURCE.md` naming the zip and each file's hash. The copies are never edited by hand; a new version of a system is a rerun. A fault in a system is fixed in the design systems' own repository, then copied again.
3. **Nothing loads from a CDN.** React 18 UMD is copied into `assets/ds/vendor/` beside them.
4. **Pages are static HTML and Markdown** that use the systems' material and type classes, so they read without JavaScript. Script is used only for the Prism control panel and the replayed terminal run.
5. **One system owns a page's root.** When a page holds the other system too, the copy script rescopes that system's tokens to a wrapper class, and its token values are computed from the same Prism state, so one hue colours both. One Prism control panel per page.
6. **The site check builds the site and checks its links before any publish** (rule 4.6): `pages:publish` also checks every link and asset in the HTML Jekyll writes, and refuses the push on a fault.
7. **Known owner preferences hold**: Hyperreal's shadow and extrusion angle is 225 degrees; any gradient angle is 135 degrees.

## What it rules out

- A second site generator, a JavaScript framework build, or any hosted build.
- Hand-edited copies of a design system's files in this repository.
- Loading fonts, scripts or styles from another site.

## Consequences

- The site still publishes with the same command, and the docs update decision (task P2.SS1.SH1.T20) works unchanged.
- The repository carries a few hundred kilobytes of copied design-system files under `assets/ds/`.
- A page ticket proves itself with `bun run check` and `bun run pages:publish -- --dry-run` on the Mac.
