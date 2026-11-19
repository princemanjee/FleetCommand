// The second process of the event subscription test (plan task 31): connects to
// the private core named by its environment, changes a label on a terminal and
// then makes the program in it report a 7501 `blocked` status (the fake harness
// does that when it is sent the line `block`). Usage: bun events-actor.ts <terminal>
import { createHcClient } from "../../src/herdr/client.ts";
import { connectHc } from "../../src/herdr/transport.ts";

const terminal = process.argv[2];
if (terminal === undefined) {
  console.error("usage: events-actor.ts <terminal>");
  process.exit(2);
}
const session = await connectHc();
try {
  const client = createHcClient(session);
  await client.hello();
  await client.call("terminal.label", { terminal, labels: { phase: "one" } });
  await client.call("terminal.send", { terminal, text: "block" });
} finally {
  session.close();
}
