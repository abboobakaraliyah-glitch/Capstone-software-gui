import { createUsbController } from "../controller.js";
import { processImage, generatePrototypeGcode } from "../gcode.js";
import { serialAvailability } from "../serial.js";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function waitFor(condition, message) {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error(message);
}

function sampleCanvas(width, height, draw) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  draw(canvas.getContext("2d"));
  return canvas;
}

function encodeImage(canvas, type) {
  return new Promise((resolve, reject) => canvas.toBlob((blob) => {
    if (blob?.type === type) resolve(blob);
    else reject(new Error(`Unable to encode test image as ${type}`));
  }, type));
}

function openApplication(frame) {
  const field = (id) => frame.contentDocument.getElementById(id);
  const click = (id) => field(id).click();
  const input = (id, value, event = "input") => {
    field(id).value = value;
    field(id).dispatchEvent(new Event(event));
  };
  const upload = (file, name = "pattern.png", type = file.type) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([file], name, { type }));
    field("imageInput").files = transfer.files;
    field("imageInput").dispatchEvent(new Event("change"));
  };
  const ready = () => field("activityLog")?.textContent.includes("Application initialized");
  return { field, click, input, upload, ready };
}

async function withApplication(test) {
  const frame = document.createElement("iframe");
  frame.title = "JMO2 integration test";
  frame.style.cssText = "width: 1024px; height: 750px";
  const app = openApplication(frame);
  const reload = () => new Promise((resolve) => {
    frame.addEventListener("load", resolve, { once: true });
    frame.src = "../index.html";
  });
  const loading = reload();
  document.body.append(frame);
  try {
    await loading;
    await waitFor(app.ready, "Application initialized");
    return await test({ ...app, frame, reload });
  } finally {
    frame.remove();
  }
}

async function testSerial() {
  const usable = { isSecureContext: true, navigator: { serial: { requestPort() {} } } };
  assert(serialAvailability(usable).available, "Feature-detected Web Serial is supported");
  assert(!serialAvailability({ ...usable, isSecureContext: false }).available, "Insecure page disables inspection");
  assert(!serialAvailability({ isSecureContext: true }).available, "Missing API disables inspection");
  for (const [error, code] of [
    ["NotFoundError", "cancelled"], ["AbortError", "cancelled"], ["SecurityError", "permission-denied"],
    ["NotAllowedError", "permission-denied"], ["NotSupportedError", "unsupported"], ["NetworkError", "port-selection-failed"]
  ]) {
    const controller = createUsbController({ pickPort: async () => { throw new DOMException(error, error); } });
    assert((await controller.inspectPort()).code === code, "Unexpected handling for " + error);
    assert((await controller.execute({ operation: "getStatus" })).data.connection === "disconnected", "Failed inspection leaves USB disconnected");
  }
  return withApplication(async ({ field, click }) => {
    const available = serialAvailability().available;
    assert(field("connectButton").disabled === !available, "USB picker reflects native feature detection");
    assert(field("usbInspectionStatus").hidden === available, "Availability explanation matches USB picker");
    click("simulationConnectButton");
    assert(!field("simulationHomeButton").disabled, "Simulation works independently of USB inspection");
    return `native Web Serial API ${available ? "present" : "unavailable"}, picker errors mocked`;
  });
}

