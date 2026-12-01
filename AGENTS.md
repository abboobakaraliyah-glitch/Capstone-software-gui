# JMO2 – 2.5D Laser Engraver

## Project and working rules
- Repository: `Capstone-software-gui`. Existing static website hosted on GitHub Pages.
- Preserve the JMO2 - 2.5D Laser Engraver branding, logo, horizontal header alignment and existing dark blue/purple theme.
- Inspect the current repository before editing. Extend existing functionality rather than rebuilding or duplicating it.
- Keep HTML, CSS and JavaScript separate, modular, readable, unminified and appropriately commented. Prefer existing browser-native JavaScript modules; avoid unnecessary dependencies or build tools.
- Implement only the stage explicitly requested. Explain changed files, assumptions, tests and unresolved issues. Do not commit, push, merge or deploy; the developer reviews with Live Server and publishes manually using GitHub Desktop.
- Preserve existing browser-local material profiles and storage compatibility. Do not silently migrate or discard user data.
- No physical engraver is currently available for integration testing. Default to simulation. Do not enable real motion, laser firing or command transmission until the firmware contract and safety validation are complete.

## GUI requirements
- Import PNG/JPG images; preserve existing supported formats. SVG is optional. Process images locally.
- Grayscale depth layers: white/transparent regions receive zero passes; darker pixels receive more passes. With a maximum of three passes, light, medium-dark and darkest regions receive one, two and three passes respectively. Keep maximum passes configurable; do not claim calibrated physical depth.
- Preserve design preview, pass visualization, image dimensions, raster spacing, contrast, G-code preview/export, progress and remaining-time estimates.
- Material profiles: save/select/delete profiles with thickness and configurable focus offset; retain existing saved profiles. Use metric units.
- Add machine configuration, coordinate grid, job placement and bounds validation; ensure preview and generated coordinates agree.
- Add simulated live X/Y/Z position, connection and machine states, homing, start/pause/resume/stop, fault indicators and activity log. Label simulation clearly; never display simulated status as actual hardware feedback.
- Display requested laser power as 0–100%; do not assume its final firmware encoding. Preserve prototype G-code export with clear unvalidated labeling.

## PCB team specifications (updated Phase 1, pages 2–5)
| Parameter | Specification / status |
|---|---|
| MCU | STM32F103C8T6, 64 KB flash, 20 KB SRAM, Cortex-M3 up to 72 MHz |
| Interface | USB-to-UART bridge |
| Baud rate | Adjustable; initial target 115200 |
| Data bits | 8 |
| Parity, stop bits | Not specified; any simulation defaults must be explicitly labeled |
| X/Y working area | Initially 300 x 300 mm; adjustable |
| Z travel | Tentative approximately 10 mm; not a validated limit |
| Motors | M1=Z, M2=X, M3/M4=Y |
| XY origin | Back-left corner; top-left in top-down preview |
| Positive axes | X right, Y toward front/user, Z upwards |
| Homing | Y, X, Z; Z homes downwards |
| Motor calibration | Firmware converts distances/positions in mm into steps/microsteps; GUI does not calculate motor pulses |
| Laser | 450 nm, 4 W optical output, 20 W electrical input |
| PWM | Full off to full on; tentative frequency 5–10 kHz |
| Door interlock | Physically cuts laser power when door opens |
| Speed/acceleration limits | Unknown; require testing |

Do not treat adjustable GUI configuration as authorization to exceed actual machine limits. The controller must enforce calibrated limits independently.

## Z-axis focusing
The existing prototype uses a configurable reference Z plus material thickness and focus offset. This is not a validated machine-coordinate formula. The tentative 10 mm Z travel is not the optical focal distance. Obtain the actual Z home reference, laser working distance, material reference plane, usable travel, offset convention and permitted between-pass movement before enabling real focus moves. Show uncalibrated results as estimates only; do not issue Z commands based on them.

## Communication architecture
Keep semantic GUI operations independent from wire encoding and transport. Suggested modules (reuse existing equivalents):
- `app.js`: UI, application state and orchestration.
- `gcode.js`: image processing and prototype toolpath generation.
- `config.js`: centralized configuration and validation.
- `protocol.js`: semantic commands and response parsing; replaceable codec.
- `serial.js`: transport lifecycle, connection state and byte I/O abstraction.
- `simulator.js`: mock controller implementing the same semantic interface, without physical I/O.

The PCB team expects G-code compatibility where practical, potentially raw binary packets for higher throughput and custom raster commands. Final command IDs, framing, encoding, acknowledgements, flow control and error reporting are pending. Do not invent a production protocol. Investigate Klipper UART communication as a reference only, not an adopted protocol.

