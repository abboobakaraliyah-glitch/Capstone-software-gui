# JMO2 - 2.5D Laser Engraver

Modular web prototype by Aliyah A.

A browser-based prototype for a 2.5D laser engraver with an STM32F103C8T6
controller and a USB-to-UART bridge.

## Project files

```text
Project folder/
├── index.html   # Semantic website structure and user controls
├── logo.svg     # Laser engraving logo and browser favicon
├── style.css    # Dark blue / purple responsive styling
├── app.js       # UI events, material library, preview and simulation
├── config.js    # Machine specifications, defaults, validation and storage
├── workspace.js # Job bounds and metric workspace rendering
├── gcode.js     # Grayscale pass logic, Z calculation and prototype G-code
├── controller.js # Async controller interface, local status and USB inspection
├── protocol.js  # Semantic validation and unavailable firmware codec
├── simulator.js # Virtual machine state, homing and timed raster execution
├── raster.js    # Shared sample centres and pass traversal
├── serial.js    # Web Serial feature detection and port selection
└── README.md    # Setup, module guide and integration notes
```

All source files are human-readable and commented. No bundler, Node packages,
Python packages or minified code are required.

## Run in VS Code

1. Open the project folder in VS Code.
2. Install the **Live Server** extension (optional but convenient).
3. Right-click `index.html` and choose **Open with Live Server**.
4. The browser opens a local URL such as `http://127.0.0.1:5500`.

Alternatively, from the folder run:

```bash
python -m http.server 8000
```

Then visit `http://localhost:8000` in Chrome, Edge or Firefox. ES modules may not load
correctly if you open the HTML directly as a `file://` URL, so use a local server.

## Current features

- PNG/JPEG/WebP upload, grayscale conversion, contrast adjustment
- Cumulative depth/pass preview, up to 8 passes, individual pass coverage
- Adjustable workpiece dimensions and raster spacing
- Metric workspace preview with editable X/Y job placement, centring and reset
- Browser-local Machine Settings for the software X/Y workspace and requested baud rate
- Engraving speed, travel speed and requested laser power (0–100%)
- Saved material profiles (thickness and focus offset) via browser localStorage
- Calculated focal Z coordinate, using an explicitly provisional convention
- Read-only prototype G-code preview with line count, copy and download
- Browser-only simulated homing, position, job progress and controls
- Web Serial **port selection only**, with no serial connection or transmission

## Grayscale and engraving passes

Raster sampling uses nearest-neighbour selection so neighbouring dark pixels
do not bleed into sampled white or transparent background. Fine details may
be skipped when reducing an image to a coarse raster. The selected samples
are composited over white before grayscale conversion, so partial transparency
lightens a sample and fully transparent pixels become white regardless of
their underlying RGB.

Pure white stays white and receives zero passes at every contrast setting.
Contrast below 100% compresses other tones toward mid-gray, and contrast above
100% expands them away from mid-gray, clipping to black or white as needed.
At 100%, black receives the configured maximum. Pass count is the adjusted
darkness fraction times the maximum passes, rounded up. A pixel assigned
three passes appears in passes 1, 2, and 3. The previews, coverage percentages,
and prototype export use the same processed raster. Pass counts represent
repetitions and physical engraving depth requires calibration.

## Machine settings

The default software workspace is 300 × 300 mm, and the default requested
baud rate is 115200. Use **Save settings** to apply values and **Restore defaults**
to reset them. The workspace filters job dimensions in the GUI and export
workflow. The physical travel limits still require verification. The baud rate
is stored for future integration. The current serial feature only selects a
port, using runtime Web Serial feature detection.

Job X and Y are measured from the back-left of the machine, shown as the
top-left of the preview. Positive X points right and positive Y points toward
the front. A job may touch the workspace edges. Jobs that extend past an edge
block simulation and export. Prototype XY moves use the same placement and
target raster sample centres.

## Requested power, focus and prototype export

Requested laser power defaults to 50%, equivalent to the previous prototype
setting of S500. Export converts the percentage to a provisional integer
S value by multiplying by 10 and rounding. This is an unverified encoding.
Measured optical output and firmware PWM duty cycle require calibration.
At 0% the export contains no laser-on or engraving motion instructions.

The unverified focus estimate adds the assumed bed reference Z, material
thickness, and signed focus offset, all in millimetres. Profiles continue
to store thickness and offset under the existing browser storage key.
Reference Z is an assumed coordinate, while optical focal distance is the
physical gap from the optics to the surface. The approximately 10 mm Z
travel is tentative. The estimate is displayed without clamping and appears
only as a comment in the prototype export. Focus calibration is pending.

Generate prototype G-code to view the total line count and the first 1,000
lines in a scrollable preview. Copy and Download use the complete generated
file. Copy requires clipboard access on a secure page such as HTTPS or
localhost. Download remains available if clipboard access is denied.
Editing job settings clears the preview and requires regeneration.

## Controller interface

