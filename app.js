/**
 * JMO2 - 2.5D Laser Engraver — website application controller. by aliyah a
 *
 * This file owns the user interface, material profiles and simulation.
 * gcode.js owns image processing and prototype toolpath generation.
 * controller.js owns USB inspection and the controller operation boundary.
 */
import {
  AXES,
  DEFAULT_MACHINE_SETTINGS,
  MICROSTEPPING_FACTORS,
  MICROSTEPPING_PRESETS,
  loadMachineSettings,
  saveMachineSettings
} from "./config.js";
import {
  calculateTargetZ,
  drawPreview,
  generatePrototypeGcode,
  processImage
} from "./gcode.js";
import { createUsbController } from "./controller.js";
import { serialAvailability } from "./serial.js";
import { createSimulator, estimateSimulationDuration, measureSimulationPath } from "./simulator.js";
import { drawWorkspace, drawWorkspaceTelemetry, getJobGeometry, updateEngravingTrail } from "./workspace.js";

/** Convenience accessor for elements with unique IDs. */
const element = (id) => document.getElementById(id);
const numberValue = (id) => Number(element(id).value);
const rasterPreview = document.createElement("canvas");
const engravingTrail = document.createElement("canvas");
const controller = createUsbController();

const STORAGE_KEY = "lightlane_materials_v2";
const GCODE_PREVIEW_LINES = 1000;
const DEFAULT_MATERIALS = [
  { name: "Birch plywood · 3 mm", thickness: 3, offset: 0 },
  { name: "Acrylic · 5 mm", thickness: 5, offset: 0 }
];

// State is kept separate from DOM controls so event handlers stay simple.
const state = {
  image: null,
  imageRequest: 0,
  processed: null,
  simulationPath: null,
  workspaceProjection: null,
  gcode: null,
  focusEstimate: null,
  selectedView: "all",
  simulationStatus: null,
  startingSimulation: false,
  materials: loadMaterials(),
  machineSettings: loadMachineSettings()
};

const simulator = createSimulator({
  getMachineSettings: () => state.machineSettings,
  getJob: (id) => id === "current-raster" ? state.processed : undefined
});

function log(message) {
  const timestamp = new Date().toLocaleTimeString();
  const logArea = element("activityLog");
  logArea.textContent = `[${timestamp}] ${message}\n${logArea.textContent}`.slice(0, 2500);
}

/** Read saved material profiles, falling back to demonstration examples. */
function loadMaterials() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (Array.isArray(saved)) {
      return saved.filter((item) =>
        item && typeof item.name === "string" &&
        Number.isFinite(item.thickness) && Number.isFinite(item.offset)
      );
    }
  } catch {
    // Browsers may block localStorage in restricted/private contexts.
  }
  return DEFAULT_MATERIALS.map((material) => ({ ...material }));
}

function saveMaterialsToBrowser() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state.materials));
  } catch {
    log("Material profiles could not be saved in this browser.");
  }
}

/** Refresh dropdown options without injecting material names as HTML. */
function renderMaterials(selectedIndex = 0) {
  const dropdown = element("materialSelect");
  dropdown.replaceChildren();

  state.materials.forEach((material, index) => {
    const option = document.createElement("option");
    option.value = String(index);
    option.textContent = material.name;
    dropdown.append(option);
  });

  if (state.materials.length === 0) {
    const option = document.createElement("option");
    option.textContent = "Custom material";
    option.value = "";
    dropdown.append(option);
    updateFocus();
  } else {
    dropdown.value = String(selectedIndex);
    applySelectedMaterial();
  }
}

function applySelectedMaterial() {
  const material = state.materials[Number(element("materialSelect").value)];
  if (!material) return;

  element("thicknessInput").value = material.thickness;
  element("offsetInput").value = material.offset;
  updateFocus();
}

function addMaterial() {
  const name = element("materialName").value.trim();
  const thickness = element("thicknessInput").valueAsNumber;
  const offset = element("offsetInput").valueAsNumber;

  if (!name || name.length > 80) {
    alert("Enter a material name between 1 and 80 characters.");
    return;
  }
  if (!Number.isFinite(thickness) || thickness < 0 || !Number.isFinite(offset)) {
    alert("Enter a valid material thickness and focus offset.");
    return;
  }

  const existingIndex = state.materials.findIndex(
    (material) => material.name.toLowerCase() === name.toLowerCase()
  );
  const newMaterial = { name, thickness, offset };
  let selectedIndex = existingIndex;

  if (existingIndex >= 0) {
    state.materials[existingIndex] = newMaterial;
  } else {
    state.materials.push(newMaterial);
    selectedIndex = state.materials.length - 1;
  }

  saveMaterialsToBrowser();
  renderMaterials(selectedIndex);
  element("materialName").value = "";
  log(`Saved material: ${name}`);
}