async function testImages() {
  const pattern = sampleCanvas(5, 1, (context) => {
    for (const [index, color] of [[0, "#fff"], [2, "rgba(0,0,0,.5)"], [3, "#ddd"], [4, "#000"]]) {
      context.fillStyle = color;
      context.fillRect(index, 0, 1, 1);
    }
  });
  const base = { xMm: 0, yMm: 0, widthMm: 5, heightMm: 1, spacingMm: 1, maxPasses: 3, contrast: 100 };
  assert(String(processImage(pattern, base).levels) === "0,0,2,1,3", "White, transparent, partial alpha and grayscale passes");
  for (const contrast of [50, 200]) {
    const result = processImage(pattern, { ...base, contrast });
    assert(result.levels[0] === 0 && result.levels[1] === 0, "White and transparent stay unengraved at contrast limits");
  }
  const white = sampleCanvas(1, 1, (context) => { context.fillStyle = "white"; context.fillRect(0, 0, 1, 1); });
  const black = sampleCanvas(1, 1, (context) => context.fillRect(0, 0, 1, 1));
  for (const [widthMm, spacingMm, maxPasses] of [[0.01, 2, 1], [300, 0.1, 8]]) {
    const settings = { ...base, widthMm, heightMm: widthMm, spacingMm, maxPasses };
    assert(processImage(white, settings).levels.every((level) => level === 0), "White image stays blank");
    const raster = processImage(black, settings);
    assert(raster.levels.every((level) => level === maxPasses), "Black reaches maximum passes");
    assert(raster.columns === (widthMm === 300 ? 400 : 1), "Raster cap and minimum sample dimensions");
    const zero = generatePrototypeGcode(raster, { powerPercent: 0, feed: 800, travel: 2000, targetZ: 33 });
    assert(!/^M3\b/m.test(zero.text) && zero.engravedPixels === 0, "Zero power produces no laser-on operations");
  }
  await withApplication(async ({ field, upload, input }) => {
    const portrait = sampleCanvas(24, 36, (context) => context.fillRect(0, 0, 24, 36));
    const landscape = sampleCanvas(36, 24, (context) => context.fillRect(0, 0, 36, 24));
    for (const [type, source, dimensions, extension] of [
      ["image/png", pattern, "5 × 1", "png"], ["image/jpeg", portrait, "24 × 36", "jpg"],
      ["image/webp", landscape, "36 × 24", "webp"]
    ]) {
      upload(await encodeImage(source, type), "pattern." + extension);
      await waitFor(() => field("imageInfo").textContent.includes(dimensions), "Browser decodes " + type);
    }
    upload(new Blob(["broken"], { type: "image/png" }));
    await waitFor(() => !field("imageLoadStatus").hidden, "Corrupt image produces inline feedback");
    assert(field("imageInfo").textContent.includes("36 × 24"), "Corrupt upload retains previous valid image");
    const png = await encodeImage(pattern, "image/png");
    const jpeg = await encodeImage(portrait, "image/jpeg");
    upload(png, "first.png");
    upload(jpeg, "latest.jpg", "");
    await waitFor(() => field("imageInfo").textContent.includes("24 × 36"), "Untyped file selected by extension");
    upload(png);
    await waitFor(() => field("imageInfo").textContent.includes("5 × 1"), "Repeated upload replaces previous raster");
    input("passesInput", "");
    assert(!field("jobValidation").hidden && field("generateButton").disabled, "Missing pass count gives feedback");
    input("passesInput", 8);
    input("stepInput", 0.09);
    assert(field("generateButton").disabled, "Invalid raster spacing disables generation");
  });
}

const MACHINE_KEY = "jmo2_machine_settings_v1";
const MATERIAL_KEY = "lightlane_materials_v2";

async function withStorage(test) {
  const original = [MACHINE_KEY, MATERIAL_KEY].map((key) => [key, localStorage.getItem(key)]);
  try {
    return await test();
  } finally {
    for (const [key, value] of original) {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    }
  }
}

