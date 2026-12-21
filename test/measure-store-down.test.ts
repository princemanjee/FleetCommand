import { expect, test } from "bun:test";
import { closedPort, pointJoinAtDeadPort } from "../src/measure-store-down.ts";

test("the join record keeps its machine but points at a dead address", () => {
  const out = JSON.parse(
    pointJoinAtDeadPort(
      '\uFEFF{"machine":"m","hub":"local","host":"100.1.2.3","tcpPort":4222,"wsPort":8080}',
      45678,
    ) as string,
  );
  expect(out).toEqual({
    machine: "m",
    hub: "local",
    host: "127.0.0.1",
    tcpPort: 45678,
    wsPort: 45678,
  });
});

test("no join record stays none", () => {
  expect(pointJoinAtDeadPort(null, 1)).toBeNull();
});

test("the port it picks refuses connections", async () => {
  const port = await closedPort();
  let refused = false;
  try {
    await Bun.connect({ hostname: "127.0.0.1", port, socket: { data() {} } });
  } catch {
    refused = true;
  }
  expect(refused).toBe(true);
});
