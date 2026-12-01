import { MICROSTEPPING_FACTORS, XY_MECHANICAL_SPECIFICATIONS } from "./config.js";

export function fullStepsPerRevolution() {
  return 360 / XY_MECHANICAL_SPECIFICATIONS.motorStepAngleDegrees;
}

export function travelMmPerRevolution() {
  const { beltPitchMm, pulleyToothCount } = XY_MECHANICAL_SPECIFICATIONS;
  return beltPitchMm * pulleyToothCount;
}

export function commandedStepsPerRevolution(factor) {
  if (!MICROSTEPPING_FACTORS.includes(factor)) throw new RangeError("Unsupported microstepping factor.");
  return fullStepsPerRevolution() * factor;
}

/**
 * @typedef {{stepsPerMm: number, commandedFactor: number, interpolationEnabled: boolean}} MeasuredAxisCalibration
 * @typedef {Partial<Record<"x"|"y"|"z", MeasuredAxisCalibration>>} MeasuredCalibration
 */

/** Nominal X/Y belt-drive model for one external STEP pulse. */
export function theoreticalXYCalibration(factor) {
  const stepsPerRevolution = commandedStepsPerRevolution(factor);
  const stepsPerMm = stepsPerRevolution / travelMmPerRevolution();
  return {
    stepsPerRevolution,
    stepsPerMm,
    incrementMm: 1 / stepsPerMm,
    incrementMicrometres: 1000 / stepsPerMm
  };
}

export function requiredStepFrequencyHz(factor, axisSpeedMmPerMinute) {
  if (!Number.isFinite(axisSpeedMmPerMinute) || axisSpeedMmPerMinute < 0) {
    throw new RangeError("Axis speed must be a finite, nonnegative magnitude.");
  }
  return axisSpeedMmPerMinute * theoreticalXYCalibration(factor).stepsPerMm / 60;
}