async function testPersistence() {
  await withStorage(async () => {
    localStorage.setItem(MACHINE_KEY, "{broken");
    localStorage.setItem(MATERIAL_KEY, "{broken");
    await withApplication(async ({ field, input, click, frame, reload, ready }) => {
      assert(field("workspaceXInput").value === "300" && field("workspaceYInput").value === "300" &&
        field("baudRateInput").value === "115200", "Defaults with corrupt storage");
      assert(field("materialSelect").options.length === 2, "Corrupt profiles fall back to examples");
      const save = async () => field("machineSettingsForm").dispatchEvent(new Event("submit", { cancelable: true }));
      input("workspaceXInput", 0);
      await save();
      assert(field("machineSettingsStatus").textContent.includes("positive"), "Invalid dimension rejected");
      input("workspaceXInput", 420);
      input("workspaceYInput", 240);
      input("baudRateInput", 1.5);
      await save();
      assert(field("machineSettingsStatus").textContent.includes("whole number"), "Fractional baud rejected");
      input("baudRateInput", 57600);
      await save();
      input("materialName", "Integration material");
      input("thicknessInput", -1);
      let validation = "";
      frame.contentWindow.alert = (message) => { validation = message; };
      click("saveMaterialButton");
      assert(validation.includes("valid material thickness"), "Negative thickness rejected");
      input("thicknessInput", 4);
      input("offsetInput", -2);
      click("saveMaterialButton");
      assert(field("targetZInput").value === "32", "Negative offset applied");
      input("materialName", "integration material");
      input("offsetInput", 2);
      click("saveMaterialButton");
      assert(field("targetZInput").value === "36" && field("materialSelect").options.length === 3, "Case-insensitive update with positive offset");
      await reload();
      await waitFor(ready, "Reloaded application");
      assert(field("workspaceXInput").value === "420" && field("workspaceYInput").value === "240" &&
        field("baudRateInput").value === "57600", "Machine settings persist across reload");
      input("materialSelect", 2, "change");
      assert(field("targetZInput").value === "36", "Saved material persists and can be selected");
      frame.contentWindow.confirm = () => true;
      click("deleteMaterialButton");
      assert(JSON.parse(localStorage.getItem(MATERIAL_KEY)).length === 2, "Deletion persists");
      click("restoreMachineDefaults");
      await Promise.resolve();
      assert(field("workspaceXInput").value === "300" && field("baudRateInput").value === "115200", "Restores defaults");
      frame.contentWindow.Storage.prototype.setItem = () => { throw new DOMException("Blocked", "SecurityError"); };
      input("workspaceXInput", 500);
      await save();
      assert(field("machineSettingsStatus").textContent.includes("this session") && field("widthInput").max === "500",
        "Storage failure leaves valid machine settings usable in memory");
      input("materialName", "Session-only material");
      click("saveMaterialButton");
      assert(field("activityLog").textContent.includes("could not be saved") && field("materialSelect").options.length === 3,
        "Storage failure leaves material usable in memory");
    });
  });
}

