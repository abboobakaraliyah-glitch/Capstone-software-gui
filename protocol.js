/**
 * Internal commands use { operation, payload }. Responses use
 * { operation, ok: true, data } or { operation, ok: false, code, message }.
 * These names and objects are JavaScript API details, independent of firmware.
 */
import { isValidBaudRate, validateMachineSettings } from "./config.js";

const positive = (value) => Number.isFinite(value) && value > 0;
export const JOG_DISTANCES_MM = Object.freeze([0.1, 1, 5, 10]);
export const PLAYBACK_MULTIPLIERS = Object.freeze([1, 5, 10, 50, 100]);
export const SIMULATION_FAULT_INPUTS = Object.freeze([
  "interlock-open", "limit-x", "limit-y", "limit-z", "controller-error", "communication-loss"
]);

const operationPayloads = {
  connect: { baudRate: isValidBaudRate },
  disconnect: {},
  getConfiguration: {},
  setConfiguration: { settings: isRecord },
  home: {},
  jog: {
    axis: (value) => ["x", "y", "z"].includes(value),
    direction: (value) => value === -1 || value === 1,
    distanceMm: (value) => JOG_DISTANCES_MM.includes(value)
  },
  setPlaybackSpeed: { multiplier: (value) => PLAYBACK_MULTIPLIERS.includes(value) },
  requestZPosition: { zMm: Number.isFinite },
  setLaserPower: { percent: (value) => Number.isFinite(value) && value >= 0 && value <= 100 },
  setEngravingSpeed: { mmPerMinute: positive },
  setTravelSpeed: { mmPerMinute: positive },
  prepareJob: { jobId: (value) => typeof value === "string" && value.trim().length > 0 },
  startJob: {},
  pauseJob: {},
  resumeJob: {},
  stopJob: {},
  emergencyStop: {},
  recoverEmergencyStop: {},
  recoverFaults: {},
  setSimulationFault: {
    code: (value) => SIMULATION_FAULT_INPUTS.includes(value),
    active: (value) => typeof value === "boolean"
  },
  getStatus: {}
};

function isRecord(value) {
  if (value === null || typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === null || Object.getPrototypeOf(prototype) === null;
}

/** Validate semantic arguments only. Physical limits and execution are controller concerns. */
export function validateCommand(command) {
  const operation = typeof command?.operation === "string" ? command.operation : null;
  if (!isRecord(command) || !operation || !Object.hasOwn(operationPayloads, operation)) {
    return { operation, ok: false, code: "invalid-operation", message: "Unknown controller operation." };
  }

  const payload = Object.hasOwn(command, "payload") ? command.payload : {};
  const fields = operationPayloads[operation];
  const keys = Object.keys(fields);
  if (!isRecord(payload) || Reflect.ownKeys(payload).length !== keys.length ||
      keys.some((key) => !Object.hasOwn(payload, key) || !fields[key](payload[key]))) {
    return { operation, ok: false, code: "invalid-payload", message: `Invalid payload for ${operation}.` };
  }
  try {
    const data = operation === "setConfiguration"
      ? { settings: validateMachineSettings(payload.settings) }
      : { ...payload };
    return { operation, ok: true, data };
  } catch (error) {
    return { operation, ok: false, code: "invalid-configuration", message: error.message };
  }
}

// A future codec can translate semantic objects to/from transport bytes for
// either text or binary firmware. There is currently no agreed wire format.
export function encodeCommand() {
  throw new Error("Firmware command encoding is not implemented.");
}

export function decodeResponse() {
  throw new Error("Firmware response decoding is not implemented.");
}
