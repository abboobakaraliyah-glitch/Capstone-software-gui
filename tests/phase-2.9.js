import { createSimulator, estimateSimulationDuration, measureSimulationPath } from "../simulator.js";
import { createUsbController } from "../controller.js";
import { selectSerialPort } from "../serial.js";
import { JOG_DISTANCES_MM, PLAYBACK_MULTIPLIERS } from "../protocol.js";
import { calculateTargetZ, generatePrototypeGcode, processImage } from "../gcode.js";
import { drawWorkspace, drawWorkspaceTelemetry, getJobGeometry } from "../workspace.js";
import { integrationTests } from "./phase-2.12.js";
import { DEFAULT_MACHINE_SETTINGS, validateMachineSettings, XY_MECHANICAL_SPECIFICATIONS } from "../config.js";
import { fullStepsPerRevolution, requiredStepFrequencyHz, theoreticalXYCalibration, travelMmPerRevolution } from "../mechanical.js";

const results = document.getElementById("results");
const assert = (condition, message) => {
  if (!condition) throw new Error(message);
};
const equal = (actual, expected, message) => {
  assert(JSON.stringify(actual) === JSON.stringify(expected), message);
};

function createClock() {
  let now = 0;
  let pending;
  return {
    now: () => now,
    schedule(callback, delay) {
      return pending = { callback, delay };
    },
    cancel(timer) {
      if (pending === timer) pending = undefined;
    },
    pending: () => pending,
    advance: (elapsed) => { now += elapsed; },
    step(factor = 1) {
      const { callback, delay } = pending;
      pending = undefined;
      now += delay * factor;
      callback();
    }
  };
}

const baudRate = 115200;
const machine = { workspaceXmm: 30, workspaceYmm: 40, baudRate };
const raster = {
  ...getJobGeometry({ xMm: 1, yMm: 2, widthMm: 8, heightMm: 4 }, machine),
  columns: 4, rows: 2, maxPasses: 3, levels: Uint8Array.of(1, 2, 0, 3, 2, 0, 1, 3)
};

function fixture(job = raster) {
  const clock = createClock();
  const simulator = createSimulator({ getMachineSettings: () => machine, getJob: () => job, clock });
  const send = (operation, payload = {}) => simulator.execute({ operation, payload });
  const ok = async (operation, payload) => {
    const result = await send(operation, payload);
    assert(result.ok, result.message);
    return result.data;
  };
  const fail = async (operation, payload, code = "invalid-state") => {
    assert((await send(operation, payload)).code === code, operation + " should reject with " + code);
  };
  const status = () => ok("getStatus");
  const home = async () => {
    await ok("home");
    for (const axis of ["Y", "X", "Z"]) {
      assert((await status()).homingAxis === axis, "Homing order");
      clock.step();
      const triggered = await status();
      assert(triggered.limitSwitches[axis.toLowerCase()] === "homing" && !triggered.faults.length,
        "Expected " + axis + " homing switch activation is separate from faults");
    }
    clock.step();
    equal((await status()).positionMm, { x: 0, y: 0, z: 0 }, "Home coordinates");
  };
  const start = async () => {
    await ok("prepareJob", { jobId: "raster" });
    await ok("startJob");
  };
  return { simulator, clock, ok, fail, status, home, start };
}

async function testOperations() {
  const { simulator, clock, ok, fail, status, home, start } = fixture();
  const jog = (axis, direction, distanceMm) => ({ axis, direction, distanceMm });
  await fail("disconnect");
  await fail("home");
  await fail("jog", jog("x", 1, 1));
  await ok("connect", { baudRate });
  await fail("connect", { baudRate });
  await fail("startJob");
  await fail("prepareJob", { jobId: "raster" });
  await home();
  await fail("startJob", {}, "invalid-job");
  await fail("jog", jog("a", 1, 1), "invalid-payload");
  await fail("jog", jog("x", 0, 1), "invalid-payload");
  await fail("jog", jog("x", 1, 2), "invalid-payload");
  for (const axis of ["x", "y", "z"]) {
    for (const distance of JOG_DISTANCES_MM) {
      const moved = await ok("jog", jog(axis, 1, distance));
      equal(moved.positionMm[axis], distance, axis + " positive direction");
      assert(!moved.laserEnabled, "Jog keeps virtual laser off");
      equal((await ok("jog", jog(axis, -1, distance))).positionMm[axis], 0, axis + " negative direction");
    }
    await fail("jog", jog(axis, -1, 0.1), "out-of-bounds");
  }
  for (const [axis, limit] of [["x", 30], ["y", 40], ["z", 20]]) {
    for (let distance = 0; distance < limit; distance += 10) await ok("jog", jog(axis, 1, 10));
    await fail("jog", jog(axis, 1, 0.1), "out-of-bounds");
    equal((await status()).positionMm[axis], limit, "Rejected jog preserves position");
  }
  await home();
  await start();
  await fail("startJob");
  await fail("home");
  await fail("jog", jog("z", 1, 1));
  await fail("setPlaybackSpeed", { multiplier: 100 });
  for (let step = 0; step < 6; step += 1) clock.step();
  const beforePause = await status();
  const staleTick = clock.pending();
  await ok("pauseJob");
  await fail("pauseJob");
  await fail("home");
  await fail("jog", jog("x", 1, 1));
  await fail("setPlaybackSpeed", { multiplier: 5 });
  staleTick.callback();
  equal((await status()).positionMm, beforePause.positionMm, "Paused position survives stale tick");
  assert(!(await status()).laserEnabled, "Pause turns virtual laser off");
  const resumed = await ok("resumeJob");
  equal(resumed.positionMm, beforePause.positionMm, "Resume preserves position");
  equal(resumed.jobProgressPercent, beforePause.jobProgressPercent, "Resume preserves progress");
  await fail("resumeJob");
  await ok("pauseJob");
  await ok("stopJob");
  await fail("resumeJob");
  await start();
  equal((await status()).jobProgressPercent, 0, "Restart creates a fresh run");
  const interrupted = clock.pending();
  await ok("emergencyStop");
  await fail("emergencyStop");
  await fail("home");
  await ok("disconnect");
  await fail("recoverEmergencyStop");
  await ok("connect", { baudRate });
  assert((await status()).emergencyStopActive, "Latch survives disconnect/reconnect");
  await simulator.setInterlockClosed(false);
  await fail("recoverEmergencyStop", {}, "interlock-open");
  await simulator.setInterlockClosed(true);
  await ok("recoverEmergencyStop");
  await fail("startJob");
  await fail("jog", jog("x", 1, 1));
  await home();
  await start();
  const running = await status();
  interrupted.callback();
  equal(await status(), running, "Old callback cannot affect new run");
  await ok("stopJob");
  await ok("home");
  const interruptedHome = clock.pending();
  await ok("emergencyStop");
  interruptedHome.callback();
  assert(!(await status()).homed, "Interrupted home cannot complete");
  await ok("recoverEmergencyStop");
  await home();
  await start();
  const disconnectedTick = clock.pending();
  await ok("disconnect");
  disconnectedTick.callback();
  assert((await status()).machineState === "disconnected", "Disconnected run cannot resume");
}

