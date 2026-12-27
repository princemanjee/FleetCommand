# Spike: Commander berth policy inside the spacedock

Plan task P1.SS2.SH1.T1. Decision D3 puts Commander berths at `.fleet/spacedock/cmd-<task>/` inside the repository. This spike measures creating a berth fresh against reusing one, and checks what the repository's own tools see under `.fleet/`.

## How to run

One command, unchanged in Git Bash on Windows and zsh on macOS. It needs git, node (22 or newer, for `fs.globSync`) and npm, and must be pointed at a throwaway clone because it adds an exclude line and creates and removes worktrees:

```sh
git clone --local <path-to-OmniRoute> /tmp/omniroute-spike && bash spikes/berth-policy/measure.sh /tmp/omniroute-spike 3
```

It prints per-run timings, the three medians, and two `RESULT` lines.

## What is measured

- **Fresh:** `git worktree add --detach` of HEAD, then `npm ci` in the new berth, then remove the berth. Repeated 3 times.
- **Reused:** one berth is built once (not timed), then each run does `git checkout --detach HEAD`, `git clean -fd`, and `npm install --prefer-offline` over the existing `node_modules`. Repeated 3 times. HEAD is the same commit, so the lockfile is unchanged: this is the best case for reuse.
- **Repository:** OmniRoute at v3.8.52 (npm, `package-lock.json`, about 3 GB of git history), measured in a local clone. The npm cache was already warm, so the install figures exclude first-time network download. Nothing in the owner's own copy was touched.

## Results

Median of 3 runs, milliseconds.

| Measurement | Windows | macOS |
|---|---|---|
| Fresh: `git worktree add` | 9180 (runs 8231, 9180, 9458) | not recorded |
| Fresh: `npm ci` | 94612 (runs 80216, 94612, 97735) | not recorded |
| Fresh total | about 103800 | not recorded |
| Reused: reset, clean, `npm install` | 8737 (runs 11631, 7818, 8737) | not recorded |
| `git status --porcelain` empty on the Planetary Surface | PASS | not recorded |
| Test command finds no files under `.fleet/` | PASS | not recorded |

The status check ran while a berth existed under `.fleet/spacedock/`. The test check expands the quoted globs of the repository's `test:unit` script (4 patterns, 7120 files) from the repository root and counts matches containing `.fleet/`: 0. This is a discovery check only; the test suite itself was not run.

## Keeping `.fleet/` out of `git status`

The script appends `/.fleet/` to `.git/info/exclude` (the common git directory, so it covers every worktree). It does not edit the committed `.gitignore`. Reasons: the Fleet Admiral's repositories belong to the Fleet Admiral and Fleet Command should not dirty their tracked files or force a commit on them; the exclude file is local, invisible to collaborators, and costs one line at spacedock setup. The cost is that a fresh clone has no rule until Fleet Command writes it, so spacedock setup must do this every time. A committed ignore rule would also work but changes the repository's history.

## Findings worth knowing

- On Windows, `git worktree remove --force` failed with "Filename too long" on a berth holding `node_modules`, even though the berth path was short. The script falls back to `rm -rf` plus `git worktree prune`, which worked. Fleet Command's berth cleanup needs the same fallback, or Windows long-path support turned on.
- `npm ci` deletes `node_modules` first, so a reused berth must use `npm install` (or skip install when the lockfile hash is unchanged) to keep the saving.
- Install dominates: about 91 percent of a fresh berth's cost.

## Recommendation

Built since: a returned Berth is kept and reused (`fleetctl berth return`, `src/berth.ts`). The macOS figures above were never recorded.

Reuse berths, one per Commander lane, and reset them between tasks with checkout and clean, running install only when the lockfile changed. On OmniRoute that costs about 9 seconds against about 104 seconds fresh on Windows, and the saving is almost entirely the dependency install. Reuse needs two guards: reset with `git clean -fd` (which keeps ignored `node_modules`) and re-run install when `package-lock.json` differs from the one last installed; a berth whose install fails or whose state looks dirty should be discarded and made fresh. Fresh berths remain the right choice for the first berth of a lane and for any task that changes dependencies. This recommendation rests on the Windows figures alone.
