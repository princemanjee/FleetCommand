// usage: bun stop-half-way.ts <pid>
// For test/agent-tree.test.ts: begins to end the tree under <pid> the way a stop does, and
// stands still at the moment the tree is held still and not yet told to end. It prints
// `held` then. The test ends this program there, as a stop that is killed half-way.
import { endTree, localTreeHost, seeTree } from "../../src/agent-tree.ts";

const host = localTreeHost();
host.end = async () => {
  console.log("held");
  await new Promise(() => {});
};
setInterval(() => {}, 1000);
const seen = await seeTree(host, Number(process.argv[2]));
await endTree(host, seen ?? [], {});
