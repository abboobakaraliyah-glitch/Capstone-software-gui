import { validateCommand } from "./protocol.js";
import { selectSerialPort } from "./serial.js";

/**
 * @typedef {object} ControllerStatus
 * @property {"disconnected"|"port-selected"|"connected"} connection
 * @property {string|null} machineState Operating state, such as idle or running.
 * @property {boolean|null} homed
 * @property {{x: number|null, y: number|null, z: number|null}} positionMm
 * @property {number|null} jobProgressPercent
 * @property {number|null} requestedLaserPowerPercent
 * @property {boolean|null} laserEnabled
 * @property {Array<{code: string, message: string}>|null} faults
 * @property {boolean|null} interlockClosed
 * @property {boolean|null} emergencyStopActive
 */

/**
 * Browser-local status. A future controller may publish verified connection
 * and telemetry values through the same status event. null means unknown,
 * including for booleans and each position. An empty fault list would mean
 * confirmed no faults; null means fault information is unavailable.
 * @returns {ControllerStatus}
 */
function createStatus(connection = "disconnected") {
  return Object.freeze({
    connection, // disconnected | port-selected | connected (future verified connection)
    machineState: null,
    homed: null,
    positionMm: Object.freeze({ x: null, y: null, z: null }),
    jobProgressPercent: null,
    requestedLaserPowerPercent: null,
    laserEnabled: null,
    faults: null,
    interlockClosed: null,
    emergencyStopActive: null
  });
}

const success = (operation, data) => ({ operation, ok: true, data });
const failure = (operation, code, message) => ({ operation, ok: false, code, message });

/** Create a controller with inspect-only USB access. The picker can be injected for tests. */
export function createUsbController({ pickPort = selectSerialPort } = {}) {
  const events = new EventTarget();
  let status = createStatus();
  let selecting = false;

  function setConnection(connection) {
    if (status.connection === connection) return;
    status = createStatus(connection);
    events.dispatchEvent(new CustomEvent("status", { detail: status }));
  }

  return {
    /**
     * Common async controller interface. See protocol.js for semantic operations.
     * getStatus returns cached local information; disconnect only clears selection.
     */
    async execute(command) {
      const validated = validateCommand(command);
      if (!validated.ok) return validated;
      const { operation } = validated;
      if (operation === "getStatus") return success(operation, status);
      if (operation === "disconnect") {
        if (selecting) return failure(operation, "busy", "USB port selection is in progress.");
        setConnection("disconnected");
        return success(operation, status);
      }
      return failure(operation, "unsupported", "Physical controller operations are not implemented.");
    },

    /** Subscribe to immutable status snapshots. Returns an unsubscribe function. */
    subscribeStatus(listener) {
      const onStatus = (event) => listener(event.detail);
      events.addEventListener("status", onStatus);
      return () => events.removeEventListener("status", onStatus);
    },

    /** Browser inspection action only, separate from the common connect operation. */
    async inspectPort() {
      const operation = "inspectPort";
      if (selecting) return failure(operation, "busy", "USB port selection is already in progress.");
      selecting = true;
      try {
        await pickPort();
        setConnection("port-selected");
        return success(operation, status);
      } catch (error) {
        if (error?.name === "NotFoundError" || error?.name === "AbortError") {
          return failure(operation, "cancelled", "USB port selection was cancelled.");
        }
        if (error?.name === "SecurityError" || error?.name === "NotAllowedError") {
          return failure(operation, "permission-denied", "USB inspection was denied or blocked by browser policy. Simulation is available.");
        }
        return failure(operation, error?.name === "NotSupportedError" ? "unsupported" : "port-selection-failed",
          error?.message || "Unable to select a USB port.");
      } finally {
        selecting = false;
      }
    }
  };
}
