# The Mac's "stray clone" entries (bug B45, task P2.SS1.SH1.T68)

Read on 4 Dec 2026 from `fleetctl spacedock ls` and plain `git` reads. Nothing was changed.
Every stray has the same remote as its registered spacedock, and every uncommitted file in them is a `.DS_Store`.

| Spacedock | Stray clone | Same commit? | Real duplicate? |
| --- | --- | --- | --- |
| REA (`~/firstmate/projects/REA`) | `~/rea` | yes, both clean | Yes: identical. |
| FleetCommand | `~/fc-pages-build` (home folder) | yes, both clean | Yes: identical (the Pages build clone). |
| StartupGenerator | `~/StartupGenerator` | yes | Yes: only `.DS_Store` files differ. |
| JobApplyFramework | `~/JobApplyFramework` | no: the stray is one commit ahead (`0c86c1e`, already on origin/main) | Yes: nothing in it is missing from origin; the registered clone is just behind. |
| OmniRoute | `~/OmniRoute` | no: the stray is on `release/v3.8.52`, the spacedock on `release/v3.8.54` | Yes: an older checkout of a pushed branch, clean. |
| wipEout | `~/wipEout` | yes | No: it is registered as a spacedock of its own (the live-site build checkout), so "stray" is the wrong word for it. |

`~` here is the Mac's `Documents/GitHub` folder, except `fc-pages-build`, which sits in the home folder.