async function testPlayback() {
  const exportSettings = { powerPercent: 50, feed: 800, travel: 2000, targetZ: 33 };
  const expectedGcode = generatePrototypeGcode(raster, exportSettings).text;
  let reference;
  let referenceTrail;
  let lastDuration = Infinity;
  for (const multiplier of PLAYBACK_MULTIPLIERS) {
    const { simulator, clock, ok, fail, status, home, start } = fixture();
    const trail = [];
    simulator.subscribeStatus(({ engravedSegments }) => trail.push(...engravedSegments));
    equal((await status()).playbackMultiplier, 1, "Default playback speed");
    await fail("setPlaybackSpeed", { multiplier: 2 }, "invalid-payload");
    await ok("setPlaybackSpeed", { multiplier });
    await ok("connect", { baudRate });
    await home();
    await start();
    const timing = (await status()).jobTiming;
    const expected = estimateSimulationDuration(measureSimulationPath(raster), exportSettings, { x: 0, y: 0 });
    equal(timing.durationMs, expected.durationMs, "The 1× model ignores playback speed");
    equal(timing.remainingSimulationMs, timing.durationMs / multiplier, "Playback multiplier scales ETA");
    const startedAt = clock.now();
    let current = await status();
    while (current.machineState === "running" && clock.now() - startedAt < 10000) {
      clock.step();
      const next = await status();
      assert(next.jobProgressPercent >= current.jobProgressPercent, "Progress is monotonic");
      current = next;
    }
    assert(current.machineState === "completed", "Playback completes");
    equal([current.jobTiming.remainingMs, current.jobTiming.remainingSimulationMs], [0, 0], "Completed ETA");
    const duration = clock.now() - startedAt;
    assert(duration < lastDuration, "Increased playback speed completes sooner");
    lastDuration = duration;
    const final = [current.positionMm, current.jobProgressPercent, current.laserEnabled,
      current.engravingSpeedMmPerMinute, current.travelSpeedMmPerMinute, current.requestedLaserPowerPercent];
    reference ??= final;
    equal(final, reference, "Identical final results and requested settings");
    referenceTrail ??= trail;
    assert(trail.length === raster.levels.reduce((sum, count) => sum + count, 0), "Trail includes one entry per completed engraving operation");
    equal(trail, referenceTrail, "Playback batches preserve complete trail order");
    equal(generatePrototypeGcode(raster, exportSettings).text, expectedGcode, "Prototype G-code remains identical");
  }

  // Observe equal virtual timestamps to compare the ordered path and progress at every multiplier.
  const samples = [];
  for (const multiplier of PLAYBACK_MULTIPLIERS) {
    const { clock, ok, status, home, start } = fixture();
    await ok("setPlaybackSpeed", { multiplier });
    await ok("connect", { baudRate });
    await home();
    await start();
    const trace = [];
    for (let tick = 0; tick < 100; tick += 1) {
      if (!clock.pending()) break;
      clock.step(1 / multiplier);
      const { positionMm, jobProgressPercent, laserEnabled, machineState } = await status();
      trace.push([positionMm.x.toFixed(7), positionMm.y.toFixed(7), jobProgressPercent, laserEnabled, machineState]);
    }
    samples.push(trace);
  }
  for (const trace of samples) equal(trace, samples[0], "Equal virtual time preserves operation order");

  const dense = { ...raster, columns: 400, rows: 400, levels: new Uint8Array(160000).fill(3) };
  const { clock, ok, status, home, start } = fixture(dense);
  await ok("setPlaybackSpeed", { multiplier: 100 });
  await ok("connect", { baudRate });
  await ok("setEngravingSpeed", { mmPerMinute: 10000 });
  await home();
  await start();
  clock.step(1000);
  assert((await status()).machineState === "running" && clock.pending(), "Dense 100× run yields between batches");
  await ok("pauseJob");
  await ok("resumeJob");
  await ok("stopJob");
  await start();
  await ok("emergencyStop");
  assert(!clock.pending(), "High-speed emergency stop cancels the scheduled tick");
}

