import { AXES, AXIS_TRAVEL_SETTINGS, DEFAULT_MACHINE_SETTINGS, validateMachineSettings } from "./config.js";
import { SIMULATION_FAULT_INPUTS, validateCommand } from "./protocol.js";
import { getJobGeometry } from "./workspace.js";
import { rasterPassSamples, samplePositionMm } from "./raster.js";

// Arbitrary virtual coordinates and timings. These do not describe the engraver.
const HOME_STEP_MS = 200;
const TICK_MS = 40;
const MAX_SEGMENTS_PER_TICK = 4096;
const STATIONARY = new Set(["ready", "stopped", "completed"]);
const HISTORY_LIMIT = 60;
const FAULT_DETAILS = {
  "interlock-open": ["interlock", "The virtual enclosure door opened.", "Close the virtual door."],
  "limit-x": ["limit", "Unexpected X-axis limit switch activation.", "Clear the virtual X limit."],
  "limit-y": ["limit", "Unexpected Y-axis limit switch activation.", "Clear the virtual Y limit."],
  "limit-z": ["limit", "Unexpected Z-axis limit switch activation.", "Clear the virtual Z limit."],
  "controller-error": ["controller", "The simulated controller reported an error.", "Clear the simulated controller error."],
  "communication-loss": ["communication", "Communication with the simulator was lost.", "Restore simulator communication."],
  "emergency-stop": ["emergency", "Virtual emergency stop latched.", "Reconnect if needed, then use Recover simulator to release the virtual latch."],
  "simulation-error": ["controller", "Simulated execution failed.", "Recover the simulator and check the job settings."]
};
const UNKNOWN_POSITION = Object.freeze({ x: null, y: null, z: null });
const browserClock = {
  now: () => performance.now(),
  schedule: (callback, delay) => setTimeout(callback, delay),
  cancel: (timer) => clearTimeout(timer)
};

function snapshotJob(raster, machine) {
  if (!raster) throw new Error("The application job was not found.");
  const geometry = getJobGeometry(raster, machine);
  const { rows, columns, maxPasses, levels } = raster;
  if (![rows, columns].every((size) => Number.isInteger(size) && size >= 1 && size <= 400) ||
      !Number.isInteger(maxPasses) || maxPasses < 1 || maxPasses > 8 ||
      !(levels instanceof Uint8Array) || levels.length !== rows * columns) {
    throw new Error("Invalid simulation raster.");
  }
  // Private copy. The caller never receives a reference to these pass levels.
  const copiedLevels = new Uint8Array(levels);
  let engravingCount = 0;
  for (const level of copiedLevels) {
    if (level > maxPasses) throw new Error("A raster cell exceeds the maximum pass count.");
    engravingCount += level;
  }
  return Object.freeze({ ...geometry, rows, columns, maxPasses, levels: copiedLevels, engravingCount });
}

function* jobSegments(raster) {
  const { xMm, yMm, rightMm, bottomMm, rows, columns, maxPasses } = raster;
  for (let pass = 1; pass <= maxPasses; pass += 1) {
    for (const { row, column, travelBefore } of rasterPassSamples(raster, pass)) {
      const x = samplePositionMm(column, columns, xMm, rightMm);
      const y = samplePositionMm(row, rows, yMm, bottomMm);
      if (travelBefore) yield { x, y, engraving: false };
      yield { x, y, engraving: true };
    }
  }
}

function segmentLength(raster, from, target) {
  const distance = from ? Math.hypot(target.x - from.x, target.y - from.y) : 0;
  // Starting each contiguous run includes one sample pitch of virtual dwell.
  return target.engraving && distance === 0 ? raster.widthMm / raster.columns : distance;
}

/** Measure the same ordered operations used by playback, excluding the first travel. */
export function measureSimulationPath(raster) {
  let first = null;
  let previous = null;
  let engravingMm = 0;
  let travelMm = 0;
  for (const target of jobSegments(raster)) {
    first ??= target;
    const length = segmentLength(raster, previous, target);
    if (target.engraving) engravingMm += length;
    else travelMm += length;
    previous = target;
  }
  return { first, engravingMm, travelMm };
}