### Provisional command examples (Phase 1 pages 1 and 3)
| Semantic operation | Example text only | Example response only |
|---|---|---|
| Connect/handshake | HELLO | READY |
| Read configuration | GET_CONFIG | CONFIG ... |
| Home | HOME ALL | HOMED |
| Focus | SET_Z 12.5 / MOVE Z 15.0 | Z_OK / OK |
| Engraving speed | SET_SPEED 800 | ACK / OK |
| Travel speed | SET_TRAVEL_SPEED 2000 | OK |
| Z speed | SET_Z_SPEED 300 | OK |
| Laser power | SET_POWER 40 / SET_POWER 50 | ACK / OK |
| Upload job | Command stream | ACK / ERROR |
| Start | START | RUNNING |
| Pause | PAUSE | PAUSED |
| Resume | RESUME | RUNNING |
| Cancel | STOP | STOPPED |
| Status | STATUS / GET_STATUS | Position, progress, faults / STATUS ... |
| Emergency stop | Exact command pending | Exact response pending |

These tables conflict in places and are illustrative, not a wire contract. Use mock semantic operations for development. Example speeds and positions are not validated safe settings. Receipt acknowledgement is not necessarily execution completion. Final firmware protocol must define queue capacity, backpressure, ordering, completion, timeouts and fault handling. Do not blindly retry motion commands or automatically resume after reconnect.

## Safety and state handling
- Simulation must not transmit hardware commands. Keep real hardware control disabled until explicitly authorized after validation.
- Pause/cancel must ultimately stop new command streaming AND safely handle already buffered instructions; firmware must disable laser output. Exact pause/resume/cancel behavior remains pending.
- PCB team intends a dedicated emergency-stop command to disable motors and laser immediately. A GUI command is supplementary, not a substitute for independent physical emergency stop and interlock protection. Confirm safe mechanical behavior, including Z-axis holding, with hardware team.
- Firmware must enforce interlock, travel limits, safe startup, communication-loss handling and fault shutdown independently of the browser. No automatic laser restart on reconnect, reset or interlock closure.
- Distinguish disconnected, connected, unhomed, homing, idle, running, paused, stopped, complete and fault states as appropriate. Treat unknown/stale hardware status as unknown, not safe/ready. Do not claim hardware safety from simulated tests.

## Browser and hosting requirements
- Preserve static GitHub Pages hosting and local Live Server development.
- Support Chrome/Edge and Firefox on Linux for non-hardware functionality. Firefox desktop 151+ supports Web Serial, including on Linux. Use runtime feature detection and display a clear message when Web Serial is unavailable. [Mozilla Web Serial announcement](https://hacks.mozilla.org/2026/05/web-serial-support-in-firefox/)
- Verify Firefox/Linux device communication during future hardware integration. A local serial bridge is a possible future approach and requires explicit approval, as does adding a backend or exposing a local serial service.

## Proposed Phase 2 roadmap (not permission to implement all stages)
1. Establish project instructions and inspect existing files.
2. Centralize machine configuration and adjustable X/Y limits.
3. Align preview, coordinates, placement and bounds validation.
4. Update material settings and uncalibrated Z-focus handling.
5. Separate semantic protocol, codec and transport interfaces.
6. Implement mock controller with no physical I/O.
7. Implement simulated homing and job controls.
8. Add simulated position tracking and ETA.
9. Add simulated fault/safety state reporting and state-transition tests.
10. Investigate Firefox/Linux transport options.
11. Test simulated integration and document results.
12. Later: integrate confirmed firmware protocol, then perform supervised physical testing and calibration.

## Outstanding confirmations
Final command list and packet structure; serial parity/stop bits; acknowledgement semantics; queue size and flow control; status schema and fault codes; homing switches, speeds and timeouts; exact Z travel and focus geometry; feed/acceleration limits; PWM frequency and encoding; pause/cancel/resume and emergency-stop semantics; connection-loss behavior; interlock reporting/reset; between-pass Z movement; raster strategy and depth calibration. Do not silently fill these gaps.

## Testing and acceptance
For each requested change, check syntax and run relevant available tests. Verify local preview in a browser where possible; otherwise provide manual Live Server test steps and state what was not tested. Test boundary values, invalid inputs, material persistence, transparent/white pixels, coordinate orientation, simulation state transitions and unsupported serial environments as relevant. Keep actual hardware tests separate and pending. Report changes and test limitations before the developer commits.

## Source and status
See [docs/mechanical-calibration.md](docs/mechanical-calibration.md) for fixed X/Y mechanical specifications and theoretical calculations for future calibration.

Phase 2.13 adds persistent simulation travel limits, shared XY microstepping, provisional presets and configurable homing order and references. The simulator uses continuous millimetre-based motion. Homing direction and optional speed are saved as future hardware references. The GUI and simulator controller block configuration changes during homing and running or paused jobs. Require rehoming when travel limits, microstepping, homing order or home coordinates change. Keep powered hardware integration pending the firmware contract and physical calibration.

Primary hardware reference: updated `Phase 1_ Website development.pdf`, six pages, provided by the project team. The architecture and roadmap above are proposed software design decisions, not finalized firmware specifications. If new team documentation conflicts with this file, flag the conflict and ask for clarification before implementing affected hardware behavior.