function deleteMaterial() {
  const index = Number(element("materialSelect").value);
  const material = state.materials[index];
  if (!material || !confirm(`Delete ${material.name}?`)) return;

  state.materials.splice(index, 1);
  saveMaterialsToBrowser();
  renderMaterials();
  log(`Deleted material: ${material.name}`);
}

/** Compute a proposed Z coordinate; no actual machine movement occurs. */
function updateFocus() {
  const reference = element("referenceZInput").valueAsNumber;
  const thickness = element("thicknessInput").valueAsNumber;
  const offset = element("offsetInput").valueAsNumber;
  const output = element("targetZInput");
  const calculation = element("focusCalculation");
  try {
    state.focusEstimate = calculateTargetZ(reference, thickness, offset);
    output.value = Number(state.focusEstimate.toPrecision(12));
    calculation.textContent = `${reference} mm + ${thickness} mm + (${offset} mm) ≈ ${output.value} mm`;
  } catch (error) {
    state.focusEstimate = null;
    output.value = "";
    calculation.textContent = error.message;
  }
  updateGenerateAvailability();
  invalidateGcode();
}

function updateGenerateAvailability() {
  const speeds = readJobSpeeds();
  element("speedValidation").hidden = Boolean(speeds);
  element("generateButton").disabled = !state.processed || state.focusEstimate === null || !speeds;
}

function readJobSpeeds() {
  const engraving = element("feedInput");
  const travel = element("travelInput");
  const withinRange = (input) =>
    Number.isFinite(input.valueAsNumber) && !input.validity.rangeUnderflow && !input.validity.rangeOverflow;
  if (!withinRange(engraving) || !withinRange(travel)) return null;
  return { feed: engraving.valueAsNumber, travel: travel.valueAsNumber };
}

function readImageSettings() {
  return {
    xMm: element("jobXInput").valueAsNumber,
    yMm: element("jobYInput").valueAsNumber,
    widthMm: element("widthInput").valueAsNumber,
    heightMm: element("heightInput").valueAsNumber,
    spacingMm: element("stepInput").valueAsNumber,
    maxPasses: element("passesInput").valueAsNumber,
    contrast: numberValue("contrastInput")
  };
}

function updateContrast() {
  const slider = element("contrastInput");
  const percentage = `${numberValue("contrastInput")}%`;
  element("contrastValue").textContent = percentage;
  slider.setAttribute("aria-valuetext", percentage);
  reprocessImage();
}

function updatePower() {
  const slider = element("powerInput");
  const percentage = `${slider.valueAsNumber}%`;
  element("powerValue").textContent = percentage;
  slider.setAttribute("aria-valuetext", percentage);
  invalidateGcode();
  updateSimulationControls();
  renderSimulationTiming();
}

function setJobPosition(xMm, yMm) {
  element("jobXInput").value = xMm;
  element("jobYInput").value = yMm;
  reprocessImage();
}

function centerJob() {
  const { widthMm, heightMm } = readImageSettings();
  try {
    const job = getJobGeometry({ widthMm, heightMm }, state.machineSettings);
    setJobPosition((job.workspaceXmm - widthMm) / 2, (job.workspaceYmm - heightMm) / 2);
  } catch (error) {
    showJobValidation(error.message);
  }
}

function showJobValidation(message) {
  const status = element("jobValidation");
  status.textContent = message;
  status.hidden = !message;
}

