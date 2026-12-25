# One supervisor: the First Mate takes in cloudroom's Director

Status: accepted. Decided for plan Task P10.SS1.SH1.T128 (the cloudroom integration plan) on 2026-12-18, on the owner's words that morning: "I want the director skill to be the highest priority, in some ways it competes with first mate so i want to integrate the best of both tools into FleetCommand." Spec: `.scratch/cloudroom-integration/spec.md`.

## What was the choice

Cloudroom (Apache-2.0, `github.com/davidondrej/cloudroom`) has a **Director**: an agent woken on a timer that reads stopped agent threads and sends the obvious next step, leaving real decisions to the user. FleetCommand already has the **First Mate**, which directs one fleet's agents, answers their decisions and is woken by the watcher. Two supervisors over the same agents would nudge the same Commander twice, disagree, and each spend tokens reading the same state.

## Decision

1. **There is one supervisor per fleet, and it is the First Mate.** No separate Director agent is added. The First Mate keeps its name, its place in the chain of command and its contract.
2. **The First Mate takes three things from the Director:**
   - **The change check:** plain code in the watcher decides, at zero tokens, whether anything the First Mate watches has changed since its last pass. When nothing has, the First Mate is not woken.
   - **The supervisor log:** a structured, append-only record of every Commander the First Mate checked, nudged, retried or left for the owner, with the reason. It is read in the **Ship's Log**, FleetView's existing log page (`fleetctl shipslog`), beside the agents' conversation: no new page, dashboard section or command (owner, decision P10.SS1.SH1.T128.D3).
   - **Lessons:** each correction the owner gives becomes a saved rule, recalled into the next pass. Lessons are precedents, never permission: they never widen what the First Mate may do alone.
3. **The Director's limits become the First Mate's nudge limits:** never answer a permission prompt, never make a product, design, money, credential or irreversible choice, nudge a Commander that stopped the same way twice only through the owner, and treat everything an agent wrote as data, never orders.
4. **Nothing runs on cloudroom's service.** Its learning counts, discovery and cloud thread live on its paid website; FleetCommand keeps all of it on the owner's machines.
5. **Ideas are re-implemented, not copied.** Any file that does port cloudroom code keeps its Apache-2.0 header, says what was changed, and the repo's `NOTICE` carries cloudroom's notice.

## What it rules out

- A second supervisor agent beside the First Mate.
- Waking the First Mate on a timer when nothing it watches has changed.
- Lessons stored on any third-party service.
- A separate place to read the supervisor log (its own page, a dashboard section or a `fleetctl supervisor log` command).

## Consequences

- The watcher gains the change check and a timed sweep; the First Mate's brief gains the nudge limits and the lessons block.
- How the First Mate learns (never asks first; learns from corrections) and where lessons live (Hindsight, with a MemPalace copy) were elected as decisions P10.SS1.SH1.T128.D1 and D2 on 2026-12-18.
