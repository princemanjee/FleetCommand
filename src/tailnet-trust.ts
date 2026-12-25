// Which machines of the tailnet are this account's own, and in plain words why one is not (task P30.SS1.SH1.T78).
//
// The member sync records a machine's ssh host key only at the Tailscale name or address of one of the account's own
// plain machines (src/fleet-roster.ts, task P30.SS1.SH1.T69). A machine that is tagged, is used or offers itself as an
// exit node, or is under another account is not one, and all that was said of it was "Host key verification failed".
// `readTailnet` keeps every peer with the rules that stop it, so the rule and its words come from one place.
import { sshTargetProblem } from "./ssh-target.ts";

/** A rule that keeps a machine from being trusted: what is so, and what to do about it. */
export interface TrustStop {
  /** Reads after "it": "is tagged in Tailscale". */
  is: string;
  /** What to do, without a full stop. `<machine>` stands for the machine's name. */
  fix: string;
}

export interface TailnetPeer {
  /** Lower case, without the last dot. */
  name: string;
  ips: string[];
  /** Empty for one of this account's own plain machines. */
  stops: TrustStop[];
}

const unset = (v: unknown) => v === undefined || v === null || v === false;
const noTags = (v: unknown) => unset(v) || (Array.isArray(v) && v.length === 0);
/** The tags in brackets, as Tailscale writes them; anything else is not repeated. */
const withTags = (v: unknown) => {
  const names = (Array.isArray(v) ? v : []).filter(
    (x) => typeof x === "string" && /^tag:[A-Za-z0-9-]+$/.test(x),
  );
  return names.length === 0 ? "" : ` (${names.join(", ")})`;
};
const UNTAG = "tailscale up --force-reauth --advertise-tags=";

/**
 * Every peer in `tailscale status --json` output with the rules that stop it, or undefined when the output does not
 * say whose the machines are: Tailscale is not running, or this machine's own account is not in it.
 */
export function readTailnet(stdout: string): TailnetPeer[] | undefined {
  try {
    const s = JSON.parse(stdout) as {
      BackendState?: string;
      Self?: { UserID?: unknown; Tags?: unknown };
      Peer?: unknown;
    };
    if (s.BackendState !== "Running") return undefined;
    const owner = s.Self?.UserID;
    if (typeof owner !== "number" || owner === 0) return undefined;
    const peers =
      typeof s.Peer === "object" && s.Peer !== null
        ? Object.values(s.Peer)
        : [];
    const out: TailnetPeer[] = [];
    for (const p of peers) {
      if (typeof p !== "object" || p === null) continue;
      const peer = p as Record<string, unknown>;
      const stops: TrustStop[] = [];
      const tagged = !noTags(peer.Tags);
      if (tagged)
        stops.push({
          is: `is tagged in Tailscale${withTags(peer.Tags)}, which makes it the tag's machine and not your account's`,
          fix: `on <machine>, sign in to Tailscale as yourself with no tags (${UNTAG})`,
        });
      if (!unset(peer.ExitNode))
        stops.push({
          is: "is the exit node this machine uses",
          fix: "on this machine, stop using it (tailscale set --exit-node=)",
        });
      if (!unset(peer.ExitNodeOption))
        stops.push({
          is: "offers itself as an exit node",
          fix: "on <machine>, stop offering it (tailscale set --advertise-exit-node=false)",
        });
      // A tagged machine is under no person's account: the tag is the rule to name, not the account.
      if (!tagged && (peer.UserID !== owner || !unset(peer.ShareeNode)))
        stops.push(
          noTags(s.Self?.Tags)
            ? {
                is: "is not under the Tailscale account this machine is signed in with",
                fix: "on <machine>, sign in to Tailscale with the account this machine uses (tailscale login)",
              }
            : {
                is: `is not under this machine's Tailscale account, because this machine itself is tagged${withTags(s.Self?.Tags)}`,
                fix: `on this machine, sign in to Tailscale as yourself with no tags (${UNTAG})`,
              },
        );
      out.push({
        name:
          typeof peer.DNSName === "string"
            ? peer.DNSName.trim().replace(/\.$/, "").toLowerCase()
            : "",
        ips: (Array.isArray(peer.TailscaleIPs) ? peer.TailscaleIPs : [])
          .filter((x): x is string => typeof x === "string")
          .map((x) => x.toLowerCase()),
        stops,
      });
    }
    return out;
  } catch {
    return undefined;
  }
}

