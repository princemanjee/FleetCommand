# Private text on the public pages

What `bun run check:public` found on 2026-12-25 when it began to refuse text (task P24.SS3.SH1.T6): file, kind and lines, never the text itself. `bun scripts/public-names.ts --show` prints the text on this machine. Line numbers are those of that day.

92 hits: 57 the owner's own words, 32 folder of a real computer, 3 session file or id.

| File | Kind | Lines |
| --- | --- | --- |
| `_data/home_art.yml` | the owner's own words | 4 |
| `_data/home_art.yml` | folder of a real computer | 298 |
| `docs/adr/0001-no-rails-on-rea-tasks.md` | the owner's own words | 5 |
| `docs/adr/0002-ship-class-approvals-and-the-berth-boundary.md` | the owner's own words | 32, 39 |
| `docs/adr/0004-one-supervisor-first-mate-takes-the-director.md` | the owner's own words | 3 |
| `docs/adr/0010-a-new-tool-takes-over-the-old-tools-data.md` | the owner's own words | 5 |
| `docs/adr/0011-site-redo-keeps-the-local-pages-build-and-copies-the-design-systems.md` | the owner's own words | 3 |
| `docs/adr/0012-fleetview-reads-a-live-store-copy-not-every-machine.md` | the owner's own words | 5 |
| `docs/adr/0013-template-changes-project-copy-now-fleet-wide-through-a-task.md` | the owner's own words | 5, 5 |
| `docs/adr/0014-every-machine-keeps-a-full-copy-and-only-changes-travel.md` | the owner's own words | 5 |
| `docs/decisions.md` | the owner's own words | 40, 48, 70, 77, 84, 126, 133, 134, 150, 157, 164, 171, 178, 185, 192, 199, 206, 220, 227, 234, 241, 274, 275 |
| `docs/development.md` | folder of a real computer | 165, 366, 1146, 1151, 1152, 1602, 1602, 1602, 1610, 1648, 2021, 2021, 2458, 2458, 2460, 2460, 2460, 2535, 2535, 2605 |
| `docs/development.md` | the owner's own words | 187, 299, 325, 965, 1168, 1216, 1437, 1437, 1437, 1470, 1475, 1486, 1525, 2956, 2966, 2972, 2978, 2983, 3393, 3409 |
| `docs/development.md` | session file or id | 3306, 3308, 3313 |
| `docs/manuals/installation/README.md` | folder of a real computer | 387 |
| `docs/manuals/instructions/README.md` | the owner's own words | 142 |
| `docs/manuals/pc-notes/installation.md` | folder of a real computer | 65 |
| `docs/qpu/p0.8-test-set.md` | the owner's own words | 3, 28 |
| `docs/qpu/p0.8-test-set.md` | folder of a real computer | 7, 7 |
| `docs/qpu/phase0-report.md` | folder of a real computer | 135, 135, 157, 159, 197 |
| `docs/qpu/spec.md` | folder of a real computer | 127 |
| `docs/spikes/unlanded-branches.md` | folder of a real computer | 86 |

Found after that day's list: `docs/decisions.md` 250, 252, 254, 264, 266 (block quotations, now a rule of the check); `docs/adr/0005-cloudroom-ideas-on-the-owners-own-resources.md` 3 and `docs/development.md` 2950, 3377 (found by hand; too far from the word owner for the rule).

What was done: folders and session ids are examples now. The owner's words in `docs/decisions.md`, `docs/adr/` and `docs/development.md` were reworded and, after the review of 25 Dec 2026, put back exactly as they were: they are recorded there on purpose, and the check accepts them there. On the other pages (`_data/home_art.yml`, `docs/manuals/instructions/README.md`, `docs/qpu/p0.8-test-set.md`) they stay reworded. The old text is still in the git history and, until the next publish, on the published site.