async function testLiveTelemetry() {
  const job = {
    ...getJobGeometry({ xMm: 4, yMm: 3, widthMm: 4, heightMm: 2 }, machine),
    columns: 2, rows: 1, maxPasses: 1, levels: Uint8Array.of(1, 1)
  };
  const path = measureSimulationPath(job);
  const settings = { percent: 50, feed: 60, travel: 120 };
  equal(estimateSimulationDuration(path, settings), { durationMs: 4000, excludesInitialTravel: true }, "Provisional estimate");
  equal(estimateSimulationDuration(path, settings, { x: 5, y: 0 }),
    { durationMs: 6000, excludesInitialTravel: false }, "ETA includes initial travel");
  const { simulator, clock, ok, status, home } = fixture(job);
  const completed = [];
  simulator.subscribeStatus((snapshot) => completed.push(...snapshot.engravedSegments));
  await ok("connect", { baudRate });
  await home();
  await ok("jog", { axis: "x", direction: 1, distanceMm: 5 });
  await ok("setEngravingSpeed", { mmPerMinute: settings.feed });
  await ok("setTravelSpeed", { mmPerMinute: settings.travel });
  await ok("prepareJob", { jobId: "raster" });
  job.levels.fill(0);
  await ok("startJob");
  clock.step(25);
  const travelling = await status();
  equal(travelling.positionMm, { x: 5, y: 2, z: 0 }, "Initial travel interpolates from the jogged position");
  assert(!travelling.laserEnabled && completed.length === 0, "Travel leaves the laser and trail off");
  equal(travelling.jobTiming, { durationMs: 6000, elapsedSimulationMs: 1000, remainingMs: 5000, remainingSimulationMs: 5000 },
    "Running timing tracks consumed motion");
  clock.step(50);
  assert((await status()).laserEnabled && completed.length === 0, "Partial dwell lights the laser before appearing in the trail");
  const paused = await ok("pauseJob");
  equal(paused.jobTiming.remainingMs, 3000, "Pausing freezes remaining time");
  assert(!paused.laserEnabled && !clock.pending(), "Paused laser is off and the clock is suspended");
  clock.advance(10000);
  equal((await status()).jobTiming, paused.jobTiming, "Wall time while paused does not count");
  await ok("resumeJob");
  clock.step(50);
  const midStroke = await status();
  equal(midStroke.positionMm, { x: 6, y: 4, z: 0 }, "Resumed engraving interpolates on the original path");
  equal(completed, [{ fromX: 5, fromY: 4, x: 5, y: 4 }], "Completed dwell appears as a point");
  clock.step(25);
  const finished = await status();
  equal(finished.positionMm, { x: 7, y: 4, z: 0 }, "Completion retains the final position");
  equal(finished.jobTiming, { durationMs: 6000, elapsedSimulationMs: 6000, remainingMs: 0, remainingSimulationMs: 0 },
    "Completed timings");
  assert(!finished.laserEnabled && finished.jobProgressPercent === 100, "Completion laser and progress");
  equal(completed[1], { fromX: 5, fromY: 4, x: 7, y: 4 }, "Completed engraving stroke only");
  const blank = await ok("prepareJob", { jobId: "raster" });
  assert(finished.trailJob !== blank.trailJob && !blank.engravedSegments.length, "Preparing clears the previous trail identity");
  await ok("startJob");
  assert((await status()).jobTiming.durationMs === 0 && completed.length === 2, "Blank job has zero duration and no new trail");
  job.levels.fill(1);
  await ok("setLaserPower", { percent: 0 });
  await ok("prepareJob", { jobId: "raster" });
  await ok("startJob");
  assert(!(await status()).laserEnabled && (await status()).jobTiming.durationMs === 0 && completed.length === 2,
    "Zero-power job has zero duration and no new trail");
}

function testWorkspaceProjection() {
  const base = document.createElement("canvas");
  base.style.cssText = "position: absolute; width: 420px; height: 280px";
  document.body.append(base);
  try {
    const projection = drawWorkspace(base, { workspaceXmm: 160, workspaceYmm: 80 });
    const overlay = document.createElement("canvas");
    overlay.width = base.width;
    overlay.height = base.height;
    drawWorkspaceTelemetry(overlay, projection, {
      connection: "connected", positionMm: { x: 160, y: 80, z: 0 }, laserEnabled: true
    });
    const x = Math.round(projection.projectX(160) * overlay.width / projection.width);
    const y = Math.round(projection.projectY(80) * overlay.height / projection.height);
    const context = overlay.getContext("2d");
    const [r, g, b, a] = context.getImageData(x, y, 1, 1).data;
    assert(r > 150 && r > g * 2 && r > b * 2 && a > 0, "Active red marker stays centered on the far boundary");
    assert(context.getImageData(x + 4, y, 1, 1).data[3] > 0, "Crosshair extends past the boundary without moving inward");
  } finally {
    base.remove();
  }
}

