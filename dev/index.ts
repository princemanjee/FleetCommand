// The dev entry (decision D23): the dev gates, the zero-token check and the stand-in harness,
// for FleetCommand's own development. The product loads this file at run time, and only from a
// source checkout (src/dev-entry.ts); a compiled `fleetctl` holds none of it.
export { runDevCommand } from "./dev-gate.ts";
