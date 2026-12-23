// What the delta-store container runs (containers/delta-store/docker-compose.yml): the master over /data, with the
// machines' password hashes from /server/tokens.json. fleetctl carries it as text (src/delta-master-embedded.ts).
import { DELTA_PORT, DeltaMaster, tokensFrom } from "./delta-master.ts";

const log = (line: string) =>
  console.log(`${new Date().toISOString()} ${line}`);
const master = new DeltaMaster({
  dir: process.env.DELTA_DIR ?? "/data/copy",
  tokens: tokensFrom(process.env.DELTA_TOKENS ?? "/server/tokens.json"),
  port: Number(process.env.DELTA_PORT ?? DELTA_PORT),
  log,
});
const port = master.listen();
log(
  `delta master: listening on ${port}, change ${master.copy.meta.seq}, epoch ${master.copy.meta.epoch}`,
);
for (const sig of ["SIGTERM", "SIGINT"] as const)
  process.on(sig, () => {
    master.stop().then(() => process.exit(0));
  });