const milliseconds = (distance, speed) => distance / speed * 60000;

export function estimateSimulationDuration(path, { percent, feed, travel }, position) {
  if (!path.first || percent === 0) return { durationMs: 0, excludesInitialTravel: false };
  const known = Number.isFinite(position?.x) && Number.isFinite(position?.y);
  const initialMm = known ? Math.hypot(path.first.x - position.x, path.first.y - position.y) : 0;
  const durationMs = milliseconds(path.engravingMm, feed) + milliseconds(path.travelMm + initialMm, travel);
  return { durationMs, excludesInitialTravel: !known };
}

/** Implements async execute and status subscriptions without using USB or a firmware codec. */
export function createSimulator({
  getMachineSettings = () => DEFAULT_MACHINE_SETTINGS,
  getJob = () => undefined,
  clock = browserClock
} = {}) {
  const events = new EventTarget();
  let machine;
  let requestedSettings;
  let connection = "disconnected";
  let machineState = "disconnected";
  let homed = false;
  let homingAxis = null;
  let homingLimitAxis = null;
  let position = { ...UNKNOWN_POSITION };
  let power = 50;
  let engravingSpeed = 800;
  let travelSpeed = 2000;
  let playbackMultiplier = 1;
  let progress = 0;
  let laserEnabled = false;
  const faults = new Map();
  let faultHistory = Object.freeze([]);
  let historyId = 0;
  let awaitingRecoveryHome = false;
  let prepared;
  let run;
  let completedTiming = null;
  let trailJob = null;
  const emptyBatch = Object.freeze([]);
  let timer;
  let generation = 0;

  const conditionPresent = (code) => faults.get(code)?.conditionPresent === true;
  const safetyClear = () => connection === "connected" && faults.size === 0;
  const recoveryBlockers = () => [...faults.values()].filter((fault) =>
    fault.conditionPresent && fault.code !== "emergency-stop");

  function availableOperations() {
    const connected = connection === "connected";
    const permitted = safetyClear();
    const stationary = permitted && STATIONARY.has(machineState) && homed;
    const running = machineState === "running";
    const paused = machineState === "paused";
    const recoverFaults = connected && faults.size > 0 && recoveryBlockers().length === 0;
    return {
      connect: connection === "disconnected",
      disconnect: connection !== "disconnected",
      setConfiguration: !running && !paused && machineState !== "homing",
      home: permitted && (machineState === "idle" || stationary),
      jog: stationary,
      prepareJob: stationary,
      startJob: machineState === "ready" && stationary && Boolean(prepared),
      pauseJob: permitted && running,
      resumeJob: permitted && paused && Boolean(run),
      stopJob: permitted && (running || paused),
      emergencyStop: connected && !conditionPresent("emergency-stop"),
      recoverFaults,
      recoverEmergencyStop: recoverFaults && conditionPresent("emergency-stop"),
      setPlaybackSpeed: !running && !paused
    };
  }

  const canChangeFault = (code) => connection === "connected" ||
    (connection === "lost" && code === "communication-loss");

  function faultTestingStatus() {
    return Object.freeze(Object.fromEntries(SIMULATION_FAULT_INPUTS.map((code) => {
      const canChange = canChangeFault(code);
      return [code, Object.freeze({ canChange, active: canChange ? conditionPresent(code) : null })];
    })));
  }

  function status(engravedSegments = emptyBatch) {
    const jobTiming = run ? timing(run, run.elapsedMs) : completedTiming;
    const telemetry = connection === "connected";
    const limitSwitches = Object.fromEntries(AXES.map((axis) => {
      const triggered = conditionPresent(`limit-${axis}`);
      return [axis, !telemetry ? null : triggered ? "unexpected" : homingLimitAxis === axis ? "homing" : "clear"];
    }));
    const workspaceBoundaries = Object.fromEntries(AXES.map((axis) => [
      axis, telemetry && homed ? position[axis] === 0 || position[axis] === machine[AXIS_TRAVEL_SETTINGS[axis]] : null
    ]));
    return Object.freeze({
      simulated: true,
      connection, machineState, homingAxis,
      homed: telemetry ? homed : null,
      positionMm: telemetry ? Object.freeze({ ...position }) : UNKNOWN_POSITION,
      jobProgressPercent: progress,
      requestedLaserPowerPercent: power,
      engravingSpeedMmPerMinute: engravingSpeed,
      travelSpeedMmPerMinute: travelSpeed,
      laserEnabled: telemetry ? laserEnabled : null,
      faults: Object.freeze([...faults.values()]), faultHistory,
      interlockClosed: telemetry ? !conditionPresent("interlock-open") : null,
      emergencyStopActive: telemetry ? conditionPresent("emergency-stop") : null,
      limitSwitches: Object.freeze(limitSwitches),
      workspaceBoundaries: Object.freeze(workspaceBoundaries),
      operationPermitted: safetyClear() && homed,
      faultTesting: faultTestingStatus(),
      playbackMultiplier,
      jobTiming, trailJob, engravedSegments,
      availableOperations: Object.freeze(availableOperations())
    });
  }

  function timing({ durationMs, playbackMultiplier }, elapsedMs) {
    const remainingMs = Math.max(0, durationMs - elapsedMs);
    return Object.freeze({
      durationMs,
      elapsedSimulationMs: Math.min(durationMs, elapsedMs) / playbackMultiplier,
      remainingMs,
      remainingSimulationMs: remainingMs / playbackMultiplier
    });
  }

  // Engraved segments are deltas for this status event. The job identity is stable.
  function publish(engravedSegments) {
    events.dispatchEvent(new CustomEvent("status", { detail: status(engravedSegments) }));
  }

  function cancelTimer() {
    generation += 1;
    clock.cancel(timer);
    timer = undefined;
    laserEnabled = false;
  }

  function schedule(callback, delay) {
    const token = generation;
    timer = clock.schedule(() => {
      if (token !== generation) return;
      timer = undefined;
      callback();
    }, delay);
  }

  function abandonWork() {
    cancelTimer();
    homingAxis = null;
    homingLimitAxis = null;
    prepared = undefined;
    run = undefined;
    completedTiming = null;
  }

  function recordSafetyEvent(type, message, fault = null) {
    const entry = Object.freeze({ id: ++historyId, type, message, fault, timestamp: new Date().toISOString() });
    faultHistory = Object.freeze([entry, ...faultHistory].slice(0, HISTORY_LIMIT));
  }

  function enterFault(code, detail, engravedSegments) {
    if (conditionPresent(code)) return;
    const [category, description, recovery] = FAULT_DETAILS[code];
    const message = detail ? `${description} ${detail}` : description;
    const fault = Object.freeze({
      code, category, message, severity: "fault", timestamp: new Date().toISOString(),
      status: "active", conditionPresent: code !== "simulation-error", recovery
    });
    const interrupted = run ? timing(run, run.elapsedMs) : null;
    if (run || faults.size === 0) {
      abandonWork();
      if (interrupted) {
        completedTiming = Object.freeze({ ...interrupted, remainingMs: null, remainingSimulationMs: null });
      }
    }
    homed = false;
    faults.set(code, fault);
    machineState = conditionPresent("emergency-stop") ? "emergency-stopped" : "faulted";
    recordSafetyEvent("detected", message, fault);
    if (interrupted) recordSafetyEvent("interrupted", "Simulated job interrupted. Start a fresh job after recovery.", fault);
    publish(engravedSegments);
  }

  function clearCondition(code) {
    if (!conditionPresent(code)) return;
    const fault = Object.freeze({ ...faults.get(code), conditionPresent: false });
    faults.set(code, fault);
    recordSafetyEvent("cleared", `Condition cleared. ${fault.message}`, fault);
  }

  function setFaultCondition(code, active) {
    if (active === conditionPresent(code)) return;
    if (code === "communication-loss") {
      connection = active ? "lost" : "connected";
      if (active) position = { ...UNKNOWN_POSITION };
    }
    if (active) enterFault(code);
    else {
      clearCondition(code);
      publish();
    }
  }

  function homeAxis(index) {
    const order = machine.homing.order;
    homingAxis = order[index];
    schedule(() => {
      homingLimitAxis = order[index].toLowerCase();
      position[homingLimitAxis] = machine.homing.referenceMm[homingLimitAxis];
      if (index + 1 < order.length) {
        homeAxis(index + 1);
      } else {
        // Expose the last expected switch activation before releasing it.
        schedule(() => {
          homingAxis = homingLimitAxis = null;
          homed = true;
          machineState = "ready";
          if (awaitingRecoveryHome) {
            awaitingRecoveryHome = false;
            recordSafetyEvent("homed", "Simulator homed after recovery.");
          }
          publish();
        }, HOME_STEP_MS);
        publish();
      }
    }, HOME_STEP_MS);
    publish();
  }

  function complete(engravedSegments = emptyBatch) {
    const finalTiming = run ? timing(run, run.durationMs) : timing({ durationMs: 0, playbackMultiplier }, 0);
    abandonWork();
    completedTiming = finalTiming;
    progress = 100;
    machineState = "completed";
    publish(engravedSegments);
  }

  function nextSegment() {
    const { value, done } = run.segments.next();
    if (done) return null;
    const from = { x: position.x, y: position.y };
    const { x, y, engraving } = value;
    const speed = engraving ? run.engravingSpeed : run.travelSpeed;
    const duration = milliseconds(segmentLength(run.raster, from, value), speed);
    if (!Number.isFinite(duration)) throw new Error("Virtual segment duration exceeds the simulation range.");
    return { from, x, y, engraving, duration, elapsed: 0 };
  }

  function tick() {
    const engravedSegments = [];
    try {
      const now = clock.now();
      run.budget += Math.max(0, now - run.lastTick) * run.playbackMultiplier;
      run.lastTick = now;
      for (let count = 0; count < MAX_SEGMENTS_PER_TICK; count += 1) {
        const segment = run.segment ??= nextSegment();
        if (!segment) {
          complete(Object.freeze(engravedSegments));
          return;
        }
        laserEnabled = segment.engraving;
        const remaining = segment.duration - segment.elapsed;
        const elapsed = Math.min(run.budget, remaining);
        run.budget = Math.max(0, run.budget - elapsed);
        run.elapsedMs += elapsed;
        if (elapsed < remaining) {
          segment.elapsed += elapsed;
          const fraction = segment.elapsed / segment.duration;
          position.x = segment.from.x + (segment.x - segment.from.x) * fraction;
          position.y = segment.from.y + (segment.y - segment.from.y) * fraction;
          break;
        }
        position.x = segment.x;
        position.y = segment.y;
        laserEnabled = false;
        if (segment.engraving) {
          engravedSegments.push(Object.freeze({
            fromX: segment.from.x, fromY: segment.from.y, x: segment.x, y: segment.y
          }));
          run.completed += 1;
          progress = run.completed / run.raster.engravingCount * 100;
          if (run.completed === run.raster.engravingCount) {
            complete(Object.freeze(engravedSegments));
            return;
          }
        }
        run.segment = null;
      }
      schedule(tick, TICK_MS);
      publish(Object.freeze(engravedSegments));
    } catch (error) {
      enterFault("simulation-error", error.message, Object.freeze(engravedSegments));
    }
  }

  function resume() {
    machineState = "running";
    laserEnabled = run.segment?.engraving ?? false;
    run.lastTick = clock.now();
    schedule(tick, TICK_MS);
  }

  return {
    subscribeStatus(listener) {
      const handle = (event) => listener(event.detail);
      events.addEventListener("status", handle);
      return () => events.removeEventListener("status", handle);
    },

    /** Test input for the virtual interlock. Closing it never resumes a job. */
    setInterlockClosed(closed) {
      if (typeof closed !== "boolean") throw new TypeError("Virtual interlock state must be boolean.");
      return this.execute({ operation: "setSimulationFault", payload: { code: "interlock-open", active: !closed } });
    },

    async execute(command) {
      const validated = validateCommand(command);
      if (!validated.ok) return validated;
      const { operation, data } = validated;
      const success = (data = status()) => ({ operation, ok: true, data });
      const failure = (code, message) => ({ operation, ok: false, code, message });
      const invalidState = () => failure("invalid-state", `${operation} is unavailable while the simulator is ${machineState}.`);
      const stationary = safetyClear() && STATIONARY.has(machineState);
      const available = availableOperations();
      if (operation === "recoverFaults" || operation === "recoverEmergencyStop") {
        recordSafetyEvent("recovery-attempt", "Simulator recovery requested.");
        if (!available[operation]) {
          const blockers = recoveryBlockers();
          const reason = connection !== "connected" ? "Connect or restore simulator communication first."
            : blockers.length ? blockers.map(({ recovery }) => recovery).join(" ")
              : "There is no applicable fault latch to recover.";
          recordSafetyEvent("recovery-denied", reason);
          publish();
          return failure(conditionPresent("interlock-open") ? "interlock-open" : "invalid-state", reason);
        }
      }
      if (Object.hasOwn(available, operation) && !available[operation]) {
        if (operation === "startJob" && stationary && !prepared) {
          return failure("invalid-job", "Prepare a valid simulation job before starting.");
        }
        return invalidState();
      }

      switch (operation) {
        case "getStatus":
          return success();
        case "getConfiguration":
          try {
            const requested = requestedSettings ?? validateMachineSettings(getMachineSettings());
            const settings = machine ?? requested;
            return success(Object.freeze({
              ...settings, simulated: true, homingOrder: settings.homing.order,
              virtualZ: Object.freeze({ minMm: 0, maxMm: settings.travelZmm, homeMm: settings.homing.referenceMm.z }),
              requested, activeSimulation: machine ?? null
            }));
          } catch (error) {
            return failure("invalid-configuration", error.message);
          }
        case "setConfiguration": {
          const settings = data.settings;
          requestedSettings = settings;
          if (!machine) return success(settings);
          const requiresHome = AXES.some((axis) => machine[AXIS_TRAVEL_SETTINGS[axis]] !== settings[AXIS_TRAVEL_SETTINGS[axis]]) ||
            machine.microstepping.xy !== settings.microstepping.xy ||
            machine.homing.order.join() !== settings.homing.order.join() ||
            AXES.some((axis) => machine.homing.referenceMm[axis] !== settings.homing.referenceMm[axis]);
          machine = settings;
          if (requiresHome) {
            abandonWork();
            homed = false;
            position = { ...UNKNOWN_POSITION };
            trailJob = null;
            progress = 0;
            if (safetyClear()) machineState = "idle";
          }
          publish();
          return success(settings);
        }
        case "connect":
          try {
            machine = validateMachineSettings({ ...(requestedSettings ?? getMachineSettings()), baudRate: data.baudRate });
          } catch (error) {
            return failure("invalid-configuration", error.message);
          }
          connection = "connected";
          clearCondition("communication-loss");
          machineState = conditionPresent("emergency-stop") ? "emergency-stopped" : faults.size ? "faulted" : "idle";
          break;
        case "disconnect":
          abandonWork();
          trailJob = null;
          machine = undefined;
          homed = false;
          position = { ...UNKNOWN_POSITION };
          progress = 0;
          connection = "disconnected";
          machineState = "disconnected";
          break;
        case "home":
          abandonWork();
          homed = false;
          progress = 0;
          machineState = "homing";
          homeAxis(0);
          return success();
        case "jog": {
          const { axis, direction, distanceMm } = data;
          const min = 0;
          const max = machine[AXIS_TRAVEL_SETTINGS[axis]];
          const delta = direction * distanceMm;
          const target = position[axis] + delta;
          // Snap only arithmetic roundoff at a boundary, for example 0.2 + 0.1.
          const tolerance = Math.min(distanceMm * 1e-9,
            Math.max(Math.abs(position[axis]), distanceMm) * Number.EPSILON);
          if (target < min - tolerance || target > max + tolerance || target === position[axis]) {
            return failure("out-of-bounds", `Virtual ${axis.toUpperCase()} jog exceeds the ${min}–${max} mm range or position precision.`);
          }
          position[axis] = Math.min(max, Math.max(min, target));
          laserEnabled = false;
          break;
        }
        case "setPlaybackSpeed":
          playbackMultiplier = data.multiplier;
          break;
        case "requestZPosition":
          if (!stationary || !homed) return invalidState();
          if (data.zMm < 0 || data.zMm > machine.travelZmm) {
            return failure("out-of-bounds", "Requested Z is outside the simulation-only range.");
          }
          position.z = data.zMm;
          break;
        case "setLaserPower":
        case "setEngravingSpeed":
        case "setTravelSpeed":
          if (!safetyClear() || (machineState !== "idle" && !stationary)) return invalidState();
          if (operation === "setLaserPower") power = data.percent;
          if (operation === "setEngravingSpeed") engravingSpeed = data.mmPerMinute;
          if (operation === "setTravelSpeed") travelSpeed = data.mmPerMinute;
          break;
        case "prepareJob":
          try {
            prepared = snapshotJob(getJob(data.jobId), machine);
          } catch (error) {
            prepared = undefined;
            return failure("invalid-job", error.message);
          }
          completedTiming = null;
          const { xMm, yMm, rightMm, bottomMm, columns, rows } = prepared;
          trailJob = Object.freeze({ xMm, yMm, rightMm, bottomMm, columns, rows });
          progress = 0;
          machineState = "ready";
          break;
        case "startJob": {
          if (power === 0 || prepared.engravingCount === 0) {
            complete();
            return success();
          }
          const { durationMs } = estimateSimulationDuration(measureSimulationPath(prepared),
            { percent: power, feed: engravingSpeed, travel: travelSpeed }, position);
          if (!Number.isFinite(durationMs)) {
            return failure("invalid-job", "The job duration exceeds the simulation range.");
          }
          run = { raster: prepared, segments: jobSegments(prepared), engravingSpeed, travelSpeed, playbackMultiplier,
            durationMs, elapsedMs: 0,
            segment: null, completed: 0, lastTick: 0, budget: 0 };
          prepared = undefined;
          resume();
          break;
        }
        case "pauseJob":
          cancelTimer();
          machineState = "paused";
          break;
        case "resumeJob":
          resume();
          break;
        case "stopJob":
          abandonWork();
          machineState = "stopped";
          break;
        case "emergencyStop":
          enterFault("emergency-stop");
          return success();
        case "setSimulationFault": {
          if (!canChangeFault(data.code)) return invalidState();
          setFaultCondition(data.code, data.active);
          return success();
        }
        case "recoverEmergencyStop":
        case "recoverFaults":
          clearCondition("emergency-stop");
          for (const fault of faults.values()) {
            const resolved = Object.freeze({ ...fault, status: "resolved", resolvedAt: new Date().toISOString() });
            recordSafetyEvent("resolved", `Fault latch resolved. ${fault.message}`, resolved);
          }
          faults.clear();
          abandonWork();
          position = { ...UNKNOWN_POSITION };
          progress = 0;
          machineState = "idle";
          awaitingRecoveryHome = true;
          recordSafetyEvent("recovered", "Simulator recovered. Home before starting or jogging.");
          break;
        default:
          return failure("unsupported", "The simulator does not implement this operation.");
      }
      publish();
      return success();
    }
  };
}
