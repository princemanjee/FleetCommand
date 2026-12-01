# 12: Agents started with no Task land in the Ad hoc Ship

Spec: `.scratch/review-fixes-d33728a/spec.md`

**What to build:** When FleetView starts an agent with no Task (the first chat message, the New Agent form), add a Task to the Spacedock's standing Ad hoc Ship (Planet 'Ad hoc' > Space Station 'Ad hoc' > Ship 'Ad hoc', created on first use the way the standing Bugs Ship is), titled with the message's first line and described by the whole message, then dispatch it (D20).

**Blocked by:** 11

**Status:** ready-for-agent

- [ ] A start with no Task adds a Task to the Ad hoc Ship and then dispatches it
- [ ] The Ad hoc Planet, Space Station and Ship are created in one plan write on first use and reused after
- [ ] Title = first line, description = whole message