async function testSafetyFaults() {
  const initial = fixture();
  const disconnected = await initial.status();
  equal(disconnected.limitSwitches, { x: null, y: null, z: null }, "Disconnected limit feedback unknown");
  equal([disconnected.interlockClosed, disconnected.emergencyStopActive, disconnected.homed, disconnected.laserEnabled],
    [null, null, null, null], "Initial feedback unknown");
  assert(!disconnected.operationPermitted && !disconnected.faultHistory.length, "Disconnected operation is inhibited");
  await initial.ok("connect", { baudRate });
  await initial.ok("setSimulationFault", { code: "interlock-open", active: true });
  assert((await initial.status()).machineState === "faulted", "Door opening during idle faults");
  await initial.fail("startJob");
  await initial.fail("home");
  await initial.ok("setSimulationFault", { code: "limit-x", active: true });
  await initial.ok("setSimulationFault", { code: "interlock-open", active: false });
  await initial.fail("recoverFaults");
  assert((await initial.status()).faults.length === 2, "Clearing one input keeps both fault latches");
  await initial.ok("setSimulationFault", { code: "limit-x", active: false });
  assert((await initial.status()).machineState === "faulted", "Removing all inputs still requires recovery");
  await initial.ok("recoverFaults");
  await initial.fail("startJob");
  await initial.fail("jog", { axis: "x", direction: 1, distanceMm: 1 });
  await initial.home();
  await initial.fail("jog", { axis: "x", direction: -1, distanceMm: 1 }, "out-of-bounds");
  const recovered = await initial.status();
  assert(recovered.workspaceBoundaries.x && recovered.limitSwitches.x === "clear" && !recovered.faults.length,
    "Normal boundaries and rejected jogs leave limits clear");
  assert(recovered.faultHistory.some((event) => event.type === "recovery-denied") &&
    recovered.faultHistory.some((event) => event.fault?.status === "resolved") &&
    recovered.faultHistory[0].type === "homed", "Recovery audit records denial, resolution and homing");
  for (let index = 0; index < 65; index += 1) {
    await initial.ok("setSimulationFault", { code: "controller-error", active: index % 2 === 0 });
  }
  equal((await initial.status()).faultHistory.length, 60, "Fault history is bounded");
  equal((await initial.status()).faults.length, 1, "History trimming preserves active latches");

  const reconnecting = fixture();
  await reconnecting.ok("connect", { baudRate });
  await reconnecting.home();
  await reconnecting.start();
  await reconnecting.ok("setSimulationFault", { code: "communication-loss", active: true });
  await reconnecting.ok("disconnect");
  await reconnecting.ok("connect", { baudRate });
  const reconnected = await reconnecting.status();
  assert(reconnected.connection === "connected" && !reconnected.faults[0].conditionPresent &&
    reconnected.availableOperations.recoverFaults && !reconnected.availableOperations.resumeJob,
    "A deliberate reconnect restores the link and retains the recovery latch");

  for (const multiplier of PLAYBACK_MULTIPLIERS) {
    for (const code of ["interlock-open", "limit-x", "limit-y", "limit-z", "controller-error", "emergency-stop", "communication-loss"]) {
      const { simulator, clock, ok, fail, status, home, start } = fixture();
      let segments = 0;
      simulator.subscribeStatus(({ engravedSegments }) => { segments += engravedSegments.length; });
      await ok("connect", { baudRate });
      await ok("setPlaybackSpeed", { multiplier });
      await home();
      await start();
      for (let step = 0; step < 80; step += 1) {
        if ((await status()).laserEnabled && segments) break;
        clock.step(1 / multiplier);
      }
      const before = await status();
      assert(before.laserEnabled && segments, "Fault is injected during actual laser-on engraving");
      const staleTick = clock.pending();
      const count = segments;
      const inject = (active) => ok("setSimulationFault", { code, active });
      if (code === "emergency-stop") await ok("emergencyStop");
      else await inject(true);
      const stopped = await status();
      assert(!clock.pending() && !stopped.operationPermitted, "Fault cancels execution and inhibits motion");
      equal(stopped.jobProgressPercent, before.jobProgressPercent, "Progress freezes");
      equal(stopped.jobTiming.elapsedSimulationMs, before.jobTiming.elapsedSimulationMs, "Elapsed simulation time freezes");
      equal([stopped.jobTiming.remainingMs, stopped.jobTiming.remainingSimulationMs], [null, null], "ETA is unavailable");
      const fault = stopped.faults.find((item) => item.code === code);
      assert(fault?.category && fault.message && fault.severity && fault.recovery &&
        Number.isFinite(Date.parse(fault.timestamp)) && fault.status === "active", "Structured active fault");
      if (code === "communication-loss") {
        equal(stopped.connection, "lost", "Communication loss is distinct from intentional disconnect");
        equal(stopped.positionMm, { x: null, y: null, z: null }, "Lost link hides XYZ");
        equal(stopped.laserEnabled, null, "Lost link marks reported laser state unknown");
      } else {
        equal(stopped.positionMm, before.positionMm, "Fault freezes known XYZ");
        equal(stopped.laserEnabled, false, "Fault disables the virtual laser");
      }
      if (code.startsWith("limit-")) equal(stopped.limitSwitches[code.at(-1)], "unexpected", "Affected switch is reported");
      staleTick.callback();
      equal(await status(), stopped, "Cancelled callback cannot update faulted status");
      equal(segments, count, "Trail cannot grow after the fault");
      await fail("resumeJob");
      await fail("home");
      await fail("startJob");
      await fail("jog", { axis: "x", direction: 1, distanceMm: 1 });
      if (code !== "emergency-stop") {
        await inject(true);
        equal((await status()).faultHistory, stopped.faultHistory, "Repeated fault input does not duplicate history");
        await fail("recoverFaults", {}, code === "interlock-open" ? "interlock-open" : "invalid-state");
        await inject(false);
      }
      const latched = await status();
      equal(latched.laserEnabled, false, "Laser is off with feedback available");
      assert(!latched.availableOperations.resumeJob, "Clearing or restoring a condition never resumes");
      await ok("recoverFaults");
      await fail("startJob");
      await home();
    }
  }
}

