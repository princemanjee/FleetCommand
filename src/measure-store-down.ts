// Task P26.SS5.SH1.T2: `scripts/measure-screens.ts --store-down` draws the pages with the store unreachable. It changes
// nothing on the store: only the join record the draw reads is pointed at 127.0.0.1 and a port nothing listens on, so the
// connection is refused at once, as when the store is stopped. The password and the saved last values stay the real ones.
import { createServer } from "node:net";

/** A TCP port on 127.0.0.1 that nothing listens on (it was free a moment ago). */
export async function closedPort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });
}

/** `joinText` (a join.json) with the store's address replaced by one that refuses connections; null stays null. */
export function pointJoinAtDeadPort(
  joinText: string | null,
  port: number,
): string | null {
  if (joinText === null) return null;
  const join = JSON.parse(joinText.replace(/^\uFEFF/, ""));
  return JSON.stringify({
    ...join,
    host: "127.0.0.1",
    tcpPort: port,
    wsPort: port,
  });
}
