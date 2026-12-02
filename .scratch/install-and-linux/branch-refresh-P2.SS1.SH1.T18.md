# Five accepted branches brought up to date with main (P2.SS1.SH1.T18)

Mirror of PC Task P9.SS2.SH4.T14. Main merged into each branch at 7099e87; each branch moved forward (fast-forward from its old tip) to the merge.

| Branch | Old tip | New tip | Conflicts |
|---|---|---|---|
| pc/P9.SS2.SH4.T1 (Mac installer) | 9fc4c13 | cc273ec | built manuals site only |
| pc/P9.SS2.SH4.T2 (PC installer) | 4797822 | f7717ab | built manuals site only |
| pc/P9.SS2.SH4.T7 (Linux containers) | 8e5cc4e | e8a2a53 | built manuals site only |
| pc/P9.SS2.SH4.T6 (Linux arm64) | da2d71d | 27a4e98 | built manuals site only |
| pc/P10.SS1.SH1.T28 (Antigravity start) | 8c629b5 | 92fea0b | none |

The only conflicts were files under `docs/manuals/site/`, which main stopped committing (B25, P2.SS1.SH1.T13). Each was resolved by taking main's side: the site files are deleted, and `bun run pages:publish` builds the site.

`bun run check` passes on all five merge commits. On T1 the first run hit one timing flake in `test/bugs.test.ts` (newest-first order). T1 does not touch that file; the test passed 5 runs out of 5 on its own, and a full re-run passed.