async function testPreviousFeatures() {
  const canvas = document.createElement("canvas");
  canvas.width = 5;
  canvas.height = 1;
  const context = canvas.getContext("2d");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, 1, 1);
  for (const [index, tone] of [[2, "#ddd"], [3, "#888"], [4, "#000"]]) {
    context.fillStyle = tone;
    context.fillRect(index, 0, 1, 1);
  }
  const image = processImage(canvas, { xMm: 2, yMm: 3, widthMm: 5, heightMm: 1,
    spacingMm: 1, maxPasses: 3, contrast: 100 }, machine);
  equal([...image.levels], [0, 0, 1, 2, 3], "White, transparency and grayscale levels");
  equal(calculateTargetZ(30, 3, -1), 32, "Existing focus calculation");
  let rejectedBounds = false;
  try {
    getJobGeometry({ xMm: 29, yMm: 0, widthMm: 2, heightMm: 1 }, machine);
  } catch {
    rejectedBounds = true;
  }
  assert(rejectedBounds, "Workspace bounds rejection");
  const { ok, fail, home, status } = fixture({ ...raster, xMm: 29 });
  await ok("connect", { baudRate });
  await home();
  await fail("prepareJob", { jobId: "outside" }, "invalid-job");
  const blank = fixture({ ...raster, levels: new Uint8Array(8) });
  await blank.ok("connect", { baudRate });
  await blank.home();
  await blank.start();
  assert((await blank.status()).machineState === "completed", "Blank raster remains a no-op");
  await ok("disconnect");
  const usb = createUsbController({ pickPort: async () => ({ open() { throw new Error("Port opened"); } }) });
  assert((await usb.inspectPort()).ok, "Inspect-only picker succeeds");
  for (const [operation, payload] of [
    ["connect", { baudRate }], ["jog", { axis: "x", direction: 1, distanceMm: 1 }],
    ["setPlaybackSpeed", { multiplier: 100 }], ["emergencyStop", {}], ["recoverEmergencyStop", {}],
    ["setSimulationFault", { code: "limit-x", active: true }], ["recoverFaults", {}]
  ]) assert((await usb.execute({ operation, payload })).code === "unsupported", "USB rejects " + operation);
  const usbStatus = (await usb.execute({ operation: "getStatus" })).data;
  assert(usbStatus.connection === "port-selected" && usbStatus.machineState === null &&
    (await status()).connection === "disconnected", "USB and simulation status stay independent");
  if (typeof navigator.serial?.requestPort !== "function") {
    await assertUnsupportedSerial();
  }
}

async function assertUnsupportedSerial() {
  try {
    await selectSerialPort();
  } catch (error) {
    assert(error.name === "NotSupportedError", "Unsupported browser returns an explicit error");
    return;
  }
  throw new Error("Unsupported browser should reject port selection");
}

async function waitFor(condition, message) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error(message);
}

