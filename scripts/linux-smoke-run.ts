// `bun run smoke:linux`: run the Linux smoke test through WSL (see scripts/linux-smoke.ts).
import { runLinuxSmoke } from "./linux-smoke.ts";

const code = await runLinuxSmoke({
  out: (l) => console.log(l),
  distro: process.env.FLEET_SMOKE_WSL_DISTRO,
});
process.exit(code);
