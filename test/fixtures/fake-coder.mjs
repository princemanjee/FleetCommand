// A stand-in for a coding harness (plan task 122): asks the model through StarFleet Command
// once, with the Ship's key, then fixes slug.mjs in the current folder the way a model would.
import { writeFileSync } from "node:fs";

const base = process.env.ANTHROPIC_BASE_URL ?? process.env.FAKE_GATEWAY;
const key =
  process.env.ANTHROPIC_AUTH_TOKEN ?? process.env.FLEET_LOCAL_MODEL_KEY;
const res = await fetch(`${base}/v1/chat/completions`, {
  method: "POST",
  headers: {
    "content-type": "application/json",
    authorization: `Bearer ${key}`,
  },
  body: JSON.stringify({
    model: process.env.FAKE_MODEL ?? "omlx/qwen-test",
    messages: [{ role: "user", content: "fix slugify" }],
  }),
});
if (!res.ok) process.exit(2);
writeFileSync(
  "slug.mjs",
  'export function slugify(t) { return t.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, ""); }\n',
);
