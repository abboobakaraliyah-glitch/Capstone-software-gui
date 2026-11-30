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

export const DEFAULT_MACHINE_SETTINGS = Object.freeze({
  workspaceXmm: 300,
  workspaceYmm: 300,
  baudRate: 115200
});

const STORAGE_KEY = "jmo2_machine_settings_v1";

export function isValidBaudRate(value) {
  return Number.isSafeInteger(value) && value > 0;
}

export function validateMachineSettings({ workspaceXmm, workspaceYmm, baudRate }) {
  if (![workspaceXmm, workspaceYmm].every((value) => Number.isFinite(value) && value > 0)) {
    throw new Error("Enter positive numbers for both workspace dimensions.");
  }
  if (!isValidBaudRate(baudRate)) {
    throw new Error("Enter a positive whole number for the requested baud rate.");
  }
  return { workspaceXmm, workspaceYmm, baudRate };
}

export function loadMachineSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (saved) return validateMachineSettings(saved);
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
