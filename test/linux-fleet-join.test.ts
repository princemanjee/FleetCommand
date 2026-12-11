// The containers' way into the whole fleet (scripts/linux-fleet-join.ts, task P2.SS1.SH1.T69):
// the relay's list, the Mac's authorized_keys line and the join commands. No SSH, no Docker.
import { describe, expect, test } from "bun:test";
import {
  authorizedLine,
  fleetTargets,
  isContainerKeyLine,
  joinArgs,
  KEY_COMMENT,
  relayScript,
  viaScript,
  withContainerKey,
} from "../scripts/linux-fleet-join.ts";

const SECTORS = JSON.stringify({
  members: [
    {
      name: "fc-ubuntu",
      how: "direct",
      state: "connected",
      target: "ssh://fleet@127.0.0.1:2221",
    },
    { name: "mac", how: "this_machine" },
    { name: "pc", how: "direct", state: "connected", target: "princ@PC.local" },
    {
      name: "rog",
      how: "direct",
      state: "unreachable",
      target: "prince@10.0.0.177",
    },
  ],
});

describe("the containers' way into the fleet", () => {
  test("lists the Mac, the PC and the ROG, never a container, and the ROG as optional", () => {
    expect(fleetTargets(SECTORS)).toEqual([
      { name: "mac", ssh: "local" },
      { name: "pc", ssh: "princ@PC.local", optional: false },
      { name: "rog", ssh: "prince@10.0.0.177", optional: true },
    ]);
    expect(fleetTargets("not json")).toEqual([]);
  });

  test("the relay runs a line on a listed machine only, and refuses anything else", () => {
    const r = relayScript(fleetTargets(SECTORS));
    expect(r).toContain(`'mac') exec /bin/sh -c "$rest"`);
    expect(r).toContain(
      `'pc') exec ssh -o BatchMode=yes -o ConnectTimeout=10 -- 'princ@PC.local' "$rest"`,
    );
    expect(r).toContain("fleet relay: no machine named");
    expect(r).not.toContain("fc-ubuntu");
    // a name or target with shell characters is left out, never quoted into the script
    const bad = relayScript([
      { name: "x'; rm -rf ~; '", ssh: "local" },
      { name: "ok", ssh: "a b" },
    ]);
    expect(bad).not.toContain("rm -rf");
    expect(bad).not.toContain("'ok'");
  });

  test("the Mac's line is limited to Docker's addresses, the relay and no terminal or forwarding", () => {
    const line = authorizedLine(
      "ssh-ed25519 AAAA fleet-container-key\n",
      "/Users/m/.ssh/fleet-container-relay.sh",
    );
    expect(line).toBe(
      `from="127.0.0.1,::1,172.16.0.0/12,192.168.65.0/24",command="/Users/m/.ssh/fleet-container-relay.sh",restrict ssh-ed25519 AAAA ${KEY_COMMENT}`,
    );
    expect(isContainerKeyLine(line)).toBe(true);
    expect(isContainerKeyLine("ssh-ed25519 BBBB me@mac")).toBe(false);
  });

  test("the line is set once and replaced, other keys untouched", () => {
    const mine = "ssh-ed25519 MINE me@mac";
    const one = withContainerKey(`${mine}\n`, "L1 fleet-container-key");
    expect(one).toBe(`${mine}\nL1 fleet-container-key\n`);
    expect(withContainerKey(one, "L2 fleet-container-key")).toBe(
      `${mine}\nL2 fleet-container-key\n`,
    );
  });

  test("a container joins a machine with hc's --via, through the Mac's script", () => {
    expect(joinArgs({ name: "pc", ssh: "u@pc" })).toEqual([
      "machine",
      "add",
      "--name",
      "pc",
      "--via",
      "sh /home/fleet/.ssh/mac/via.sh pc",
      "--json",
    ]);
    const v = viaScript("macuser");
    expect(v).toContain("macuser@host.docker.internal");
    expect(v).toContain('"$target $*"');
  });
});
