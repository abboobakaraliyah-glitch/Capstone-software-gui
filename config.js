/** Machine specifications from the Phase 1 PCB team documentation. */
export const MACHINE_SPECIFICATIONS = Object.freeze({
  microcontroller: "STM32F103C8T6",
  interface: "USB-to-UART bridge",
  dataBits: 8,
  units: "millimetres",
  origin: Object.freeze({ physical: "back-left", preview: "top-left" }),
  positiveDirections: Object.freeze({ x: "right", y: "toward the front", z: "upward" }),
  motors: Object.freeze({ M1: "Z", M2: "X", M3: "Y", M4: "Y" }),
  homingOrder: Object.freeze(["Y", "X", "Z"]),
  zHomingDirection: "downward"
});

// Fixed X/Y belt-drive specifications, separate from persisted machine settings.
export const XY_MECHANICAL_SPECIFICATIONS = Object.freeze({
  beltPitchMm: 2,
  pulleyToothCount: 20,
  motorStepAngleDegrees: 1.8,
  fullStepsPerRevolution: 200,
  travelMmPerRevolution: 40
});

// Reference information only. These values are not used as operating limits.
export const UNCONFIRMED_SPECIFICATIONS = Object.freeze({
  zTravel: "Tentative: approximately 10 mm",
  pwmFrequency: "Tentative: approximately 5–10 kHz",
  maximumMovementSpeeds: "Pending",
  accelerationLimits: "Pending",
  laserFocalDistance: "Pending",
  zAxisReference: "Pending",
  serialParity: "Pending",
  serialStopBits: "Pending",
  firmwareCommandFormat: "Pending",
  firmwarePacketFormat: "Pending"
});

export const MICROSTEPPING_FACTORS = Object.freeze([1, 2, 4, 8, 16, 32, 64, 128, 256]);
export const MICROSTEPPING_PRESETS = Object.freeze({ fast: 8, balanced: 16, fine: 64, "ultra-fine": 256 });
export const AXIS_TRAVEL_SETTINGS = Object.freeze({ x: "workspaceXmm", y: "workspaceYmm", z: "travelZmm" });
export const AXES = Object.freeze(Object.keys(AXIS_TRAVEL_SETTINGS));
const DEFAULT_HOMING = Object.freeze({
  order: MACHINE_SPECIFICATIONS.homingOrder,
  referenceMm: Object.freeze({ x: 0, y: 0, z: 0 }),
  direction: Object.freeze({ x: null, y: null, z: -1 }),
  speedMmPerMinute: null
});

export const DEFAULT_MACHINE_SETTINGS = Object.freeze({
  workspaceXmm: 300,
  workspaceYmm: 300,
  travelZmm: 20,
  baudRate: 115200,
  microstepping: Object.freeze({ xy: MICROSTEPPING_PRESETS.balanced }),
  homing: DEFAULT_HOMING
});

const STORAGE_KEY = "jmo2_machine_settings_v1";

export function isValidBaudRate(value) {
  return Number.isSafeInteger(value) && value > 0;
}

export function validateMachineSettings(settings) {
  const { workspaceXmm, workspaceYmm, travelZmm = DEFAULT_MACHINE_SETTINGS.travelZmm, baudRate,
    microstepping = DEFAULT_MACHINE_SETTINGS.microstepping, homing = DEFAULT_HOMING } = settings;
  const limits = { workspaceXmm, workspaceYmm, travelZmm };
  if (!Object.values(limits).every((value) => Number.isFinite(value) && value > 0)) {
    throw new Error("Enter positive numbers for all three travel limits.");
  }
  if (!isValidBaudRate(baudRate)) {
    throw new Error("Enter a positive whole number for the requested baud rate.");
  }
  if (!MICROSTEPPING_FACTORS.includes(microstepping?.xy)) {
    throw new Error("Select a supported XY microstepping factor.");
  }
  const { order, referenceMm, direction, speedMmPerMinute } = homing ?? {};
  if (!Array.isArray(order) || order.length !== AXES.length ||
      !AXES.every((axis) => order.includes(axis.toUpperCase()))) {
    throw new Error("Select a homing order that includes X, Y and Z once each.");
  }
  const references = {};
  const directions = {};
  for (const axis of AXES) {
    const reference = referenceMm?.[axis];
    if (!Number.isFinite(reference) || reference < 0 || reference > limits[AXIS_TRAVEL_SETTINGS[axis]]) {
      throw new Error(`Enter a homing reference within the ${axis.toUpperCase()} travel limit.`);
    }
    const axisDirection = direction?.[axis];
    if (![null, -1, 1].includes(axisDirection)) throw new Error("Select a valid homing direction.");
    references[axis] = reference;
    directions[axis] = axisDirection;
  }
  if (speedMmPerMinute !== null && (!Number.isFinite(speedMmPerMinute) || speedMmPerMinute <= 0)) {
    throw new Error("Enter a positive homing speed or leave it blank.");
  }
  return Object.freeze({
    ...limits, baudRate,
    microstepping: Object.freeze({ xy: microstepping.xy }),
    homing: Object.freeze({
      order: Object.freeze([...order]),
      referenceMm: Object.freeze(references),
      direction: Object.freeze(directions),
      speedMmPerMinute
    })
  });
}

export function loadMachineSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (saved) {
      try {
        return validateMachineSettings(saved);
      } catch {
        // Recover valid Phase 2.12 settings even if new mechanical fields are corrupt.
        const { workspaceXmm, workspaceYmm, baudRate } = saved;
        return validateMachineSettings({ workspaceXmm, workspaceYmm, baudRate });
      }
    }
  } catch {
    // Fall back when storage is unavailable or contains invalid settings.
  }
  return { ...DEFAULT_MACHINE_SETTINGS };
}

export function saveMachineSettings(settings) {
  const validated = validateMachineSettings(settings);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(validated));
  return validated;
}
