# 11: FleetView starts with a Task go through dispatch

Spec: `.scratch/review-fixes-d33728a/spec.md`

**What to build:** Where FleetView starts an agent that has a Task, run `fleetctl dispatch <task>` instead of opening a terminal on the main checkout, for every caller (actions, the Agents view, chat, the dashboard, forms). Remove the recipe note that UI starts bypass the Berth.

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] In the FleetView stub harness, Start for an agent with a Task issues `fleetctl dispatch <task>`
- [x] No caller opens a terminal on the main checkout for a Task
- [x] The recipe note is removed
