# 01: Prove the FleetView window can open a WebSocket to the Mac on the Mac, PC and ROG before anything depends on it

**Epic:** Live store: FleetView's pages read live values from one place. **Feature:** The live store on the Mac (decisions D1, D6, D9). **Sprint:** Run the store and let every machine reach it.

**Plan Task:** P26.SS1.SH1.T1

**What to build:** A proving step (owner D3: "The window connects to the store itself over WebSocket"). Find how a Herdr mod is granted the network capability (capabilities.network; FleetView's mod.json declares none today) and grant FleetView only the store's address. With a throwaway NATS server on the Mac (WebSocket listener, TLS from the fleet's own CA, the one starfleet_command_ca names), open the window's websocket module to it from the real window on each machine, send CONNECT and PING, get PONG, and time 100 round trips. Record per machine: capability granted or refused and how, certificate accepted or refused, median and worst round trip, in .scratch/live-store/measurements.md. If the capability or the certificate fails on any machine, stop and put the finding on the Decisions page before the Tasks after this one start.

**Priority:** urgent

**Blocked by:** None (can start immediately)

**Status:** ready (D1-D7 answered 19 Dec; P26.SS1.SH1.T2 and T3 wait on D9, P26.SS5.SH1.T1 on D8 and D10)

**Spec:** .scratch/live-store/spec.md

- [ ] On the Mac, the PC and the ROG the window opened a TLS WebSocket to the Mac and got PONG; median and worst of 100 round trips recorded
- [ ] The capability FleetView holds names the store's address only
- [ ] Nothing else changed in FleetView; the throwaway server is stopped
- [ ] If any machine failed, a held decision with the finding exists and the Tasks after this one wait on it
- [ ] `bun run check` passes

## Try it

1. Open .scratch/live-store/measurements.md and read the 'Window WebSocket' table: three machines, capability, certificate, median and worst
2. On the PC, open FleetView and check every page draws as before

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P26.SS1.SH1.T1.TG1 | Find and grant the mod network capability for the store's address only; a throwaway TLS NATS WebSocket server on the Mac; CONNECT/PING/PONG timed inside the window | Mac · Claude Code · Opus |
| P26.SS1.SH1.T1.TG2 | Run it 100 times on the Mac, the PC and the ROG and record the table | Mac · Claude Code · Haiku |
