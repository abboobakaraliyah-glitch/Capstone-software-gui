/**
 * JMO2 - 2.5D Laser Engraver — browser serial connection placeholder.
 *
 * IMPORTANT: No commands are transmitted to the controller in this version.
 * A future firmware integration must specify protocol framing, acknowledgements,
 * flow control, command buffering, disconnection handling and safety behaviour.
 */

export function serialAvailability(context = globalThis) {
  if (!context.isSecureContext) {
    return { available: false, message: "USB inspection requires HTTPS or a local server on localhost. Simulation is available." };
  }
  if (typeof context.navigator?.serial?.requestPort !== "function") {
    return { available: false, message: "Web Serial is unavailable in this browser or its current settings. Simulation is available." };
  }
  return { available: true, message: "" };
}

/** Ask the user to select a serial port, without opening it or sending data. */
export async function selectSerialPort() {
  const availability = serialAvailability();
  if (!availability.available) throw new DOMException(availability.message, "NotSupportedError");
  // Browser permission is always initiated by an explicit user action.
  return navigator.serial.requestPort();
}
