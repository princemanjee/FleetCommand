// Which build of the mod this is. `fleetctl install ui` writes this file in the home's copy with a hash of the mod's files
// (src/install.ts, task P30.SS1.SH1.T13); "dev" is a source checkout, whose saved files always load again. Read by main.js.
export const BUILD_ID = "dev";
