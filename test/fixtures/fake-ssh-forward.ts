// A stand-in for `ssh -N -L <bind>:<lport>:<rhost>:<rport> <host>` (task P19.SS3.SH1.T2): it
// listens on the local side and pipes every connection to <rhost>:<rport> on this machine, the
// way a forward to a Sector's loopback does. Host "refuse" exits 255 as a refused key would.
import { connect, createServer } from "node:net";

const args = process.argv.slice(2);
const spec = args[args.indexOf("-L") + 1] ?? "";
const host = args[args.length - 1];
if (host === "refuse") {
  console.error("Permission denied (publickey).");
  process.exit(255);
}
const [bind, lport, rhost, rport] = spec.split(":");
const server = createServer((c) => {
  const up = connect({ host: rhost, port: Number(rport) });
  c.pipe(up).pipe(c);
  up.on("error", () => c.destroy());
  c.on("error", () => up.destroy());
});
server.on("error", (e) => {
  console.error(`bind: ${e.message}`);
  process.exit(255);
});
server.listen(Number(lport), bind);
