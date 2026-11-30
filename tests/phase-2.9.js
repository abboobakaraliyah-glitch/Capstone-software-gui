import { createSimulator } from "../simulator.js";
import { createUsbController } from "../controller.js";
import { selectSerialPort } from "../serial.js";
import { JOG_DISTANCES_MM, PLAYBACK_MULTIPLIERS } from "../protocol.js";
import { calculateTargetZ, generatePrototypeGcode, processImage } from "../gcode.js";
import { getJobGeometry } from "../workspace.js";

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
    }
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
  simulator.setInterlockClosed(false);
  await fail("recoverEmergencyStop", {}, "interlock-open");
  simulator.setInterlockClosed(true);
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
  let lastDuration = Infinity;
  for (const multiplier of PLAYBACK_MULTIPLIERS) {
    const { clock, ok, fail, status, home, start } = fixture();
    equal((await status()).playbackMultiplier, 1, "Default playback speed");
    await fail("setPlaybackSpeed", { multiplier: 2 }, "invalid-payload");
    await ok("setPlaybackSpeed", { multiplier });
    await ok("connect", { baudRate });
    await home();
    await start();
    const startedAt = clock.now();
    let current = await status();
    while (current.machineState === "running" && clock.now() - startedAt < 10000) {
      clock.step();
      const next = await status();
      assert(next.jobProgressPercent >= current.jobProgressPercent, "Progress is monotonic");
      current = next;
    }
    assert(current.machineState === "completed", "Playback completes");
    const duration = clock.now() - startedAt;
    assert(duration < lastDuration, "Increased playback speed completes sooner");
    lastDuration = duration;
    const final = [current.positionMm, current.jobProgressPercent, current.laserEnabled,
      current.engravingSpeedMmPerMinute, current.travelSpeedMmPerMinute, current.requestedLaserPowerPercent];
    reference ??= final;
    equal(final, reference, "Identical final results and requested settings");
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
    ["setPlaybackSpeed", { multiplier: 100 }], ["emergencyStop", {}], ["recoverEmergencyStop", {}]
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
    for (const [name, id] of Object.entries(controls)) {
      assert(field(id).disabled === !enabled.includes(name), name + " availability in " + label());
    }
    for (const button of frame.contentDocument.querySelectorAll("[data-jog-axis]")) {
      assert(button.disabled === !enabled.includes("distance"), "Jog availability in " + label());
    }
  };
  const click = (name) => field(controls[name]).click();
  const select = (name, value) => {
    const input = field(controls[name]);
    input.value = value;
    input.dispatchEvent(new Event("change"));
  };
  await waitFor(() => field("activityLog")?.textContent.includes("Application initialized"), "Application loaded");
  check("connect", "playback");
  click("connect");
  check("disconnect", "home", "emergency", "playback");
  click("home");
  check("disconnect", "emergency", "playback");
  await waitFor(() => mode("ready"), "Homing completed");
  check("disconnect", "home", "emergency", "playback", "distance");
  equal([...field(controls.distance).options].map((option) => Number(option.value)), JOG_DISTANCES_MM, "Jog options");
  equal([...field(controls.playback).options].map((option) => Number(option.value)), PLAYBACK_MULTIPLIERS, "Playback options");
  for (const axis of ["x", "y", "z"]) {
    for (const distance of JOG_DISTANCES_MM) {
      select("distance", distance);
      frame.contentDocument.querySelector(`[data-jog-axis="${axis}"][value="1"]`).click();
      assert(field("simulationPosition").textContent.includes(`${axis.toUpperCase()} ${distance.toFixed(2)}`), "Positive jog button");
      frame.contentDocument.querySelector(`[data-jog-axis="${axis}"][value="-1"]`).click();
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
  for (const speed of PLAYBACK_MULTIPLIERS) {
    select("playback", speed);
    equal(field(controls.playback).value, String(speed), "Playback selection");
    equal(field("gcodePreview").value, gcode, "Playback retains prototype preview");
  }
  click("start");
  click("start");
  await waitFor(() => mode("running") && !field(controls.pause).disabled, "Job running");
  check("disconnect", "pause", "stop", "emergency");
  click("pause");
  check("disconnect", "resume", "stop", "emergency");
  click("resume");
  check("disconnect", "pause", "stop", "emergency");
  click("stop");
  check("disconnect", "home", "start", "emergency", "playback", "distance");
  click("start");
  await waitFor(() => mode("running"), "Stopped job can restart");
  click("emergency");
  check("disconnect", "recover", "playback");
  click("disconnect");
  check("connect", "playback");
  click("connect");
  check("disconnect", "recover", "playback");
  click("recover");
  check("disconnect", "home", "emergency", "playback");
  assert(field("activityLog").textContent.includes("Simulator recovered"), "Recovery feedback");
  click("disconnect");
  check("connect", "playback");
  assert(field("connectionStatus").textContent.includes("controller disconnected"), "USB status unaffected");
}

try {
  for (const [name, test] of [
    ["Controller operations, bounds, recovery and stale timers", testOperations],
    ["Playback duration, path, G-code and high-speed cancellation", testPlayback],
    ["Image processing, workspace, focus and USB regression checks", testPreviousFeatures],
    ["Machine operation controls in the actual application", testButtons]
  ]) {
    await test();
    results.textContent += "\nPASS " + name;
  }
  results.dataset.outcome = "pass";
} catch (error) {
  results.textContent += "\nFAIL " + error.stack;
  results.dataset.outcome = "fail";
}
