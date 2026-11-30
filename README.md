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
├── tests/       # Browser-run simulator and application regression tests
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
- Browser-only machine operations with homing, XYZ jogging, job playback and explicit emergency-stop recovery
- Live virtual XYZ, laser state, workspace crosshair, optional engraving trail and simulation timing
- Simulated safety status, fault testing, latched recovery and bounded event history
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
Edits affect the next job. A running or paused simulation keeps the prepared
raster, settings and timing until it finishes or is interrupted.

## Controller interface

`app.js` renders the GUI and subscribes to controller status. The USB button
calls `inspectPort()` on the controller. `serial.js` handles browser feature
detection and the port picker. Selecting a port changes browser-local status
to `port-selected`. It leaves the controller disconnected. The saved requested
baud rate (115200 by default) is kept in `config.js` and is unused by the picker.

USB inspection requires a secure context such as HTTPS or loopback Live Server
and a browser that exposes `navigator.serial.requestPort`. The USB button
explains when inspection is unavailable. Cancelled selection, permission or
policy rejection, and picker errors are reported beside the button. Simulation
works independently of the USB picker. Firefox added desktop Web Serial in
version 151 and may prompt for site permission before showing a port picker.
Managed Firefox installations can restrict the feature through enterprise policy.
[Mozilla Web Serial announcement](https://hacks.mozilla.org/2026/05/web-serial-support-in-firefox/)

For future Linux integration, confirm that the operating system exposes the
specific USB-to-UART adapter as a serial device and that the browser process
can access it. Device-node access varies by distribution and packaging. A group
such as `dialout` is one configuration to check. The adapter and Linux permissions
remain unverified for JMO2. [Arduino Linux serial permissions](https://docs.arduino.cc/software/ide-v2/tutorials/getting-started/ide-v2-uploading-a-sketch/)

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
| `jog` | `{ axis, direction, distanceMm }` with lowercase `x`, `y` or `z`, direction ±1, and 0.1, 1, 5 or 10 mm |
| `setPlaybackSpeed` | `{ multiplier }` of 1, 5, 10, 50 or 100 |
| `setLaserPower` | `{ percent }` from 0 to 100 |
| `setEngravingSpeed`, `setTravelSpeed` | `{ mmPerMinute }` finite and positive |
| `prepareJob` | `{ jobId }` non-empty reference to an application job |
| `startJob`, `pauseJob`, `resumeJob`, `stopJob`, `emergencyStop`, `recoverEmergencyStop` | Empty or omitted |
| `recoverFaults` | Empty or omitted |
| `setSimulationFault` | `{ code, active }` with a simulator-only input code and a boolean |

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

Use **Connect simulator** and **Home simulator** in the simulation-only machine
operation panel. Homing follows Y, X, then Z and establishes virtual position
(0,0,0). Load a raster that fits the workspace and choose **Start simulated job**.
The simulator snapshots the workspace on connection and the raster at job
preparation. Saving changed machine settings disconnects the simulator so the
next connection can use them.

After homing, select 0.1, 1, 5 or 10 mm and use the ± buttons to jog.
Positive X moves right, positive Y moves toward the front, and positive
Z moves up. XY limits come from the connected simulator's workspace and
virtual Z spans 0–20 mm. A move outside these limits is rejected and leaves
position unchanged. Jogging keeps the virtual laser off. The focus estimate
has no effect on virtual positioning.

Pause is available while running. Resume continues a paused job from its last
simulated position and progress. Stop cancels a running or paused job, and
starting again prepares a fresh run. Homing and jogging are disabled while a
job is running or paused. Disconnect cancels pending work and clears homing.
The simulator publishes operation availability and validates commands at
execution time. The activity log records transitions, jogs and errors.

Simulation and prototype export traverse the same pass cells and sample
centres. The simulator lazily processes timed travel and engraving segments in
bounded batches. Progress counts completed pixel-pass operations. The
simulation-only playback selector defaults to 1× and also offers 5×, 10×, 50×
and 100×. The selected multiplier applies for the whole run and the selector
is disabled during execution and pause. It scales elapsed simulation time
while preserving requested speeds, power, geometry, passes and prototype
G-code. The model uses constant speed and a virtual dwell at the first sample
of a run. Blank and zero-power jobs
complete immediately with the virtual laser off. Browser scheduling, dwell
and motion estimates are illustrative and require no hardware.

### Live position and simulated timing

The workspace crosshair follows the controller's reported XY throughout travel,
engraving and jogging. It is blue with the virtual laser off and red with it on.
The panel shows X, Y and Z in millimetres, the virtual laser state, and machine
state with progress. Disconnecting hides the crosshair and clears the trail.

**Show engraving trail** displays completed laser-on segments and dwell points.
Travel contributes no trail. The trail stays available after stop or completion
and resets when the next job is prepared. It is a separate canvas overlay
showing simulated operations, with no physical depth calibration.

The 1× duration includes travel, engraving and the modelled dwell at the start
of each contiguous engraving run. Before starting, the estimate uses the current
job settings and known XY. When XY is unavailable, the estimate excludes initial
travel and the panel identifies that omission. At start, the simulator calculates
timing from the prepared raster and actual virtual starting position. Elapsed
simulation time is modelled time consumed at the current multiplier, with paused
wall-clock time excluded. The remaining time is shown at 1× and at the selected
multiplier, reaches zero on completion, and is unavailable after a stop or fault.
Actual browser playback can lag the model at high speed. Physical acceleration
and firmware processing delays are outside the model.

### Simulated safety and recovery

The **Machine safety · Simulation only** panel shows connection, enclosure door,
virtual emergency stop, independent X/Y/Z limit switches, homing, virtual laser,
operation permission and active fault latches. Disconnected or lost communication
shows unknown live feedback. A previously recorded fault latch stays visible.
Expected switch activations during Y/X/Z homing, normal workspace boundaries and
software bounds rejections are distinct from unexpected switch faults.

Open **Simulation fault testing** to operate the virtual door, trigger or clear
each axis limit or a controller error, and lose or restore simulator communication.
**Virtual emergency stop** remains in the normal machine operation panel.
Each interrupting fault disables the virtual laser inside the simulator, cancels
pending motion, and discards the interrupted job. Progress, elapsed time and the
completed trail freeze, and the active ETA is removed. Loss of communication
hides the crosshair and marks XYZ and laser feedback unknown while retaining
the completed trail.

1. Reconnect or restore communication if needed.
2. Close the virtual door and clear any triggered limit or controller error.
3. Choose **Recover simulator**. This acknowledges the cleared faults and
   releases the virtual emergency-stop latch if present. Latches survive
   disconnect and reconnect within the page session.
4. Choose **Home simulator** before jogging or starting a new job. Resume
   applies only to an ordinary pause.

The simulator validates restrictions even for commands issued outside the UI.
Fault records contain an internal code, category, description, severity,
timestamp, state and recovery instruction. The most recent 60 safety events
are available in **Simulated fault history** for the current page session.
The history includes interruption, input clearance, recovery attempts and
results, and homing after recovery.

## Simulation verification

Open `tests/phase-2.9.html` with Live Server to run the controller and application
tests for Phases 2.9 through 2.12. The page lists every result and a group count.
Use a temporary browser profile or a dedicated local port for testing. Settings
and material persistence checks temporarily write test data and restore the two
storage keys afterward. For a manual check
in `index.html`:

1. Connect, home and verify the virtual position is (0,0,0). Try each jog
   distance and all six directions. Try a negative jog at zero and check the
   activity log for the rejection.
2. Import a PNG or JPG with dark marks, generate prototype G-code, and cycle
   through the playback speeds. Confirm the generated preview stays intact.
3. Start at 1×, pause, resume and stop. Confirm home and jog are disabled
   during playback and pause. Restart the same raster at 100× and watch progress.
4. Press **Virtual emergency stop** during homing or a longer job. Disconnect,
   reconnect and confirm the latch remains. Choose **Recover simulator**, home,
   then start a fresh run. Confirm the USB status still shows disconnected.
5. Enable **Show engraving trail** and watch the crosshair during travel and
   engraving. Pause and check that position, trail, progress and timing freeze.
   Resume to completion and confirm that the trail remains visible and the
   remaining times show zero. Repeat with a non-square workspace or at 100×.
6. During a long job at 100×, open the virtual door and trigger an axis limit.
   Confirm the laser reports off, the trail and progress freeze, and the ETA
   disappears. Close the door and verify recovery is still disabled until the
   axis limit is cleared. Recover, home and start a fresh job.
7. During another job, simulate communication loss. Confirm the crosshair
   disappears, live telemetry becomes unknown and fault history records the
   interruption. Restore communication, verify the latch still blocks motion,
   then recover and home again.

### Phase 2.12 coverage

The integration suite adds native Canvas PNG, JPEG and WebP encoding and decode,
transparency and raster limits, workspace and material persistence, a complete
simulated job, clipboard error handling, full export payload checks, responsive
layout, and a maximum raster workload. It continues to run the prior safety
matrix of seven fault scenarios at each of the five playback speeds.

The suite uses native Canvas, image decoding, Blob URLs, localStorage, layout
and browser timers. File input events are generated by the test. USB picker
outcomes, clipboard permission outcomes, and blocked storage writes use mocks.
The download payload test reads the actual Blob generated by the app.
All 13 groups passed in headless Chrome 157.0.8103.79 and Edge 158.0.4370.45
on Windows 11 26H2, served over loopback HTTP under `/Capstone-software-gui/`.
Native checks in both browsers also verified the full download on disk, Tab
navigation with visible focus, and machine and material persistence after a
browser restart. Simulation remained available with the Web Serial API disabled.
Firefox desktop and Linux were unavailable for this verification.
Use a manual session for the native clipboard permission UI and an available
USB-to-UART device for inspect-only picker acceptance and cancellation.

The maximum-workload check uses a 3000 × 2000 PNG, a 650 × 420 mm workspace,
0.1 mm requested spacing, 8 passes and 100× playback with the trail enabled.
It checks the 400 × 400 raster cap, all 1,280,000 pixel-pass operations in the
export and repeated interruption. Image decoding and generating a full export
can briefly occupy the main thread. Simulator batches, the trail bitmap and
history have fixed bounds. On the test machine, upload to raster took about
140–143 ms, export generation took 303–312 ms and the synchronous pause handler
took at most 1 ms between batches. These are sample observations rather than
performance guarantees.

### GitHub Pages verification after publishing

After manually publishing, open the repository's Pages URL in a fresh tab on
HTTPS. Check that the logo, workspace grid and simulation panel load from the
repository path and that browser developer tools report no missing assets.
Open `tests/phase-2.9.html` under the same path to rerun the suite. Run a small
simulated job and compare a copied export with the downloaded file. Reload to
verify that settings and profiles persist for that Pages origin. Settings saved
on Live Server belong to the local origin.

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
- Browser safety indicators are supplementary. The physical emergency stop and
  enclosure interlock must independently inhibit the laser. Firmware must
  enforce motion limits, safe shutdown and communication-loss handling, even
  without the browser. Physical limit switch behaviour, interlock wiring and
  firmware fault handling require hardware validation.
- Material profiles are saved only in the current browser and are not synced.
- Do not run the generated G-code on an energized laser without independent
  engineering review, calibration, laser-disabled testing and proper hardware
  safety systems.

## Recommended next step

Agree on a firmware protocol and controller capability/configuration response
before implementing serial transmission. Keep the laser hardware disabled
throughout initial communication and motion tests.