async function testButtons() {
  const frame = document.querySelector("iframe");
  const field = (id) => frame.contentDocument.getElementById(id);
  const label = () => field("progressLabel").textContent;
  const mode = (value) => label().startsWith(value + " ");
  const controls = {
    connect: "simulationConnectButton", disconnect: "simulationDisconnectButton",
    home: "simulationHomeButton", start: "simulateButton", pause: "simulationPauseButton",
    resume: "simulationResumeButton", stop: "stopButton", emergency: "simulationEmergencyButton",
    recover: "simulationRecoveryButton", playback: "simulationPlaybackSpeed", distance: "simulationJogDistance"
  };
  const check = (...enabled) => {
    equal(field(controls.connect).textContent, "Connect simulator", "Connect label remains fixed");
    equal(field(controls.disconnect).textContent, "Disconnect simulator", "Disconnect label remains fixed");
    for (const [name, id] of Object.entries(controls)) {
      assert(field(id).disabled === !enabled.includes(name), name + " availability in " + label());
    }
    for (const button of frame.contentDocument.querySelectorAll("[data-jog-axis]")) {
      assert(button.disabled === !enabled.includes("distance"), "Jog availability in " + label());
    }
  };
  const click = (name) => field(controls[name]).click();
  const jogButton = (axis, direction) => frame.contentDocument.querySelector(`[data-jog-axis="${axis}"][value="${direction}"]`);
  const overlay = () => field("workspaceTelemetry");
  const colorBounds = (matches) => {
    const { width, height } = overlay();
    const pixels = overlay().getContext("2d").getImageData(0, 0, width, height).data;
    let left = width;
    let top = height;
    let right = -1;
    let bottom = -1;
    for (let offset = 0; offset < pixels.length; offset += 4) {
      if (!matches(pixels[offset], pixels[offset + 1], pixels[offset + 2], pixels[offset + 3])) continue;
      const index = offset / 4;
      const x = index % width;
      const y = Math.floor(index / width);
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
    return right < 0 ? null : { x: (left + right) / 2, y: (top + bottom) / 2 };
  };
  const marker = () => colorBounds((r, g, b, a) => r === 128 && g === 181 && b === 255 && a >= 200);
  const select = (name, value) => {
    const input = field(controls[name]);
    input.value = value;
    input.dispatchEvent(new Event("change"));
  };
  await waitFor(() => field("activityLog")?.textContent.includes("Application initialized"), "Application loaded");
  equal(field("safetyLaser").textContent, "Unknown", "Safety panel shows unknown laser feedback at launch");
  equal(field("safetyLimitX").textContent, "Unknown", "Safety panel shows unknown limit feedback at launch");
  assert(!marker(), "Disconnected marker is hidden");
  check("connect", "playback");
  click("connect");
  check("disconnect", "home", "emergency", "playback");
  assert(!marker(), "Unknown XY marker is hidden");
  click("home");
  check("disconnect", "emergency", "playback");
  await waitFor(() => mode("ready"), "Homing completed");
  check("disconnect", "home", "emergency", "playback", "distance");
  const origin = marker();
  assert(origin, "Homed marker is visible at the origin boundary");
  select("distance", 10);
  jogButton("x", 1).click();
  const right = marker();
  assert(right.x > origin.x && right.y === origin.y, "X+ moves the displayed marker right");
  jogButton("x", -1).click();
  equal(marker(), origin, "X− returns the displayed marker to the left");
  jogButton("y", 1).click();
  const down = marker();
  assert(down.y > origin.y && down.x === origin.x, "Y+ moves the displayed marker down");
  jogButton("y", -1).click();
  equal(marker(), origin, "Y− returns the displayed marker upward");
  jogButton("z", 1).click();
  equal(marker(), origin, "Z+ leaves the XY marker in place");
  assert(field("simulationPosition").textContent.includes("Z 10.00 mm"), "Z jog updates the numeric coordinate");
  jogButton("z", -1).click();
  jogButton("x", -1).click();
  equal(marker(), origin, "Rejected jog leaves the marker in place");
  equal(field("simulationLaser").textContent, "Virtual laser off", "Jogging keeps the virtual laser off");
  equal([...field(controls.distance).options].map((option) => Number(option.value)), JOG_DISTANCES_MM, "Jog options");
  equal([...field(controls.playback).options].map((option) => Number(option.value)), PLAYBACK_MULTIPLIERS, "Playback options");
  for (const axis of ["x", "y", "z"]) {
    for (const distance of JOG_DISTANCES_MM) {
      select("distance", distance);
      jogButton(axis, 1).click();
      assert(field("simulationPosition").textContent.includes(`${axis.toUpperCase()} ${distance.toFixed(2)}`), "Positive jog button");
      jogButton(axis, -1).click();
      assert(field("simulationPosition").textContent.includes(`${axis.toUpperCase()} 0.00`), "Negative jog button");
    }
  }
  frame.contentDocument.querySelector('[data-jog-axis="z"][value="-1"]').click();
  await waitFor(() => field("activityLog").textContent.includes("Virtual Z jog exceeds"), "Rejected jog feedback");

  const canvas = document.createElement("canvas");
  canvas.getContext("2d").fillRect(0, 0, canvas.width, canvas.height);
  const image = await new Promise((resolve) => canvas.toBlob(resolve));
  const fileInput = field("imageInput");
  const transfer = new DataTransfer();
  transfer.items.add(new File([image], "test-pattern.png", { type: "image/png" }));
  fileInput.files = transfer.files;
  fileInput.dispatchEvent(new Event("change"));
  await waitFor(() => !field(controls.start).disabled, "Valid image enables start");
  check("disconnect", "home", "start", "emergency", "playback", "distance");
  const feed = field("feedInput");
  feed.value = "";
  feed.dispatchEvent(new Event("input"));
  assert(field(controls.start).disabled, "Invalid speed disables start");
  feed.value = 800;
  feed.dispatchEvent(new Event("input"));
  field("generateButton").click();
  const gcode = field("gcodePreview").value;
  assert(gcode.length > 0, "Prototype preview generated");
  const duration = field("simulationDuration").textContent;
  jogButton("x", 1).click();
  equal(field("gcodePreview").value, gcode, "Jog retains prototype preview");
  for (const speed of PLAYBACK_MULTIPLIERS) {
    select("playback", speed);
    equal(field(controls.playback).value, String(speed), "Playback selection");
    equal(field("gcodePreview").value, gcode, "Playback retains prototype preview");
  }
  jogButton("x", -1).click();
  equal(field("simulationDuration").textContent, duration, "Playback and a round-trip jog preserve the original 1× estimate");
  click("start");
  click("start");
  await waitFor(() => mode("running") && !field(controls.pause).disabled, "Job running");
  check("disconnect", "pause", "stop", "emergency");
  const trailToggle = field("showEngravingTrail");
  const trail = () => colorBounds((r, g, b, a) => a > 0 && r > 200 && g > 110 && b < 110);
  trailToggle.click();
  await waitFor(trail, "Completed engraving operations appear in the live trail");
  click("pause");
  check("disconnect", "resume", "stop", "emergency");
  const pausedOverlay = overlay().toDataURL();
  const pausedTiming = field("simulationRemaining").textContent;
  await new Promise((resolve) => setTimeout(resolve, 100));
  equal(overlay().toDataURL(), pausedOverlay, "Paused overlay freezes");
  equal(field("simulationRemaining").textContent, pausedTiming, "Paused ETA freezes");
  trailToggle.click();
  assert(!trail(), "Trail toggle hides accumulated engraving");
  trailToggle.click();
  equal(overlay().toDataURL(), pausedOverlay, "Trail toggle restores accumulated engraving");
  click("resume");
  check("disconnect", "pause", "stop", "emergency");
  click("stop");
  check("disconnect", "home", "start", "emergency", "playback", "distance");
  assert(trail(), "Stopped trail remains available");
  equal(field("simulationRemaining").textContent, "—", "Stop removes the completion countdown");
  click("start");
  await waitFor(() => mode("running"), "Stopped job can restart");
  assert(!trail(), "Preparing the new run clears the old trail");
  click("emergency");
  check("disconnect", "recover", "playback");
  equal(field("simulationRemainingPlayback").textContent, "—", "Emergency stop removes the playback countdown");
  click("disconnect");
  check("connect", "playback");
  assert(!marker(), "Disconnect removes the workspace marker");
  click("connect");
  check("disconnect", "recover", "playback");
  click("recover");
  check("disconnect", "home", "emergency", "playback");
  assert(field("activityLog").textContent.includes("Simulator recovered"), "Recovery feedback");
  const faultControl = (code) => frame.contentDocument.querySelector(`[data-sim-fault="${code}"]`);
  const faultHistory = () => field("safetyHistory").childElementCount;
  field("safetyHeading").parentElement.querySelector("details").open = true;
  for (const code of ["limit-x", "limit-y", "limit-z", "controller-error", "interlock-open"]) faultControl(code).click();
  equal(field("safetyFaults").querySelectorAll(".safety-fault").length, 5, "GUI displays simultaneous faults");
  assert(field(controls.recover).disabled, "GUI inhibits recovery with active conditions");
  equal(field("safetyDoor").textContent, "Open · fault", "Door fault indicator");
  for (const code of ["limit-x", "limit-y", "limit-z", "controller-error", "interlock-open"]) faultControl(code).click();
  assert(!field(controls.recover).disabled && field(controls.start).disabled, "Cleared inputs enable recovery only");
  click("recover");
  click("home");
  await waitFor(() => mode("ready"), "Homing after recovery");
  click("start");
  await waitFor(() => mode("running") && trail(), "Fresh job generates a visible trail");
  const progress = field("progressBar").style.width;
  const elapsed = field("simulationElapsed").textContent;
  faultControl("communication-loss").click();
  assert(!marker(), "Communication loss hides the crosshair");
  equal(field("safetyConnection").textContent, "Communication lost", "Communication fault indicator");
  equal(field("safetyLaser").textContent, "Unknown", "Lost communication marks laser feedback unknown");
  equal(field("simulationRemaining").textContent, "—", "Communication loss removes ETA");
  const interruptedOverlay = overlay().toDataURL();
  const count = faultHistory();
  await new Promise((resolve) => setTimeout(resolve, 100));
  equal(overlay().toDataURL(), interruptedOverlay, "Fault freezes the completed trail");
  equal(field("progressBar").style.width, progress, "Fault freezes displayed progress");
  equal(field("simulationElapsed").textContent, elapsed, "Fault freezes displayed time");
  equal(faultHistory(), count, "Fault history does not duplicate during idle updates");
  faultControl("communication-loss").click();
  equal(field("safetyLaser").textContent, "Off", "Restored feedback confirms virtual laser off");
  assert(field(controls.resume).disabled && field(controls.start).disabled, "Restoring the link does not resume or start");
  click("recover");
  click("disconnect");
  check("connect", "playback");
  assert(field("connectionStatus").textContent.includes("controller disconnected"), "USB status unaffected");
}

function testMechanicalCalculations() {
  equal(Object.values(XY_MECHANICAL_SPECIFICATIONS), [2, 20, 1.8, 200, 40], "Fixed belt-drive specifications");
  assert(Object.isFrozen(XY_MECHANICAL_SPECIFICATIONS), "Specifications are immutable");
  assert(fullStepsPerRevolution() === 200 && travelMmPerRevolution() === 40, "Fixed values agree with their derivations");
  const factors = [1, 2, 4, 8, 16, 32, 64, 128, 256];
  const stepsPerMm = [5, 10, 20, 40, 80, 160, 320, 640, 1280];
  for (const [index, factor] of factors.entries()) {
    const steps = stepsPerMm[index];
    equal(theoreticalXYCalibration(factor), {
      stepsPerRevolution: steps * 40, stepsPerMm: steps, incrementMm: 1 / steps,
      incrementMicrometres: 1000 / steps
    }, factor + "× calibration");
    assert(Math.abs(requiredStepFrequencyHz(factor, 800) - steps * (800 / 60)) < 1e-8, "Engraving frequency");
    assert(Math.abs(requiredStepFrequencyHz(factor, 2000) - steps * (2000 / 60)) < 1e-8, "Travel frequency");
  }
  const legacy = validateMachineSettings({ ...machine, beltPitchMm: 9, pulleyToothCount: 99,
    fullStepsPerRevolution: 5, motorStepAngleDegrees: 9, travelMmPerRevolution: 999 });
  assert(legacy.workspaceXmm === 30 && legacy.travelZmm === 20 && legacy.microstepping.xy === 16 &&
    !("z" in legacy.microstepping) && !Object.keys(XY_MECHANICAL_SPECIFICATIONS).some((key) => key in legacy),
    "Legacy settings are retained without fixed overrides or Z calibration");
}

async function testMechanicalController() {
  const { clock, ok, fail, status, home, start } = fixture();
  const settings = { ...DEFAULT_MACHINE_SETTINGS, ...machine };
  const configure = (overrides = {}) => ({ settings: { ...settings, ...overrides } });
  const invalid = [
    { travelZmm: Infinity }, { workspaceYmm: 0 }, { microstepping: { xy: 3 } },
    { homing: { ...settings.homing, order: ["X", "X", "Z"] } },
    { homing: { ...settings.homing, referenceMm: { x: 31, y: 0, z: 0 } } },
    { homing: { ...settings.homing, speedMmPerMinute: -1 } }
  ];
  for (const entry of invalid) await fail("setConfiguration", configure(entry), "invalid-configuration");
  await ok("connect", { baudRate });
  await home();
  await start();
  const duration = (await status()).jobTiming.durationMs;
  const finer = configure({ microstepping: { xy: 256 } });
  await fail("setConfiguration", finer);
  await ok("pauseJob");
  await fail("setConfiguration", finer);
  await ok("stopJob");
  await ok("setConfiguration", finer);
  assert(!(await status()).homed, "Microstepping change requires rehoming");
  await home();
  await start();
  assert((await status()).jobTiming.durationMs === duration, "Microstepping leaves job duration unchanged");
  await ok("stopJob");

  const limited = configure({ workspaceXmm: 8, workspaceYmm: 6, travelZmm: 3, homing: {
    ...settings.homing, order: ["Z", "X", "Y"], referenceMm: { x: 7, y: 6, z: 2 }
  } });
  await ok("setConfiguration", limited);
  assert(!(await status()).homed, "Travel and home changes invalidate homing");
  assert((await ok("getConfiguration")).activeSimulation.travelZmm === 3, "Active simulator has the new Z limit");
  await ok("home");
  await fail("setConfiguration", finer);
  for (const axis of ["Z", "X", "Y"]) {
    assert((await status()).homingAxis === axis, "Configured homing order");
    clock.step();
  }
  clock.step();
  equal((await status()).positionMm, { x: 7, y: 6, z: 2 }, "Configured home position");
  for (const axis of ["x", "z"]) await ok("jog", { axis, direction: 1, distanceMm: 1 });
  for (const axis of ["x", "y", "z"]) await fail("jog", { axis, direction: 1, distanceMm: 1 }, "out-of-bounds");
  equal((await status()).workspaceBoundaries, { x: true, y: true, z: true }, "All three upper boundaries reported");
  await fail("requestZPosition", { zMm: 4 }, "out-of-bounds");
  await fail("prepareJob", { jobId: "raster" }, "invalid-job");
  const usb = createUsbController({ pickPort: () => { throw new Error("Unexpected physical inspection"); } });
  assert((await usb.execute({ operation: "setConfiguration", payload: finer })).code === "unsupported",
    "Mechanical settings cannot be applied through USB");
}

const groups = [
    ["Controller operations, bounds, recovery and stale timers", testOperations],
    ["Playback duration, path, G-code and high-speed cancellation", testPlayback],
    ["Live interpolation, laser activity, engraving trail and ETA", testLiveTelemetry],
    ["Marker projection on a non-square workspace boundary", testWorkspaceProjection],
    ["Safety latches, telemetry, recovery and cancellation at all playback speeds", testSafetyFaults],
    ["Image processing, workspace, focus and USB regression checks", testPreviousFeatures],
    ["Machine operation controls in the actual application", testButtons],
    ...integrationTests,
    ["Phase 2.13 fixed specifications and all microstepping calculations", testMechanicalCalculations],
    ["Phase 2.13 controller settings, axis limits and motion restrictions", testMechanicalController]
];
let passed = 0;
let failed = 0;
results.textContent = navigator.userAgent;
for (const [name, test] of groups) {
  try {
    const measurement = await test();
    passed += 1;
    results.textContent += "\nPASS " + name + (measurement ? " · " + measurement : "");
  } catch (error) {
    failed += 1;
    results.textContent += "\nFAIL " + name + "\n" + error.stack;
  }
}
results.textContent += `\nSUMMARY ${groups.length} groups, ${passed} passed, ${failed} failed, 0 skipped`;
results.dataset.outcome = failed ? "fail" : "pass";