async function testWorkflow() {
  const canvas = sampleCanvas(120, 90, (context) => context.fillRect(0, 0, 120, 90));
  const png = await encodeImage(canvas, "image/png");
  await withStorage(async () => withApplication(async ({ field, click, input, upload, frame }) => {
    const window = frame.contentWindow;
    input("workspaceXInput", 100);
    input("workspaceYInput", 80);
    field("machineSettingsForm").dispatchEvent(new Event("submit", { cancelable: true }));
    await Promise.resolve();
    input("widthInput", 40);
    input("heightInput", 20);
    input("stepInput", 0.5);
    upload(png);
    await waitFor(() => !field("generateButton").disabled, "Image yields a valid job");
    click("centerJobButton");
    assert(field("jobXInput").value === "30" && field("jobYInput").value === "30", "Centering uses each workspace dimension");
    click("resetJobPositionButton");
    assert(field("jobXInput").value === "0" && field("jobYInput").value === "0", "Reset restores origin");
    input("jobXInput", 60);
    input("jobYInput", 60);
    input("feedInput", 9);
    assert(field("generateButton").disabled && !field("speedValidation").hidden, "Export and simulation use the same input bounds");
    input("feedInput", 800);
    click("generateButton");
    const preview = field("gcodePreview").value;
    assert(preview.includes("G21") && preview.includes("G0 X60.250 Y60.250") && preview.trim().split("\n").length === 1000,
      "Valid exact-boundary placement, metric sample coordinates and capped preview");
    let copied;
    let denied = false;
    Object.defineProperty(window.navigator, "clipboard", { configurable: true, value: {
      async writeText(text) {
        if (denied) throw new DOMException("Denied", "NotAllowedError");
        copied = text;
      }
    } });
    click("copyGcodeButton");
    await waitFor(() => field("gcodeCopyStatus").textContent.includes("copied"), "Clipboard success feedback");
    assert(copied.startsWith(preview) && copied.includes("M5 ; ensure laser is off"), "Clipboard receives complete export");
    denied = true;
    click("copyGcodeButton");
    await waitFor(() => field("gcodeCopyStatus").textContent.includes("denied"), "Clipboard denial gives a download alternative");
    let downloaded;
    window.HTMLAnchorElement.prototype.click = function () {
      if (this.download === "jmo2-prototype.gcode") downloaded = window.fetch(this.href).then((response) => response.text());
    };
    click("downloadButton");
    assert(downloaded && await downloaded === copied, "Download blob matches the complete copied file");
    let laser = false;
    for (const line of copied.split("\n")) {
      if (line.startsWith("M3")) laser = true;
      if (line.startsWith("M5")) laser = false;
      if (line.startsWith("G0")) assert(!laser, "Travel always follows laser-off");
    }
    assert(!laser, "G-code ends with laser off");
    click("simulationConnectButton");
    click("simulationHomeButton");
    await waitFor(() => field("progressLabel").textContent.startsWith("ready"), "Simulator homes");
    frame.contentDocument.querySelector('[data-jog-axis="x"][value="1"]').click();
    assert(field("jobXInput").value === "60" && field("gcodePreview").value === preview, "Jog preserves design placement and export");
    click("simulateButton");
    await waitFor(() => !field("simulationPauseButton").disabled, "Job is running");
    const activeDuration = field("simulationDuration").textContent;
    input("jobXInput", 61);
    assert(field("generateButton").disabled && field("downloadButton").disabled &&
      !field("jobValidation").hidden, "Out-of-bounds draft invalidates G-code");
    assert(field("simulationDuration").textContent === activeDuration && !field("simulationPauseButton").disabled,
      "Invalid draft does not interrupt or alter the active snapshot");
    click("simulationPauseButton");
    click("simulationResumeButton");
    click("stopButton");
    input("jobXInput", 60);
    input("widthInput", 0.5);
    input("heightInput", 0.5);
    input("passesInput", 1);
    input("simulationPlaybackSpeed", 100, "change");
    click("simulateButton");
    await waitFor(() => field("progressLabel").textContent === "completed · 100%", "Fresh small job completes");
    assert(field("simulationRemainingPlayback").textContent === "0 s" &&
      field("simulationLaser").textContent === "Virtual laser off" &&
      field("simulationPosition").textContent.includes("X 60.25 mm · Y 60.25 mm"), "Completion position, ETA and laser state");
  }));
}

async function testResponsiveLayout() {
  return withApplication(async ({ field, frame }) => {
    field("gcodePreview").value = "G1 X" + "1234567890".repeat(100);
    for (const width of [1920, 1440, 1280, 1024, 768, 390]) {
      frame.style.width = width + "px";
      const doc = frame.contentDocument;
      const viewport = doc.documentElement;
      assert(frame.contentWindow.innerWidth === width, "Viewport width " + width);
      assert(viewport.scrollWidth <= viewport.clientWidth, "No horizontal page scroll at " + width);
      const logo = doc.querySelector(".brand img");
      const wordmark = doc.querySelector(".brand div").getBoundingClientRect();
      const logoBox = logo.getBoundingClientRect();
      assert(logo.naturalWidth > 0 && wordmark.left > logoBox.right &&
        wordmark.top < logoBox.bottom && wordmark.bottom > logoBox.top, "Logo and wordmark are horizontally aligned");
      for (const id of ["previewCanvas", "simulationHomeButton", "safetyHeading", "gcodePreview", "simulationRecoveryButton"]) {
        const box = field(id).getBoundingClientRect();
        assert(box.width > 0 && box.left >= 0 && box.right <= width, id + " fits at " + width);
      }
      const button = field("simulationConnectButton");
      button.focus();
      assert(doc.activeElement === button, "Operation button can receive keyboard focus");
    }
    return "1920, 1440, 1280, 1024, 768 and 390 px";
  });
}

