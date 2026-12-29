// FleetCommand starts no Codex on Windows (task P30.SS1.SH1.T134). A test file about what a
// Codex start does, always against a fake core, turns the switch on for its own tests.
import { afterAll, beforeAll } from "bun:test";
import { codexOnWindows } from "../src/adapters.ts";

export function allowCodexOnWindows(): void {
  beforeAll(() => {
    codexOnWindows.allowed = true;
  });
  afterAll(() => {
    codexOnWindows.allowed = false;
  });
}