function renderMachineSettings(mode) {
  const { workspaceXmm, workspaceYmm, travelZmm, baudRate, microstepping, homing } = state.machineSettings;
  element("workspaceXInput").value = workspaceXmm;
  element("workspaceYInput").value = workspaceYmm;
  element("travelZInput").value = travelZmm;
  element("baudRateInput").value = baudRate;
  element("microsteppingInput").value = microstepping.xy;
  element("engravingModeInput").value = mode ??
    (Object.keys(MICROSTEPPING_PRESETS).find((key) => MICROSTEPPING_PRESETS[key] === microstepping.xy) ?? "custom");
  element("homingOrderInput").value = homing.order.join("");
  for (const axis of AXES) {
    const label = axis.toUpperCase();
    element(`home${label}Input`).value = homing.referenceMm[axis];
    element(`homeDirection${label}Input`).value = homing.direction[axis] ?? "";
  }
  element("homeSpeedInput").value = homing.speedMmPerMinute ?? "";
  element("widthInput").max = workspaceXmm;
  element("heightInput").max = workspaceYmm;
}

/** Apply validated settings and retain them for the session if storage is blocked. */
async function applyMachineSettings(settings, successMessage, mode) {
  const status = element("machineSettingsStatus");
  if (state.startingSimulation) {
    status.textContent = "Wait for the simulation to finish starting before changing settings.";
    return;
  }
  const previous = state.machineSettings;
  const wasHomed = state.simulationStatus?.homed;
  const result = await simulator.execute({ operation: "setConfiguration", payload: { settings } });
  if (!result.ok) {
    status.textContent = result.message;
    return;
  }
  const validated = result.data;
  let persisted = true;
  try {
    saveMachineSettings(validated);
  } catch {
    persisted = false;
  }
  state.machineSettings = validated;

  renderMachineSettings(mode);
  status.textContent = persisted ? successMessage : "Machine settings applied for this session. Browser storage is unavailable.";
  if (wasHomed && !state.simulationStatus?.homed) {
    status.textContent += " Home the simulator again before jogging or starting a job.";
  }
  const workspaceChanged = previous.workspaceXmm !== validated.workspaceXmm || previous.workspaceYmm !== validated.workspaceYmm;
  if (workspaceChanged) {
    reprocessImage();
  }
}

