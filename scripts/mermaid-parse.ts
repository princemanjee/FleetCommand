// Parse every ```mermaid block of the files named on the command line with Mermaid itself, and print
// the ones Mermaid refuses as JSON lines {file, block, error} (P10.SS1.SH1.T6, bug B5). The browser
// draws a refused block as "Syntax error in text"; this finds it before the site ships.
//
// Mermaid sanitises labels with DOMPurify, which needs a browser window. Parsing does not depend on
// what the sanitiser keeps, so outside a browser it is stood in for by one that keeps the text.
import { readFileSync } from "node:fs";
import DOMPurify from "dompurify";

const purify = DOMPurify as unknown as Record<string, unknown> & {
  isSupported?: boolean;
};
if (!purify.isSupported) {
  purify.addHook = () => {};
  purify.removeHook = () => {};
  purify.removeHooks = () => {};
  purify.removeAllHooks = () => {};
  purify.sanitize = (s: string) => s;
}
const { default: mermaid } = await import("mermaid");
mermaid.initialize({ startOnLoad: false });

for (const file of process.argv.slice(2)) {
  const md = readFileSync(file, "utf8");
  let block = 0;
  for (const b of md.matchAll(/^```mermaid[^\n]*\n([\s\S]*?)^```/gm)) {
    block++;
    try {
      await mermaid.parse(b[1] ?? "");
    } catch (e) {
      const error = String((e as Error)?.message ?? e)
        .split("\n")
        .slice(0, 3)
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();
      console.log(JSON.stringify({ file, block, error }));
    }
  }
}
