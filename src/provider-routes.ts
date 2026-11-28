// The owner's provider routes (plan task P8.SS1.SH1.T57): how each provider is reached, fixed
// in code so dispatch enforces them instead of an agent remembering them.
//
//  - oMLX: the OpenAI-style API at http://127.0.0.1:8000/v1, no real key, run only through
//    OpenCode, never Codex.
//  - Antigravity: its existing login on the machine.
//  - Perplexity: in Chrome, never an API key.
//  - No route ever offers an API key.
//
// The charter's `[routes]` table may restate them (`omlx = "opencode"`, `antigravity = "login"`,
// `perplexity = "chrome"`) but cannot change them. Standard library only.

/** The providers with a fixed route. */
export const ROUTED_PROVIDERS = ["omlx", "antigravity", "perplexity"] as const;
export type RoutedProvider = (typeof ROUTED_PROVIDERS)[number];

/** Each provider's route, as the charter's `[routes]` key spells it. */
export const PROVIDER_ROUTES: Readonly<Record<RoutedProvider, string>> = {
  omlx: "opencode",
  antigravity: "login",
  perplexity: "chrome",
};

/** What each route means, for messages and the charter's documentation. */
export const PROVIDER_ROUTE_RULES: Readonly<Record<RoutedProvider, string>> = {
  omlx: "oMLX (the OpenAI-style API at http://127.0.0.1:8000/v1, no real key) runs only through OpenCode, never Codex",
  antigravity: "Antigravity uses its existing login, never an API key",
  perplexity: "Perplexity runs in Chrome, never an API key",
};

/** The oMLX server's address on the machine it runs on. */
export const OMLX_SERVER = "http://127.0.0.1:8000/v1";

/** The one harness a local (oMLX) route may run through. */
export const LOCAL_ROUTE_HARNESS = "opencode";

/**
 * Why a class and route break the owner's routes, or null when they keep them. A local route
 * (`--local`, `--local-server`, ...) is the oMLX route, so it runs only through OpenCode.
 */
export function providerRouteProblem(
  className: string,
  localRoute: boolean,
  /** How the caller names the class and the fix, e.g. for `fleetctl agent launch <class>`. */
  how: { named: string; fix: string } = {
    named: `--class ${className}`,
    fix: `--class ${LOCAL_ROUTE_HARNESS} (or leave --class out)`,
  },
): string | null {
  if (!localRoute) return null;
  if (className === LOCAL_ROUTE_HARNESS) return null;
  return `${how.named} with a local route breaks the owner's provider routes: ${PROVIDER_ROUTE_RULES.omlx}. Use ${how.fix}, or drop the --local flags`;
}
