/**
 * JMO2 - 2.5D Laser Engraver — browser serial connection placeholder.
 *
 * IMPORTANT: No commands are transmitted to the controller in this version.
 * A future firmware integration must specify protocol framing, acknowledgements,
 * flow control, command buffering, disconnection handling and safety behaviour.
 */

/** Ask the user to select a serial port, without opening it or sending data. */
export async function selectSerialPort() {
  if (typeof globalThis.navigator?.serial?.requestPort !== "function") {
    throw new DOMException("Web Serial is unavailable in this browser or page. Port inspection requires Web Serial on localhost or HTTPS.", "NotSupportedError");
  }

  // Browser permission is always initiated by an explicit user action.
  return navigator.serial.requestPort();
}
