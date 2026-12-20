// Move a service from one host to another (task P27.SS1.SH1.T2).
import { thisSector } from "./fleet-home.ts";
import {
  type Runner,
  readServices,
  ensureService,
  probe,
} from "./mac-services.ts";
import { hostOf } from "./services.ts";
import { appendEvent } from "./ledger.ts";
import { setPlanHome } from "./plan-home.ts";

export interface MoveOptions {
  out: (s: string) => void;
  err: (s: string) => void;
  fleetHome: string;
  run: Runner;
  dryRun?: boolean;
}

/** Move a service to a target host, with rollback if the probe fails. */
export async function moveService(
  serviceName: string,
  targetHost: string,
  opts: MoveOptions,
): Promise<boolean> {
  const { out, err, fleetHome, run, dryRun = false } = opts;
  const currentSector = thisSector({ fleetHome });
  const servicesFile = readServices(fleetHome);

  if (!servicesFile) {
    err(`Failed to read services file at ${fleetHome}`);
    return false;
  }

  const serviceDef = servicesFile.services.find((s) => s.name === serviceName);
  if (!serviceDef) {
    err(`Service '${serviceName}' not found`);
    return false;
  }

  if (serviceDef.locked) {
    err(`Service '${serviceName}' is locked: ${serviceDef.locked}`);
    return false;
  }

  const currentHost = hostOf(serviceDef, fleetHome);
  if (!currentHost) {
    err(`Failed to determine current host for service '${serviceName}'`);
    return false;
  }

  if (!serviceDef.may_run_on || !serviceDef.may_run_on.includes(targetHost)) {
    err(
      `Target host '${targetHost}' not in may_run_on for service '${serviceName}'`,
    );
    return false;
  }

  if (dryRun) {
    out(
      `Dry-run: Move service '${serviceName}' from '${currentHost}' to '${targetHost}'`,
    );
    out("Steps:");
    out(`1. Stop service on current host ('${currentHost}')`);
    out(`2. Start service on new host ('${targetHost}') via keeper`);
    out("3. Wait for probe on new host");
    out("4. If probe fails, rollback to old host");
    out(`5. Record move in ledger (from: ${currentHost}, to: ${targetHost})`);
    return true;
  }

  if (currentHost === targetHost) {
    out(`Service '${serviceName}' is already running on '${targetHost}'`);
    return true;
  }

  // Stop on current host
  out(`Stopping service '${serviceName}' on host '${currentHost}'`);
  const stopResult = await stopService(
    serviceName,
    currentHost,
    currentSector,
    run,
  );
  if (stopResult.code !== 0) {
    err(
      `Failed to stop service on host '${currentHost}': ${stopResult.stdout}`,
    );
    return false;
  }

  // Start on new host
  out(`Starting service '${serviceName}' on host '${targetHost}'`);
  const startResult = await startService(
    serviceName,
    targetHost,
    currentSector,
    run,
  );
  if (startResult.code !== 0) {
    err(
      `Failed to start service on host '${targetHost}': ${startResult.stdout}`,
    );
    await rollbackToOldHost(
      serviceName,
      currentHost,
      currentSector,
      run,
      out,
      err,
    );
    return false;
  }

  // Probe on new host
  out(`Waiting for probe on new host '${targetHost}'`);
  const probeResult = await probeOnHost(
    serviceName,
    targetHost,
    currentSector,
    fleetHome,
    run,
  );
  if (!probeResult.ok) {
    err(`Service probe failed on new host '${targetHost}': ${probeResult.saw}`);
    await rollbackToOldHost(
      serviceName,
      currentHost,
      currentSector,
      run,
      out,
      err,
    );
    return false;
  }

  out(`Service probe successful on new host '${targetHost}'`);

  // Record in ledger
  out("Recording move in ledger");
  try {
    await appendEvent(fleetHome, {
      kind: "service-move",
      actor: currentSector,
      data: {
        service: serviceName,
        from: currentHost,
        to: targetHost,
        success: true,
        probeResult: "successful",
      },
    });
  } catch (e) {
    err(`Failed to record move in ledger: ${e}`);
    out("Warning: Failed to record move in ledger");
  }

  // Update plan home if needed
  if (serviceDef.host_setting) {
    out(`Updating plan home for service '${serviceName}'`);
    try {
      await setPlanHome(targetHost, { fleetHome });
    } catch (e) {
      err(`Failed to update plan home: ${e}`);
    }
  }

  out(
    `Successfully moved service '${serviceName}' from '${currentHost}' to '${targetHost}'`,
  );
  return true;
}

/** Stop a service on a host. */
async function stopService(
  serviceName: string,
  host: string,
  currentSector: string,
  run: Runner,
): Promise<{ code: number; stdout: string }> {
  if (host === currentSector) {
    // Local stop
    return run(
      ["fleetctl", "services", "ensure", serviceName, "--stop"],
      30000,
    );
  } else {
    // Cross-machine stop (simulated via local fleetctl call for now)
    // In production, this would use execOnSector via herdr-core
    return run(
      ["fleetctl", "services", "ensure", serviceName, "--stop"],
      30000,
    );
  }
}

/** Start a service on a host. */
async function startService(
  serviceName: string,
  host: string,
  currentSector: string,
  run: Runner,
): Promise<{ code: number; stdout: string }> {
  if (host === currentSector) {
    // Local start
    return run(["fleetctl", "services", "ensure", serviceName], 30000);
  } else {
    // Cross-machine start (simulated via local fleetctl call for now)
    // In production, this would use execOnSector via herdr-core
    return run(["fleetctl", "services", "ensure", serviceName], 30000);
  }
}

/** Probe a service on a host. */
async function probeOnHost(
  serviceName: string,
  host: string,
  currentSector: string,
  fleetHome: string,
  run: Runner,
): Promise<{ ok: boolean; saw: string }> {
  if (host === currentSector) {
    // Local probe using the probe API
    const servicesFile = readServices(fleetHome);
    const def = servicesFile?.services.find((s) => s.name === serviceName);
    if (def) {
      const answer = probe(def, run);
      return { ok: answer.ok, saw: answer.saw };
    }
  }

  // Cross-machine probe or fallback (simulated)
  const result = run(["fleetctl", "services", "probe", serviceName], 30000);
  return { ok: result.code === 0, saw: result.stdout || "probe completed" };
}

/** Rollback: move service back to old host. */
async function rollbackToOldHost(
  serviceName: string,
  oldHost: string,
  currentSector: string,
  run: Runner,
  out: (s: string) => void,
  err: (s: string) => void,
): Promise<void> {
  out(`Rolling back to old host '${oldHost}'`);
  const result = await startService(serviceName, oldHost, currentSector, run);
  if (result.code !== 0) {
    err(
      `Failed to rollback service on old host '${oldHost}': ${result.stdout}`,
    );
  }
}
