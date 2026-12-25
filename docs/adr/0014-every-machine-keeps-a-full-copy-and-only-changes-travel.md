# Every machine keeps a full copy, and only changes travel

Status: proposed. Built in Task P30.SS1.SH1.T15 on 2026-12-23. It replaces ADR 0012 once it is proven in the owner's window; until then both run.

The owner's words on 22 December 2026: "make sure that data is stored locally and remotely and synchronizes with the primary docker container hosting the data once the connection is established". And: "if the only data that needs to be transported is the deltas.. you're talking BYTES not even KILOBYTES" (spelling corrected).

## Decision

1. The master copy is one small program of our own in Docker on the Mac. Every machine keeps a full copy on its own disk.
2. A change is written to the machine's own copy first, then sent as the changed fields only. With no connection it waits there.
3. The newest change wins, field by field. An owner's input that loses is kept and flagged, never dropped.
4. The whole copy is checked every 5 minutes and on demand.
5. A Linux container reads from its host over Docker's network.

## Why not the live store's NATS server

NATS keeps one whole value per key and the last writer wins. It has no per-field merge and no way to notice that an owner's input lost. A machine that was cut off had to read every key again, and each window held its own connection. The merge has to run where the order is decided, so it is the master's own work.

## What it rules out

- A page that reads the network, or that is blank because a machine is away.
- A second master. A machine that cannot reach the Mac works on its own copy.
- Sending a whole value when one field changed.

## Consequences

- One more program runs on the Mac until the live store goes.
- A field changed on another machine shows everywhere, but is not written into the owning machine's plan. The ledgers and plans stay the record (ADR 0010).
