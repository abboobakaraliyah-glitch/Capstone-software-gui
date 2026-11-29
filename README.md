# JMO2 - 2.5D Laser Engraver

Modular web prototype by Aliyah A.

A browser-based prototype for a custom STM32-controlled 2.5D laser engraver.

## Project files

```text
Project folder/
├── index.html   # Semantic website structure and user controls
├── logo.svg     # Laser engraving logo and browser favicon
├── style.css    # Dark blue / purple responsive styling
├── app.js       # UI events, material library, preview and simulation
├── gcode.js     # Grayscale pass logic, Z calculation and prototype G-code
├── serial.js    # Web Serial port selection (NO command transmission)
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

Then visit `http://localhost:8000` in Chrome or Edge. ES modules may not load
correctly if you open the HTML directly as a `file://` URL, so use a local server.

## Current features

- PNG/JPEG/WebP upload, grayscale conversion, contrast adjustment
- Cumulative depth/pass preview, up to 8 passes, individual pass coverage
- Adjustable workpiece dimensions and raster spacing
- Engraving speed, travel speed and prototype laser power controls
- Saved material profiles (thickness and focus offset) via browser localStorage
- Calculated focal Z coordinate, using an explicitly provisional convention
- Prototype G-code generation and file download
- UI-only simulation progress
- Web Serial **port selection only**, with no serial connection or transmission

## Hardware and firmware integration still required

The custom controller is an STM32F103CBTx with four TMC2209 channels according
to the supplied schematic. Before actual machine control, the PCB/firmware team
must define and verify:

1. USB CDC vs. USB-to-UART connection and any serial settings.
2. M1–M4 axis mapping, steps/mm, acceleration, travel limits and homing.
3. Firmware G-code dialect, line framing, flow control and acknowledgement.
4. Laser power signal polarity, PWM frequency, permitted S range and laser-off
   behaviour during startup, reset, motion, pause and disconnect.
5. Z-axis coordinate convention, material datum, homing and physical focus
   calibration, as well as collision-safe travel limits.
6. Safety interlocks, physical emergency stop, independent laser shutdown,
   watchdog behaviour and error recovery.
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
- The simulation progress bar is illustrative, not tied to real execution.
- Material profiles are saved only in the current browser and are not synced.
- Do not run the generated G-code on an energized laser without independent
  engineering review, calibration, laser-disabled testing and proper hardware
  safety systems.

## Recommended next step

Agree on a firmware protocol and controller capability/configuration response
before implementing serial transmission. Keep the laser hardware disabled
throughout initial communication and motion tests.