/** The image is loaded locally: no image is uploaded to a server. */
async function loadImage(file) {
  if (!file) return;
  const request = ++state.imageRequest;
  const feedback = element("imageLoadStatus");
  feedback.hidden = true;
  const supported = ["image/png", "image/jpeg", "image/webp"].includes(file.type) ||
    (!file.type && /\.(png|jpe?g|webp)$/i.test(file.name));
  if (!supported) {
    feedback.textContent = "Please select a PNG, JPG, or WebP image.";
    feedback.hidden = false;
    return;
  }

  const objectUrl = URL.createObjectURL(file);
  const image = new Image();

  try {
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new Error("Unable to decode image."));
      image.src = objectUrl;
    });

    if (request !== state.imageRequest) return;
    state.image = image;
    element("imageInfo").textContent = `${image.naturalWidth} × ${image.naturalHeight} px`;
    reprocessImage();
    log(`Loaded image: ${file.name}`);
  } catch (error) {
    if (request !== state.imageRequest) return;
    feedback.textContent = error.message;
    feedback.hidden = false;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function invalidateGcode() {
  const hadGcode = state.gcode !== null;
  state.gcode = null;
  element("gcodePreview").value = "";
  element("copyGcodeButton").disabled = true;
  element("downloadButton").disabled = true;
  element("gcodeCopyStatus").hidden = true;
  if (hadGcode) element("gcodeInfo").textContent = "Settings changed. Generate new prototype G-code.";
}

/** Update the validated job, raster and action availability together. */
function reprocessImage() {
  invalidateGcode();
  const settings = readImageSettings();
  let job;
  let errorMessage = "";
  state.processed = null;
  state.simulationPath = null;

  try {
    if (state.image) {
      state.processed = processImage(state.image, settings, state.machineSettings);
      job = state.processed;
    } else {
      job = getJobGeometry(settings, state.machineSettings);
    }
  } catch (error) {
    errorMessage = error.message;
  }

  showJobValidation(errorMessage);
  element("sizeInfo").textContent = job ? `${job.widthMm} × ${job.heightMm} mm` : "Invalid job settings";
  updateGenerateAvailability();
  updateSimulationControls();
  renderSimulationTiming();

  if (state.processed) {
    const data = state.processed;
    element("imageStats").textContent = `${data.columns} × ${data.rows} samples · ${data.maxPasses} passes`;
    if (typeof state.selectedView === "number" && state.selectedView > data.maxPasses) {
      state.selectedView = "all";
    }
    renderLayerButtons();
    element("footerStatus").textContent = "Preview ready · hardware control disabled";
  } else {
    element("imageStats").textContent = errorMessage || "Waiting for image…";
    const footer = errorMessage ? "Preview unavailable" : "No image";
    element("footerStatus").textContent = `${footer} · hardware control disabled`;
    element("layerButtons").replaceChildren();
  }
  renderPreview();
}

function renderWorkspace() {
  const canvas = element("previewCanvas");
  state.workspaceProjection = drawWorkspace(canvas, state.machineSettings, state.processed, rasterPreview);
  const overlay = element("workspaceTelemetry");
  overlay.width = canvas.width;
  overlay.height = canvas.height;
  renderWorkspaceOverlay();
}

function renderWorkspaceOverlay() {
  drawWorkspaceTelemetry(element("workspaceTelemetry"), state.workspaceProjection, state.simulationStatus,
    element("showEngravingTrail").checked ? engravingTrail : null);
}

function renderPreview() {
  if (state.processed) drawPreview(rasterPreview, state.processed, state.selectedView);
  renderWorkspace();

  document.querySelectorAll("[data-view]").forEach((button) => {
    button.classList.toggle("selected", button.dataset.view === String(state.selectedView));
  });
}

/** Create a button and coverage statistic for each cumulative pass. */
function renderLayerButtons() {
  const container = element("layerButtons");
  container.replaceChildren();
  const data = state.processed;

  for (let pass = 1; pass <= data.maxPasses; pass += 1) {
    const coveragePercent = 100 * data.passCounts[pass - 1] / data.pixelCount;
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = `Pass ${pass} · ${coveragePercent.toFixed(1)}% of pixels`;
    button.addEventListener("click", () => {
      state.selectedView = pass;
      renderPreview();
    });
    container.append(button);
  }
}

function buildGcode() {
  if (!state.processed) {
    alert(state.image ? element("imageStats").textContent : "Upload an image before generating G-code.");
    return;
  }
  const speeds = readJobSpeeds();
  if (state.focusEstimate === null || !speeds) return;

  invalidateGcode();
  try {
    state.gcode = generatePrototypeGcode(state.processed, {
      powerPercent: element("powerInput").valueAsNumber,
      ...speeds,
      targetZ: state.focusEstimate
    });

    renderGcodePreview();
    log("Generated prototype G-code. Hardware execution remains disabled.");
  } catch (error) {
    alert(error.message);
    log(`G-code error: ${error.message}`);
  }
}

function renderGcodePreview() {
  const { text, lineCount, engravedPixels } = state.gcode;
  const preview = element("gcodePreview");
  let info = `${lineCount.toLocaleString()} lines · ${engravedPixels.toLocaleString()} pixel-pass operations`;
  if (lineCount > GCODE_PREVIEW_LINES) {
    // Find the prefix without splitting the full export into a second array.
    let end = 0;
    for (let line = 0; line < GCODE_PREVIEW_LINES; line += 1) {
      end = text.indexOf("\n", end) + 1;
    }
    preview.value = text.slice(0, end);
    info += `. Showing the first ${GCODE_PREVIEW_LINES.toLocaleString()} lines. Copy and download include the complete file.`;
  } else {
    preview.value = text;
  }
  preview.scrollTop = 0;
  preview.scrollLeft = 0;
  element("gcodeInfo").textContent = info;
  element("downloadButton").disabled = false;
  element("copyGcodeButton").disabled = false;
}

async function copyGcode() {
  const generated = state.gcode;
  if (!generated) return;
  let message;
  try {
    await navigator.clipboard.writeText(generated.text);
    message = "Complete prototype G-code copied.";
  } catch {
    message = "Clipboard access is unavailable or was denied. Download the complete file instead.";
  }
  if (state.gcode !== generated) return;
  const status = element("gcodeCopyStatus");
  status.textContent = message;
  status.hidden = false;
}

function downloadGcode() {
  if (!state.gcode) return;
  const blob = new Blob([state.gcode.text], { type: "text/plain" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "jmo2-prototype.gcode";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function runSimulationOperation(operation, payload = {}) {
  const result = await simulator.execute({ operation, payload });
  if (!result.ok) log(`Simulation: ${result.message}`);
  return result.ok;
}

function simulationJobSettings() {
  const percent = element("powerInput").valueAsNumber;
  const speeds = readJobSpeeds();
  if (!state.processed || !speeds || !Number.isFinite(percent) || percent < 0 || percent > 100) return null;
  return { percent, ...speeds };
}

const simulationButtons = {
  simulationConnectButton: "connect",
  simulationDisconnectButton: "disconnect",
  simulationHomeButton: "home",
  simulationPauseButton: "pauseJob",
  simulationResumeButton: "resumeJob",
  stopButton: "stopJob",
  simulationEmergencyButton: "emergencyStop",
  simulationRecoveryButton: "recoverFaults"
};

const faultButtons = [...document.querySelectorAll("[data-sim-fault]")];
const faultButtonLabels = {
  "interlock-open": ["Open virtual door", "Close virtual door"],
  "communication-loss": ["Simulate communication loss", "Restore communication"],
  "limit-x": ["Trigger X limit", "Clear X limit"],
  "limit-y": ["Trigger Y limit", "Clear Y limit"],
  "limit-z": ["Trigger Z limit", "Clear Z limit"],
  "controller-error": ["Inject controller error", "Clear controller error"]
};

function updateSimulationControls() {
  const status = state.simulationStatus;
  const available = status?.availableOperations;
  element("machineSettingsControls").disabled = available?.setConfiguration === false || state.startingSimulation;
  for (const [id, operation] of Object.entries(simulationButtons)) {
    element(id).disabled = !available?.[operation] || (operation === "home" && state.startingSimulation);
  }
  element("simulateButton").disabled = !available?.prepareJob || state.startingSimulation || !simulationJobSettings();
  const jogDisabled = !available?.jog || state.startingSimulation;
  element("simulationJogDistance").disabled = jogDisabled;
  document.querySelectorAll("[data-jog-axis]").forEach((button) => { button.disabled = jogDisabled; });
  const playback = element("simulationPlaybackSpeed");
  playback.disabled = !available?.setPlaybackSpeed || state.startingSimulation;
  if (status) playback.value = String(status.playbackMultiplier);
}

function formatSimulationTime(ms) {
  if (!Number.isFinite(ms)) return "—";
  if (ms < 1000) return `${Math.ceil(ms / 10) / 100} s`;
  const seconds = Math.ceil(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes} min ${seconds % 60} s`;
}

function renderSimulationTiming() {
  const status = state.simulationStatus;
  const active = status?.machineState === "running" || status?.machineState === "paused";
  const multiplier = status?.playbackMultiplier ?? 1;
  const timing = status?.jobTiming;
  const settings = active ? null : simulationJobSettings();
  let estimate = null;
  if (settings) {
    state.simulationPath ??= measureSimulationPath(state.processed);
    estimate = estimateSimulationDuration(state.simulationPath, settings, status?.positionMm);
  }
  const duration = active ? timing?.durationMs : estimate?.durationMs;
  element("simulationEstimateLabel").textContent = active ? "Estimated job duration at 1×" : "Estimated next job duration at 1×";
  element("simulationPlaybackLabel").textContent = `Estimated playback duration at ${multiplier}×`;
  element("simulationRemainingPlaybackLabel").textContent = status?.machineState === "completed"
    ? "Estimated remaining simulation (finished)"
    : `Estimated remaining simulation at ${multiplier}×`;
  element("simulationDuration").textContent = formatSimulationTime(duration);
  element("simulationPlaybackDuration").textContent = formatSimulationTime(duration / multiplier);
  element("simulationElapsed").textContent = formatSimulationTime(timing?.elapsedSimulationMs);
  element("simulationRemaining").textContent = formatSimulationTime(timing?.remainingMs);
  element("simulationRemainingPlayback").textContent = formatSimulationTime(timing?.remainingSimulationMs);
  const note = element("simulationTimingNote");
  note.hidden = !estimate?.excludesInitialTravel;
  note.textContent = note.hidden ? "" : "Initial XY is unknown. This estimate excludes initial travel.";
}

function renderSafety(status, previous) {
  const set = (id, text, tone = "unknown") => {
    const output = element(id);
    if (output.textContent !== text) output.textContent = text;
    if (output.dataset.tone !== tone) output.dataset.tone = tone;
  };
  const connected = status.connection === "connected";
  const lost = status.connection === "lost";
  const estop = status.faults.some(({ code }) => code === "emergency-stop");
  set("safetyConnection", connected ? "Connected" : lost ? "Communication lost" : "Disconnected",
    connected ? "normal" : lost ? "fault" : "unknown");
  set("safetyDoor", connected ? status.interlockClosed ? "Closed" : "Open · fault" : "Unknown",
    connected ? status.interlockClosed ? "normal" : "fault" : "unknown");
  set("safetyEmergency", estop ? "Latched · fault" : connected ? "Released" : "Unknown",
    estop ? "fault" : connected ? "normal" : "unknown");
  for (const axis of ["X", "Y", "Z"]) {
    const key = axis.toLowerCase();
    const value = status.limitSwitches[key];
    const [label, tone] = {
      clear: [status.workspaceBoundaries[key] ? "Clear · workspace boundary" : "Clear", "normal"],
      homing: ["Expected homing activation", "warning"],
      unexpected: ["Unexpected activation · fault", "fault"]
    }[value] ?? ["Unknown", "unknown"];
    set(`safetyLimit${axis}`, label, tone);
  }
  set("safetyHoming", connected ? status.homed ? "Homed" : status.homingAxis ? "Homing" : "Homing required" : "Unknown",
    connected ? status.homed ? "normal" : "warning" : "unknown");
  set("safetyLaser", status.laserEnabled === null ? "Unknown" : status.laserEnabled ? "On · engraving" : "Off",
    status.laserEnabled === null ? "unknown" : status.laserEnabled ? "warning" : "normal");
  if (status.operationPermitted) set("safetyOperation", "Permitted", "normal");
  else if (status.faults.length) set("safetyOperation", "Inhibited · fault latch", "fault");
  else if (connected) set("safetyOperation", "Inhibited · home first", "warning");
  else set("safetyOperation", "Inhibited · disconnected");

  if (previous?.faultHistory === status.faultHistory && previous.connection === status.connection) return;
  for (const button of faultButtons) {
    const code = button.dataset.simFault;
    const input = status.faultTesting[code];
    button.disabled = !input.canChange;
    button.textContent = faultButtonLabels[code][Number(input.active === true)];
  }
  const faults = element("safetyFaults");
  faults.replaceChildren();
  if (!status.faults.length) {
    faults.textContent = connected ? "No active faults." : "Controller fault feedback unavailable.";
  } else {
    for (const fault of status.faults) {
      const item = document.createElement("p");
      item.className = "safety-fault";
      const instruction = fault.conditionPresent ? fault.recovery : "Condition cleared. Recovery required.";
      item.textContent = `${fault.message} ${instruction}`;
      faults.append(item);
    }
    const help = document.createElement("p");
    help.className = "hint";
    help.textContent = "Clear the listed conditions, select Recover simulator, then home before starting a new job.";
    faults.append(help);
  }
  if (previous?.faultHistory !== status.faultHistory) {
    const lastId = previous?.faultHistory[0]?.id ?? 0;
    for (const entry of [...status.faultHistory].reverse()) {
      if (entry.id > lastId && entry.type !== "resolved") log(entry.message);
    }
    element("safetyHistory").replaceChildren(...status.faultHistory.map((entry) => {
      const item = document.createElement("li");
      item.textContent = `${new Date(entry.timestamp).toLocaleTimeString()} · ${entry.message}`;
      return item;
    }));
  }
}

function renderSimulation(status) {
  const previousStatus = state.simulationStatus;
  const previous = previousStatus?.machineState;
  state.simulationStatus = status;
  const mode = status.machineState.replaceAll("-", " ");
  const detail = status.homingAxis ? ` ${status.homingAxis}` : "";
  element("progressLabel").textContent = `${mode}${detail} · ${Math.floor(status.jobProgressPercent)}%`;
  element("progressBar").style.width = `${status.jobProgressPercent}%`;
  const { x, y, z } = status.positionMm;
  const mm = (value) => Number.isFinite(value) ? `${value.toFixed(2)} mm` : "unavailable";
  const output = status.laserEnabled === null ? "status unknown" : status.laserEnabled ? "on" : "off";
  element("simulationPosition").textContent =
    `Virtual position · X ${mm(x)} · Y ${mm(y)} · Z ${mm(z)}`;
  const laser = element("simulationLaser");
  laser.textContent = `Virtual laser ${output}`;
  laser.dataset.active = String(status.laserEnabled);
  if (status.trailJob !== previousStatus?.trailJob) {
    engravingTrail.width = (status.trailJob?.columns ?? 1) * 4;
    engravingTrail.height = (status.trailJob?.rows ?? 1) * 4;
  }
  updateEngravingTrail(engravingTrail, status.trailJob, status.engravedSegments);
  renderWorkspaceOverlay();
  renderSimulationTiming();
  renderSafety(status, previousStatus);
  if (previous !== status.machineState || previousStatus?.playbackMultiplier !== status.playbackMultiplier ||
      previousStatus?.faultHistory !== status.faultHistory || previousStatus?.connection !== status.connection) {
    updateSimulationControls();
  }
  if (previous && previous !== status.machineState) {
    const messages = {
      disconnected: "Simulator disconnected.",
      idle: previous === "disconnected" ? "Simulator connected. Home before starting or jogging." : "",
      homing: "Simulator homing started.",
      ready: previous === "homing" && !status.faultHistory.some((entry) =>
        entry.id > (previousStatus?.faultHistory[0]?.id ?? 0) && entry.type === "homed") ? "Simulator homing complete." : "",
      running: previous === "paused" ? "Simulated job resumed." : "Simulated job started.",
      paused: "Simulated job paused.",
      stopped: "Simulated job stopped.",
      completed: previous === "ready" ? "Simulation complete with no engraving motion." : "Simulated job complete."
    };
    if (messages[status.machineState]) log(messages[status.machineState]);
  }
}

async function startSimulation() {
  if (state.startingSimulation) return;
  const settings = simulationJobSettings();
  if (!settings || !state.simulationStatus?.availableOperations.prepareJob) {
    log("Simulation requires a connected, homed simulator, a valid raster and valid speed and power settings.");
    return;
  }
  const { percent, feed, travel } = settings;
  state.startingSimulation = true;
  updateSimulationControls();
  try {
    const operations = [
      ["setLaserPower", { percent }],
      ["setEngravingSpeed", { mmPerMinute: feed }],
      ["setTravelSpeed", { mmPerMinute: travel }],
      ["prepareJob", { jobId: "current-raster" }],
      ["startJob"]
    ];
    for (const [operation, payload] of operations) {
      if (!await runSimulationOperation(operation, payload)) return;
    }
  } finally {
    state.startingSimulation = false;
    updateSimulationControls();
  }
}

/** Select a port only; do not open it or transmit any commands. */
async function chooseUsbPort() {
  const button = element("connectButton");
  button.disabled = true;
  try {
    const result = await controller.inspectPort();
    const message = result.ok ? "Serial port selected for inspection. The controller is disconnected." : result.message;
    showUsbInspectionStatus(message);
    log(message);
  } finally {
    button.disabled = !serialAvailability().available;
  }
}

function showUsbInspectionStatus(message) {
  const status = element("usbInspectionStatus");
  status.textContent = message;
  status.hidden = !message;
}

controller.subscribeStatus(({ connection }) => {
  element("connectionStatus").textContent = connection === "port-selected"
    ? "Port selected · controller disconnected"
    : "USB · controller disconnected";
});

function wireEvents() {
  const microstepping = element("microsteppingInput");
  const engravingMode = element("engravingModeInput");
  for (const factor of MICROSTEPPING_FACTORS) microstepping.add(new Option(`${factor}×`, factor));
  engravingMode.addEventListener("change", () => {
    if (engravingMode.value !== "custom") microstepping.value = MICROSTEPPING_PRESETS[engravingMode.value];
  });
  microstepping.addEventListener("change", () => { engravingMode.value = "custom"; });
  for (const axis of AXES) {
    const direction = element(`homeDirection${axis.toUpperCase()}Input`);
    direction.add(new Option("Unspecified", ""));
    direction.add(new Option("Negative", "-1"));
    direction.add(new Option("Positive", "1"));
  }
  element("machineSettingsForm").addEventListener("submit", (event) => {
    event.preventDefault();
    const referenceMm = {};
    const direction = {};
    for (const axis of AXES) {
      const label = axis.toUpperCase();
      referenceMm[axis] = element(`home${label}Input`).valueAsNumber;
      direction[axis] = Number(element(`homeDirection${label}Input`).value) || null;
    }
    const speed = element("homeSpeedInput");
    applyMachineSettings({
      workspaceXmm: element("workspaceXInput").valueAsNumber,
      workspaceYmm: element("workspaceYInput").valueAsNumber,
      travelZmm: element("travelZInput").valueAsNumber,
      baudRate: element("baudRateInput").valueAsNumber,
      microstepping: { xy: Number(microstepping.value) },
      homing: {
        order: [...element("homingOrderInput").value],
        referenceMm,
        direction,
        speedMmPerMinute: speed.value === "" && !speed.validity.badInput ? null : speed.valueAsNumber
      }
    }, "Machine settings saved.", engravingMode.value);
  });
  element("restoreMachineDefaults").addEventListener("click", () => {
    applyMachineSettings(DEFAULT_MACHINE_SETTINGS, "Default machine settings restored.");
  });

  element("imageInput").addEventListener("change", (event) => {
    loadImage(event.target.files[0]);
  });

  ["widthInput", "heightInput", "jobXInput", "jobYInput", "stepInput", "passesInput"].forEach((id) => {
    element(id).addEventListener("input", reprocessImage);
  });
  const contrastSlider = element("contrastInput");
  contrastSlider.addEventListener("input", updateContrast);
  element("resetContrastButton").addEventListener("click", () => {
    contrastSlider.value = contrastSlider.defaultValue;
    updateContrast();
  });
  element("centerJobButton").addEventListener("click", centerJob);
  element("resetJobPositionButton").addEventListener("click", () => setJobPosition(0, 0));

  element("powerInput").addEventListener("input", updatePower);
  ["feedInput", "travelInput"].forEach((id) => {
    element(id).addEventListener("input", () => {
      invalidateGcode();
      updateGenerateAvailability();
      updateSimulationControls();
      renderSimulationTiming();
    });
  });

  ["referenceZInput", "thicknessInput", "offsetInput"].forEach((id) => {
    element(id).addEventListener("input", updateFocus);
  });

  element("materialSelect").addEventListener("change", applySelectedMaterial);
  element("saveMaterialButton").addEventListener("click", addMaterial);
  element("deleteMaterialButton").addEventListener("click", deleteMaterial);
  element("generateButton").addEventListener("click", buildGcode);
  element("copyGcodeButton").addEventListener("click", copyGcode);
  element("downloadButton").addEventListener("click", downloadGcode);
  element("simulateButton").addEventListener("click", startSimulation);
  element("showEngravingTrail").addEventListener("change", renderWorkspaceOverlay);
  for (const [id, operation] of Object.entries(simulationButtons)) {
    element(id).addEventListener("click", () => runSimulationOperation(operation,
      operation === "connect" ? { baudRate: state.machineSettings.baudRate } : {}));
  }
  for (const button of faultButtons) {
    button.addEventListener("click", () => {
      const code = button.dataset.simFault;
      const input = state.simulationStatus?.faultTesting[code];
      if (input?.canChange) runSimulationOperation("setSimulationFault", { code, active: !input.active });
    });
  }
  element("simulationPlaybackSpeed").addEventListener("change", async () => {
    await runSimulationOperation("setPlaybackSpeed", { multiplier: numberValue("simulationPlaybackSpeed") });
    updateSimulationControls();
  });
  document.querySelectorAll("[data-jog-axis]").forEach((button) => {
    button.addEventListener("click", async () => {
      const axis = button.dataset.jogAxis;
      const direction = Number(button.value);
      const distanceMm = numberValue("simulationJogDistance");
      if (await runSimulationOperation("jog", { axis, direction, distanceMm })) {
        log(`Virtual jog ${axis.toUpperCase()}${direction > 0 ? "+" : "−"} ${distanceMm} mm.`);
      }
    });
  });
  element("connectButton").addEventListener("click", chooseUsbPort);

  document.querySelectorAll("[data-view]").forEach((button) => {
    button.addEventListener("click", () => {
      state.selectedView = button.dataset.view;
      renderPreview();
    });
  });
}

wireEvents();
const usbAvailability = serialAvailability();
element("connectButton").disabled = !usbAvailability.available;
showUsbInspectionStatus(usbAvailability.message);
simulator.subscribeStatus(renderSimulation);
simulator.execute({ operation: "getStatus" }).then(({ data }) => renderSimulation(data));
renderMachineSettings();
renderMaterials();
updateContrast();
updatePower();
new ResizeObserver(renderWorkspace).observe(element("previewCanvas"));
log("Application initialized. Controller commands are disabled.");
