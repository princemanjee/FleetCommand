---
title: Architecture decision records
---

<!-- Written by bun run docs:pages from the files in this folder. -->

# Architecture decision records

Each record gives a decision about how FleetCommand is built, the reasons and what it rules out.

- [FleetCommand adds no refusal layer to REA tasks or to the whole Assimilation](0001-no-rails-on-rea-tasks.md)
- [How each Ship Class answers approvals, and the Berth is not an operating-system boundary](0002-ship-class-approvals-and-the-berth-boundary.md)
- [A Sector is named by its herdr-core machine name, and the merge guard's Sectors are a list in the fleet settings](0003-sectors-past-two-machines.md)
- [One supervisor: the First Mate takes in cloudroom's Director](0004-one-supervisor-first-mate-takes-the-director.md)
- [Cloudroom's ideas are re-implemented on the owner's own resources, never run on its service](0005-cloudroom-ideas-on-the-owners-own-resources.md)
- [A lost Commander is resumed through its agent program's native session; sleep and teleport build on it](0006-resume-through-the-native-session.md)
- [The command guard is an accident net installed in every Berth, not a sandbox](0007-command-guard-is-an-accident-net.md)
- [Agent programs that speak ACP run under an ACP host in a herdr terminal](0008-acp-programs-run-under-an-acp-host.md)
- [Token counts come from the agent program's own usage; OmniRoute stays the source of dollars](0009-token-counts-come-from-the-agent-programs-own-usage.md)
- [A new tool takes over the old tool's data; it never keeps a second copy](0010-a-new-tool-takes-over-the-old-tools-data.md)
- [The site redo keeps the local Pages build and takes the design systems in as copied files](0011-site-redo-keeps-the-local-pages-build-and-copies-the-design-systems.md)
- [FleetView reads a live store, a copy of the ledgers, not every machine](0012-fleetview-reads-a-live-store-copy-not-every-machine.md)
- [A template change is kept in the project's own copy now, or made fleet-wide through a reviewed Task](0013-template-changes-project-copy-now-fleet-wide-through-a-task.md)
- [Every machine keeps a full copy, and only changes travel](0014-every-machine-keeps-a-full-copy-and-only-changes-travel.md)
