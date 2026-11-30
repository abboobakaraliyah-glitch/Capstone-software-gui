import { DEFAULT_MACHINE_SETTINGS, MACHINE_SPECIFICATIONS, validateMachineSettings } from "./config.js";
import { validateCommand } from "./protocol.js";
import { getJobGeometry } from "./workspace.js";
import { rasterPassSamples, samplePositionMm } from "./raster.js";

// Arbitrary virtual coordinates and timings. These do not describe the engraver.
const VIRTUAL_Z = Object.freeze({ minMm: 0, maxMm: 20, homeMm: 0 });
const HOME_STEP_MS = 200;
const TICK_MS = 40;
const MAX_SEGMENTS_PER_TICK = 4096;
const STATIONARY = new Set(["ready", "stopped", "completed"]);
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
  let machineState = "disconnected";
  let homed = false;
  let homingAxis = null;
  let position = { x: null, y: null, z: null };
  let power = 50;
  let engravingSpeed = 800;
  let travelSpeed = 2000;
  let playbackMultiplier = 1;
  let progress = 0;
  let laserEnabled = false;
  let interlockClosed = true;
  let fault = null;
  let emergencyStopActive = false;
  let prepared;
  let run;
  let completedTiming = null;
  let trailJob = null;
  const emptyBatch = Object.freeze([]);
  let timer;
  let generation = 0;

  function availableOperations() {
    const connected = machineState !== "disconnected";
    const stationary = STATIONARY.has(machineState) && homed;
    const running = machineState === "running";
    const paused = machineState === "paused";
    return {
      connect: !connected,
      disconnect: connected,
      home: machineState === "idle" || stationary,
      jog: stationary,
      prepareJob: stationary,
      startJob: machineState === "ready" && stationary && Boolean(prepared),
      pauseJob: running,
      resumeJob: paused && Boolean(run),
      stopJob: running || paused,
      emergencyStop: connected && !emergencyStopActive,
      recoverEmergencyStop: connected && emergencyStopActive && interlockClosed,
      setPlaybackSpeed: !running && !paused
    };
  }

  function status(engravedSegments = emptyBatch) {
    const jobTiming = run ? timing(run, run.elapsedMs) : completedTiming;
    return Object.freeze({
      simulated: true,
      connection: machineState === "disconnected" ? "disconnected" : "connected",
      machineState, homed, homingAxis,
      positionMm: Object.freeze({ ...position }),
      jobProgressPercent: progress,
      requestedLaserPowerPercent: power,
      engravingSpeedMmPerMinute: engravingSpeed,
      travelSpeedMmPerMinute: travelSpeed,
      laserEnabled,
      faults: Object.freeze(fault ? [fault] : []),
      interlockClosed, emergencyStopActive, playbackMultiplier,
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
    prepared = undefined;
    run = undefined;
    completedTiming = null;
  }

  function enterFault(code, message) {
    abandonWork();
    homed = false;
    fault = Object.freeze({ code, message });
    machineState = "faulted";
    publish();
  }

  function homeAxis(index) {
    const order = MACHINE_SPECIFICATIONS.homingOrder;
    homingAxis = order[index];
    schedule(() => {
      position[order[index].toLowerCase()] = order[index] === "Z" ? VIRTUAL_Z.homeMm : 0;
      if (index + 1 < order.length) {
        homeAxis(index + 1);
      } else {
        homingAxis = null;
        homed = true;
        machineState = "ready";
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
      enterFault("simulation-error", error.message);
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
      if (interlockClosed === closed) return;
      interlockClosed = closed;
      if (!closed && machineState !== "disconnected" && !emergencyStopActive) {
        enterFault("interlock-open", "The simulated interlock opened.");
      } else {
        publish();
      }
    },

    async execute(command) {
      const validated = validateCommand(command);
      if (!validated.ok) return validated;
      const { operation, data } = validated;
      const success = (data = status()) => ({ operation, ok: true, data });
      const failure = (code, message) => ({ operation, ok: false, code, message });
      const invalidState = () => failure("invalid-state", `${operation} is unavailable while the simulator is ${machineState}.`);
      const stationary = STATIONARY.has(machineState);
      const available = availableOperations();
      if (Object.hasOwn(available, operation) && !available[operation]) {
        if (operation === "recoverEmergencyStop" && emergencyStopActive && !interlockClosed) {
          return failure("interlock-open", "Close the virtual interlock before recovering.");
        }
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
            const settings = machine ?? validateMachineSettings(getMachineSettings());
            return success(Object.freeze({ ...settings, simulated: true, virtualZ: VIRTUAL_Z, homingOrder: MACHINE_SPECIFICATIONS.homingOrder }));
          } catch (error) {
            return failure("invalid-configuration", error.message);
          }
        case "connect":
          try {
            machine = validateMachineSettings({ ...getMachineSettings(), baudRate: data.baudRate });
          } catch (error) {
            return failure("invalid-configuration", error.message);
          }
          fault = null;
          if (emergencyStopActive) {
            machineState = "emergency-stopped";
            break;
          }
          machineState = "idle";
          if (!interlockClosed) {
            enterFault("interlock-open", "Close the simulated interlock before reconnecting.");
            return failure("interlock-open", fault.message);
          }
          break;
        case "disconnect":
          abandonWork();
          trailJob = null;
          machine = undefined;
          homed = false;
          position = { x: null, y: null, z: null };
          progress = 0;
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
          const min = axis === "z" ? VIRTUAL_Z.minMm : 0;
          const max = axis === "z" ? VIRTUAL_Z.maxMm : machine[axis === "x" ? "workspaceXmm" : "workspaceYmm"];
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
          if (data.zMm < VIRTUAL_Z.minMm || data.zMm > VIRTUAL_Z.maxMm) {
            return failure("out-of-bounds", "Requested Z is outside the simulation-only range.");
          }
          position.z = data.zMm;
          break;
        case "setLaserPower":
        case "setEngravingSpeed":
        case "setTravelSpeed":
          if (machineState !== "idle" && !stationary) return invalidState();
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
          abandonWork();
          homed = false;
          emergencyStopActive = true;
          machineState = "emergency-stopped";
          break;
        case "recoverEmergencyStop":
          emergencyStopActive = false;
          fault = null;
          position = { x: null, y: null, z: null };
          progress = 0;
          machineState = "idle";
          break;
        default:
          return failure("unsupported", "The simulator does not implement this operation.");
      }
      publish();
      return success();
    }
  };
}
