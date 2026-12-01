# Mechanical calibration reference

## Fixed X/Y belt-drive specifications

| Specification | Value |
| --- | ---: |
| GT2 belt pitch | 2 mm |
| Pulley tooth count | 20 |
| Motor full-step angle | 1.8° |
| Full steps per revolution | 200 |
| Linear travel per revolution | 40 mm |

These values assume one pulley revolution per motor revolution. The Z axis requires its own drive geometry and calibration.

## Formulas

- Full steps per revolution = 360° ÷ 1.8° = 200.
- Travel per revolution = 2 mm per tooth × 20 teeth = 40 mm.
- Commanded steps per revolution = 200 × commanded microsteps per full step.
- Commanded steps per millimetre = commanded steps per revolution ÷ 40 mm.
- Theoretical resolution = 1 ÷ commanded steps per millimetre, in mm per STEP pulse.
- STEP frequency in Hz = axis feed in mm/min ÷ 60 × commanded steps per millimetre. For coordinated motion, use the velocity component for the axis being evaluated.

| Commanded microstepping | Steps/rev | Steps/mm | Theoretical mm/step | STEP Hz at 800 mm/min | STEP Hz at 2000 mm/min |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1× | 200 | 5 | 0.2 | 66.67 | 166.67 |
| 2× | 400 | 10 | 0.1 | 133.33 | 333.33 |
| 4× | 800 | 20 | 0.05 | 266.67 | 666.67 |
| 8× | 1600 | 40 | 0.025 | 533.33 | 1333.33 |
| 16× | 3200 | 80 | 0.0125 | 1066.67 | 2666.67 |
| 32× | 6400 | 160 | 0.00625 | 2133.33 | 5333.33 |
| 64× | 12800 | 320 | 0.003125 | 4266.67 | 10666.67 |
| 128× | 25600 | 640 | 0.0015625 | 8533.33 | 21333.33 |
| 256× | 51200 | 1280 | 0.00078125 | 17066.67 | 42666.67 |

At 16×, engraving at 800 mm/min requires 800 ÷ 60 × 80 ≈ 1066.67 Hz. Travel at 2000 mm/min requires 2000 ÷ 60 × 80 ≈ 2666.67 Hz. These example speeds are for calculation only.

## Commanded microstepping and driver interpolation

The commanded setting defines how far the controller intends the axis to move for each external STEP pulse. With TMC2209 MicroPlyer enabled, the driver interpolates coil-current updates internally at 256× resolution. For example, a driver configured for 16× with interpolation still requires 80 external pulses per nominal millimetre. Confirm the pin configuration and firmware register settings on the actual board. [Analog Devices TMC2209 datasheet, section 13.3](https://www.analog.com/media/en/technical-documentation/data-sheets/TMC2209_Datasheet_rev1.09.pdf#page=65)

Theoretical resolution is the nominal distance represented by one pulse. Actual positioning accuracy is the measured difference between commanded and achieved position. Belt tension and compliance, pulley alignment, motor torque, load, friction, backlash and missed steps can affect accuracy and repeatability.

## Provisional engraving mode presets

These are the shared X/Y mappings used by Phase 2.13. They change only the requested microstepping factor and are pending physical validation.

| Preset | Commanded microstepping on each axis |
| --- | ---: |
| Fast | 8× |
| Balanced | 16× |
| Fine | 64× |
| Ultra-fine | 256× |
| Custom | Any supported factor selected manually |

Higher settings reduce the theoretical distance per pulse and increase the pulse frequency required at a given speed.

The browser saves the requested setting. The simulator continues to use continuous millimetres for motion. A future measured axis calibration can record the effective steps per millimetre together with the commanded factor and interpolation state used for that measurement. The theoretical values above come from the nominal X/Y belt drive.

## Outstanding physical calibration

- Confirm the driver mode and interpolation setting for each motor, including both Y drives. Verify coordinated Y travel and gantry squareness.
- Measure X and Y displacement at several distances in both directions. Record effective steps per millimetre, accuracy and bidirectional repeatability separately from the theoretical values.
- Validate firmware pulse timing and attainable speeds and accelerations under load. Check for missed steps across the operating range.
- Verify endstop locations, homing directions, homing repeatability and usable travel on each axis with the laser disabled.
- Establish Z travel, drive geometry, home reference, material reference plane and optical working distance before calibrating focus or between-pass motion.