async function testDemandingJob() {
  const large = sampleCanvas(3000, 2000, (context) => context.fillRect(0, 0, 3000, 2000));
  const png = await encodeImage(large, "image/png");
  return withStorage(async () => withApplication(async ({ field, input, click, upload }) => {
    input("workspaceXInput", 650);
    input("workspaceYInput", 420);
    field("machineSettingsForm").dispatchEvent(new Event("submit", { cancelable: true }));
    await Promise.resolve();
    input("widthInput", 600);
    input("heightInput", 400);
    input("passesInput", 8);
    input("stepInput", 0.1);
    input("feedInput", 10000);
    const loadingAt = performance.now();
    upload(png, "large.png");
    await waitFor(() => !field("generateButton").disabled, "Large image generates a raster");
    const imageMs = performance.now() - loadingAt;
    assert(field("imageStats").textContent.includes("400 × 400") && field("imageStats").textContent.includes("8 passes"), "Maximum raster activity");
    const generatingAt = performance.now();
    click("generateButton");
    const generationMs = performance.now() - generatingAt;
    assert(field("gcodePreview").value.trim().split("\n").length === 1000 &&
      field("gcodeInfo").textContent.includes((1280000).toLocaleString()), "Full-size export retains all pixel-pass operations");
    input("simulationPlaybackSpeed", 100, "change");
    click("showEngravingTrail");
    let latestControlMs = 0;
    for (const interrupt of ["stopButton", "simulationEmergencyButton"]) {
      click("simulationConnectButton");
      click("simulationHomeButton");
      await waitFor(() => !field("simulateButton").disabled, "Demanding job homed");
      click("simulateButton");
      await waitFor(() => Number.parseFloat(field("progressBar").style.width) > 0, "Demanding job is progressing");
      const pauseAt = performance.now();
      click("simulationPauseButton");
      latestControlMs = Math.max(latestControlMs, performance.now() - pauseAt);
      assert(field("progressLabel").textContent.startsWith("paused"), "Pause is handled immediately between batches");
      click("simulationResumeButton");
      click(interrupt);
      assert(field("simulationRemainingPlayback").textContent === "—", "Stop and e-stop cancel ETA");
      if (interrupt === "simulationEmergencyButton") click("simulationRecoveryButton");
      click("simulationDisconnectButton");
    }
    assert(field("activityLog").textContent.length <= 2500 && field("safetyHistory").childElementCount <= 60,
      "Histories stay bounded");
    return `3000×2000 PNG to raster ${Math.round(imageMs)} ms, full export ${Math.round(generationMs)} ms, pause handler ≤${Math.ceil(latestControlMs)} ms`;
  }));
}