const NOT_LISTED: TrustStop = {
  is: "is not in this machine's own Tailscale list",
  fix: "sign both machines in to Tailscale with the same account (tailscale login), until tailscale status here lists <machine>",
};

/**
 * A member's name as it may stand in words a person acts on. The member list is another machine's word, and a name can
 * carry a sentence, a command or a terminal's control characters, so only what a machine name is made of is repeated.
 */
export function shownName(name: string): string {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(name)
    ? name
    : "a machine with an invalid name";
}

/** The same for the host of an address in the list. */
export function shownHost(host: string): string {
  return /^[A-Za-z0-9:][A-Za-z0-9.:_-]{0,252}$/.test(host)
    ? host
    : "an invalid address";
}

/** Text that may hold another machine's words, without what a terminal obeys or what turns the text round. */
export function plainText(text: string): string {
  return text.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, "?");
}

/** `target`'s parts, when each may stand in a command a person copies: the member list is another machine's word. */
function plainTarget(
  target: string,
): { user?: string; host: string; port?: string } | undefined {
  if (sshTargetProblem(target) !== undefined) return undefined;
  const m = /^(?:([A-Za-z0-9._-]+)@)?([A-Za-z0-9._-]+)(?::(\d+))?$/.exec(
    target.trim().replace(/^ssh:\/\//i, ""),
  );
  if (m === null) return undefined;
  return {
    user: m[1],
    host: m[2] as string,
    port: m[3] === "22" ? undefined : m[3],
  };
}

/**
 * Why the member `name`, whose Tailscale hosts the list gives as `hosts` (its name, then its address), is not
 * trusted, and what to do; undefined when nothing stops the peer that is meant. `target` is where it was refused.
 */
export function whyNotTrusted(
  name: string,
  hosts: string[],
  peers: TailnetPeer[],
  target: string,
): string | undefined {
  const [first, ip] = hosts;
  const peer =
    peers.find((p) => p.name !== "" && p.name === first) ??
    (ip === undefined ? undefined : peers.find((p) => p.ips.includes(ip)));
  const stops = peer === undefined ? [NOT_LISTED] : peer.stops;
  if (stops.length === 0) return undefined;
  const who = shownName(name);
  return `${who} is not trusted here, so its ssh key was not recorded: it ${stops.map((s) => s.is).join(", and it ")}. What to do: ${stops.map((s) => s.fix.replaceAll("<machine>", () => who)).join("; ")}.${byHand("To leave Tailscale as it is", who, target)} Then run fleetctl sector sync.`;
}

/** The way that needs no Tailscale: ssh there once, by a person who looks at the key. */
function byHand(when: string, who: string, target: string): string {
  const at = plainTarget(target);
  return at === undefined
    ? ""
    : ` ${when}: on this machine, run ssh ${at.port === undefined ? "" : `-p ${at.port} `}${at.user === undefined ? "" : `${at.user}@`}${at.host} once, and answer yes if the key it shows is ${who}'s own.`;
}

/** Said when Tailscale here is off or cannot be read, so no rule can be named: that, and what to check. */
export function whyNotKnown(name: string, target: string): string {
  const who = shownName(name);
  return `${who} was refused for its ssh key, and why it is not trusted here is not known: Tailscale on this machine is off, or did not say whose machines it lists. What to check: on this machine, run tailscale status. If it says Tailscale is stopped or signed out, run tailscale up; if it does not list ${who}, sign both machines in with the same account (tailscale login).${byHand("To do without Tailscale", who, target)} Then run fleetctl sector sync.`;
}

/** The command that takes the key held for `target` off, or undefined when its host cannot stand in one. */
export function forgetKeyCommand(target: string): string | undefined {
  const at = plainTarget(target);
  if (at === undefined) return undefined;
  // known_hosts names a host on another port "[host]:port"; the quotes keep a shell from reading the brackets.
  return `ssh-keygen -R ${at.port === undefined ? at.host : `"[${at.host}]:${at.port}"`}`;
}
