# Light Lane — Web Prototype

Open `index.html` in a modern browser, or run a local development server:

```bash
cd light-lane
python -m http.server 8000
```

Then visit http://localhost:8000.

Features: image upload; grayscale quantization into cumulative raster passes; per-pass preview and coverage; material presets saved to browser localStorage; configurable reference Z and thickness-based target; prototype G-code export; simulated progress; USB port picker in supported browsers.

## Important limitations
- This is a **prototype**, not validated laser control software. USB port selection **does not transmit commands**.
- G-code assumes G21, G90, M3/M5, and S values from 0 to 1000. Firmware compatibility, motion limits, Z direction, safe travel, homing, laser interlocks, machine-specific toolpath handling and communication protocol are **not implemented**.
- Layer count is not calibrated depth. Repeated passes may cause charring, heat buildup or different-than-expected depths.
- Z target = reference focal Z + thickness + offset, assuming positive Z raises the head. Verify against actual mechanical geometry.
- Raster scanning is a simple proof of concept; real-world controllers need validated motion planning, job queueing, status acknowledgement, safe interruption and watchdog behaviour.
- Do not use the generated code on an energized laser until independently reviewed and validated with a safe, laser-disabled dry run and proper physical safety systems.
- Material presets are stored only in the current browser, not synced between users.
