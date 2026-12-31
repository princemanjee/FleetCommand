// Task P31.SS1.SH1.T29: the text-box left-press cases live in p31-boxes-take-a-click-child.ts. They load the page
// modules into one process, which breaks the other p31 tests that load them too, so this parent runs them in a
// process of their own and checks that it passed.
import { expect, it } from "bun:test";
import { join } from "node:path";

it("every middle-pane text box keeps the keyboard on left press (run in its own process)", async () => {
  const child = Bun.spawn(
    [
      process.execPath,
      "test",
      join(import.meta.dir, "p31-boxes-take-a-click-child.ts"),
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  const [out, err] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  const code = await child.exited;
  const log = `${out}\n${err}`;
  expect(code, log).toBe(0);
  expect(log).toMatch(/\b0 fail\b/);
}, 120_000);
