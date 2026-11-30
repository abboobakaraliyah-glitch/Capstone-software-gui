/**
 * JMO2 - 2.5D Laser Engraver — browser serial connection placeholder.
 *
 * IMPORTANT: No commands are transmitted to the controller in this version.
 * A future firmware integration must specify protocol framing, acknowledgements,
 * flow control, command buffering, disconnection handling and safety behaviour.
 */

let selectedPort = null;

/** Ask the user to select a serial port, without opening it or sending data. */
export async function selectSerialPort() {
  if (typeof navigator.serial?.requestPort !== "function") {
    throw new Error("Web Serial is unavailable in this browser or page. Port inspection requires Web Serial on localhost or HTTPS.");
  }

  // Browser permission is always initiated by an explicit user action.
  selectedPort = await navigator.serial.requestPort();
  return selectedPort;
}

/** True only if a port has been selected; NOT a connected/ready indication. */
export function hasSelectedPort() {
  return selectedPort !== null;
}

/**
 * Deliberately refuse hardware transmission until the custom STM32 firmware
 * and its safety controls have been designed, implemented and validated.
 */
export function sendJobToController() {
  throw new Error("Hardware transmission is disabled pending firmware and safety validation.");
}