async function testMechanicalSettingsInterface() {
  const canvas = sampleCanvas(10, 10, (context) => context.fillRect(0, 0, 10, 10));
  const png = await encodeImage(canvas, "image/png");
  await withStorage(async () => {
    localStorage.setItem(MACHINE_KEY, JSON.stringify({ workspaceXmm: 120, workspaceYmm: 90, baudRate: 57600 }));
    await withApplication(async ({ field, click, input, upload, reload, ready }) => {
      const save = async () => field("machineSettingsForm").dispatchEvent(new Event("submit", { cancelable: true }));
      const mode = field("engravingModeInput");
      const microsteps = field("microsteppingInput");
      assert([...microsteps.options].map((option) => option.value).join() === "1,2,4,8,16,32,64,128,256",
        "All nine microstepping options");
      assert(mode.value === "balanced" && microsteps.value === "16" && field("travelZInput").value === "20" &&
        field("workspaceXInput").value === "120" && field("baudRateInput").value === "57600", "Legacy defaults and saved settings");
      assert(!/belt pitch|pulley|step angle|steps per|step frequency|travel per revolution/i.test(field("motorSettings").textContent),
        "Engineering values are absent from motor settings");
      upload(png);
      await waitFor(() => !field("generateButton").disabled, "Raster ready");
      click("generateButton");
      const preview = field("gcodePreview").value;
      assert(preview.length > 0, "Initial G-code generated");
      const engravingFields = ["feedInput", "travelInput", "powerInput", "stepInput", "passesInput", "materialSelect"];
      const engravingSettings = () => engravingFields.map((id) => field(id).value).join();
      const previous = engravingSettings();
      for (const [preset, factor] of [["fast", "8"], ["balanced", "16"], ["fine", "64"], ["ultra-fine", "256"]]) {
        input("engravingModeInput", preset, "change");
        assert(microsteps.value === factor && engravingSettings() === previous, "Preset only adjusts microstepping");
      }
      await save();
      assert(field("gcodePreview").value === preview, "Microstepping preserves cached G-code");
      click("generateButton");
      assert(field("gcodePreview").value === preview, "Regenerating uses the same G-code geometry");
      input("microsteppingInput", 128, "change");
      assert(mode.value === "custom", "Manual microstepping selects Custom");
      input("travelZInput", 6);
      input("homeZInput", 7);
      await save();
      assert(field("machineSettingsStatus").textContent.includes("within the Z"), "Out-of-range homing reference rejected");
      input("homeZInput", 2);
      input("homingOrderInput", "ZYX");
      input("homeDirectionXInput", 1);
      input("homeSpeedInput", 123);
      await save();
      const saved = JSON.parse(localStorage.getItem(MACHINE_KEY));
      assert(saved.travelZmm === 6 && saved.homing.referenceMm.z === 2 && saved.homing.direction.x === 1 &&
        saved.homing.speedMmPerMinute === 123 && saved.microstepping.xy === 128, "Mechanical settings persist");
      await reload();
      await waitFor(ready, "Reloaded application");
      assert(field("travelZInput").value === "6" && field("homingOrderInput").value === "ZYX" &&
        field("homeZInput").value === "2" && field("microsteppingInput").value === "128", "Mechanical settings restored");
      click("simulationConnectButton");
      click("simulationHomeButton");
      assert(field("machineSettingsControls").disabled, "Settings locked during homing");
      await waitFor(() => !field("machineSettingsControls").disabled, "Homing completes");
      upload(png);
      await waitFor(() => !field("simulateButton").disabled, "Simulation ready");
      click("simulateButton");
      await waitFor(() => !field("simulationPauseButton").disabled, "Simulation running");
      assert(field("machineSettingsControls").disabled, "Running simulation locks settings");
      click("simulationPauseButton");
      assert(field("machineSettingsControls").disabled, "Paused simulation keeps settings locked");
      click("stopButton");
      click("restoreMachineDefaults");
      await Promise.resolve();
      assert(field("travelZInput").value === "20" && field("homeZInput").value === "0" &&
        field("homingOrderInput").value === "YXZ" && field("microsteppingInput").value === "16" &&
        field("homeSpeedInput").value === "" && field("simulateButton").disabled, "Defaults restored and rehome required");
    });
  });
}

export const integrationTests = [
  ["Serial capability, secure context and picker errors", testSerial],
  ["Native image codecs, grayscale/alpha, bounds and corrupt uploads", testImages],
  ["Machine and material storage, reload and blocked writes", testPersistence],
  ["End-to-end workflow, immutable job and full export payloads", testWorkflow],
  ["Responsive layout, keyboard focus and relative assets", testResponsiveLayout],
  ["Maximum raster/export, 100× playback and repeat interruption", testDemandingJob],
  ["Phase 2.13 settings UI, presets, persistence and G-code regression", testMechanicalSettingsInterface]
];