`app.js` renders the GUI and subscribes to controller status. The USB button
calls `inspectPort()` on the controller. `serial.js` handles browser feature
detection and the port picker. Selecting a port changes browser-local status
to `port-selected`. It leaves the controller disconnected. The saved requested
baud rate (115200 by default) is kept in `config.js` and is unused by the picker.

`controller.js` exposes async `execute({ operation, payload })` and
`subscribeStatus(listener)`. The latter returns an unsubscribe function.
Operations resolve to `{ operation, ok: true, data }` or
`{ operation, ok: false, code, message }`. `getStatus` returns the current
local snapshot. `disconnect` clears local selection. Other controller
operations return `unsupported` after payload validation.

| Operation | Internal payload |
|---|---|
| `connect` | `{ baudRate }` requested positive integer |
| `disconnect`, `getConfiguration`, `getStatus`, `home` | Empty or omitted |
| `requestZPosition` | `{ zMm }` finite coordinate |
| `setLaserPower` | `{ percent }` from 0 to 100 |
| `setEngravingSpeed`, `setTravelSpeed` | `{ mmPerMinute }` finite and positive |
| `prepareJob` | `{ jobId }` non-empty reference to an application job |
| `startJob`, `pauseJob`, `resumeJob`, `stopJob`, `emergencyStop` | Empty or omitted |

Status snapshots include connection, operating and homing states, XYZ in
millimetres, progress and requested power percentages, laser enable, faults,
interlock and emergency stop. These physical fields are all `null` in
inspect-only mode. Confirmed false, zero, and an empty fault list are distinct
from unknown values.

`protocol.js` checks the shape of internal operations and payloads. Its wire
encoding and decoding entry points throw until the firmware contract is agreed.
The simulator implements the same async interface and status subscription.
After firmware and safety validation, a physical controller can call a text or
binary codec and a separately implemented byte transport. Prototype G-code
compatibility with firmware still requires confirmation.

## Browser simulation

Use **Connect simulator**, **Home simulator**, then **Simulate job**. The USB
inspection button is independent. The simulator snapshots the workspace on
connection and the processed raster when preparing a job. Saving changed
machine settings disconnects the simulator so the next connection can use them.

The simulator starts disconnected, connects idle, and homes Y, X, then Z
before becoming ready. Virtual home is (0,0,0). An explicit virtual Z
request can use the simulator-only 0–20 mm range after homing. The focus
estimate never supplies virtual or physical Z positions.

From ready, a prepared job can run, pause, resume, stop, or complete. Stopped
and completed sessions can prepare a new job. Disconnect cancels pending
work. Virtual emergency stop and faults cancel work and require a disconnect
and reconnect before homing again. The simulated interlock can be exercised
through the simulator's test input. Closing it never restarts a job.

Simulation and prototype export traverse the same pass cells and sample
centres. The simulator lazily processes timed travel and engraving segments in
bounded batches. Progress counts completed pixel-pass operations. Speed
settings affect travel and engraving time. The model uses constant speed and
a virtual dwell at the first sample of a run. Blank and zero-power jobs
complete immediately with the virtual laser off. Browser scheduling, dwell
and motion estimates are illustrative and require no hardware.

## Hardware and firmware integration still required

The USB-to-UART interface uses 8 data bits. Before actual machine control,
the PCB/firmware team must define and verify:

1. Supported baud rates, serial parity and stop bits.
2. Motor calibration, maximum speeds, acceleration, physical travel limits and homing details.
3. Supported command set and G-code compatibility, identifiers, framing,
   encoding, checksums, buffering, flow control, acknowledgement versus
   completion, status and fault reporting, and timeout handling.
4. Laser power signal polarity, PWM frequency, permitted S range and laser-off
   behaviour during startup, reset, motion, pause and disconnect.
5. Z-axis coordinate convention, material datum, homing and physical focus
   calibration, as well as collision-safe travel limits.
6. Safety interlocks, physical emergency stop, independent laser shutdown,
   watchdog behaviour, communication-loss handling, and pause/resume/stop
   semantics.
7. Real progress reporting and accurate remaining-time calculation.

## Important safety limitations

**This is a design and UI prototype, not production laser-control software.**

- The website **does not transmit commands to hardware**.
- G-code export is illustrative. It uses `G21`, `G90`, `G0`, `G1`, `M3`, `M5`
  and an unverified S range of 0–1000. Your firmware may require a different
  dialect and different laser timing or motion semantics.
- Z is **not moved** by the generated toolpath. A proposed target Z is written
  as a comment only; it is not a validated motion command.
- Multiple engraving passes do not map directly to a known physical depth.
- Raster generation does not implement verified laser timing, overscan,
  acceleration, material thermal limits, soft limits or collision avoidance.
- Simulation reports virtual position and progress. Physical telemetry remains unavailable.
- Material profiles are saved only in the current browser and are not synced.
- Do not run the generated G-code on an energized laser without independent
  engineering review, calibration, laser-disabled testing and proper hardware
  safety systems.

## Recommended next step

Agree on a firmware protocol and controller capability/configuration response
before implementing serial transmission. Keep the laser hardware disabled
throughout initial communication and motion tests.
