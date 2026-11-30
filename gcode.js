/**
 * JMO2 - 2.5D Laser Engraver — image processing and prototype G-code generation.
 *
 * This module does NOT communicate with hardware. The generated commands use
 * an illustrative G-code dialect and MUST be reviewed for your STM32 firmware.
 */

import { getJobGeometry } from "./workspace.js";

const MAX_SAMPLES_PER_AXIS = 400;

/** Clamp a numerical value to the inclusive interval [minimum, maximum]. */
export function clamp(value, minimum, maximum) {
  return Math.min(maximum, Math.max(minimum, value));
}

/**
 * Compute raster sample dimensions from the desired physical workpiece size.
 * We use the actual resulting sample pitch so that the last pixel remains
 * within the requested image dimensions.
 */
export function getRasterDimensions(widthMm, heightMm, spacingMm, machineSettings) {
  return sampleGeometry(getJobGeometry({ widthMm, heightMm }, machineSettings), spacingMm);
}

function sampleGeometry(job, spacingMm) {
  if (!Number.isFinite(spacingMm) || spacingMm < 0.1 || spacingMm > 2) {
    throw new Error("Raster spacing must be between 0.1 and 2 mm.");
  }

  const { widthMm, heightMm } = job;
  const columns = Math.min(MAX_SAMPLES_PER_AXIS, Math.max(1, Math.ceil(widthMm / spacingMm)));
  const rows = Math.min(MAX_SAMPLES_PER_AXIS, Math.max(1, Math.ceil(heightMm / spacingMm)));

  return {
    ...job,
    columns,
    rows,
    pitchX: widthMm / columns,
    pitchY: heightMm / rows
  };
}

/**
 * Sample an image into grayscale pixels and cumulative engraving pass levels.
 *
 * White stays at level 0 at every contrast. Black reaches maxPasses at
 * neutral contrast. A pixel at level 2 is included in passes 1 and 2.
 */
export function processImage(image, settings, machineSettings) {
  const geometry = sampleGeometry(getJobGeometry(settings, machineSettings), settings.spacingMm);
  const maxPasses = clamp(Math.floor(settings.maxPasses), 1, 8);
  const contrast = settings.contrast / 100;

  const scratch = document.createElement("canvas");
  scratch.width = geometry.columns;
  scratch.height = geometry.rows;
  const context = scratch.getContext("2d", { willReadFrequently: true });
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, scratch.width, scratch.height);
  // Sample without blending neighbouring pixels into white or clear areas.
  // Drawing onto the opaque white canvas composites partial alpha once.
  context.imageSmoothingEnabled = false;
  context.drawImage(image, 0, 0, scratch.width, scratch.height);

  const rgba = context.getImageData(0, 0, scratch.width, scratch.height).data;
  const pixelCount = geometry.columns * geometry.rows;
  const gray = new Uint8Array(pixelCount);
  const levels = new Uint8Array(pixelCount);
  const passCounts = new Array(maxPasses).fill(0);

  for (let index = 0; index < pixelCount; index += 1) {
    const offset = index * 4;
    const red = rgba[offset];
    const green = rgba[offset + 1];
    const blue = rgba[offset + 2];
    if (red === 255 && green === 255 && blue === 255) {
      // Preserve the composited background before contrast can darken it.
      gray[index] = 255;
      continue;
    }
    const luminance = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
    const adjusted = clamp(Math.round((luminance - 128) * contrast + 128), 0, 255);
    const darkness = (255 - adjusted) / 255;
    const level = Math.min(maxPasses, Math.ceil(darkness * maxPasses));

    gray[index] = adjusted;
    levels[index] = level;

    for (let pass = 1; pass <= level; pass += 1) {
      passCounts[pass - 1] += 1;
    }
  }

  return { ...geometry, maxPasses, gray, levels, passCounts, pixelCount };
}

/**
 * Render grayscale, all cumulative passes, or one individual pass.
 * The color view is a conceptual depth map, NOT an actual depth prediction.
 */
export function drawPreview(canvas, processed, selectedView = "all") {
  const { columns, rows, gray, levels, maxPasses } = processed;
  canvas.width = columns;
  canvas.height = rows;

  const context = canvas.getContext("2d");
  const imageData = context.createImageData(columns, rows);

  for (let index = 0; index < levels.length; index += 1) {
    let red = 255;
    let green = 255;
    let blue = 255;

    if (selectedView === "gray") {
      red = green = blue = gray[index];
    } else if (selectedView === "all" && levels[index] > 0) {
      const fraction = levels[index] / maxPasses;
      red = Math.round(172 - fraction * 143);
      green = Math.round(204 - fraction * 154);
      blue = Math.round(250 - fraction * 140);
    } else if (typeof selectedView === "number" && levels[index] >= selectedView) {
      red = 68;
      green = 114;
      blue = 206;
    }

    const pixelOffset = index * 4;
    imageData.data[pixelOffset] = red;
    imageData.data[pixelOffset + 1] = green;
    imageData.data[pixelOffset + 2] = blue;
    imageData.data[pixelOffset + 3] = 255;
  }

  context.putImageData(imageData, 0, 0);
}

/**
 * Calculate a proposed focal Z position.
 * Assumption: +Z raises the laser head and the material rests on the bed.
 * Actual coordinate conventions and clearance must be verified mechanically.
 */
export function calculateTargetZ(referenceZ, thicknessMm, focusOffsetMm) {
  if (![referenceZ, thicknessMm, focusOffsetMm].every(Number.isFinite) || thicknessMm < 0) {
    throw new Error("Enter valid Z reference, thickness, and focus offset values.");
  }
  const estimate = referenceZ + thicknessMm + focusOffsetMm;
  if (!Number.isFinite(estimate)) throw new Error("The focus estimate must be finite.");
  return estimate;
}

/** Ensure an entered number is within an explicitly supported prototype range. */
function requireRange(label, value, minimum, maximum) {
  if (!Number.isFinite(value) || value < minimum || value > maximum) {
    throw new Error(`${label} must be between ${minimum} and ${maximum}.`);
  }
}

/** Provisional export encoding only. Firmware PWM and optical output are unverified. */
export function encodePrototypePower(powerPercent) {
  requireRange("Requested laser power (%)", powerPercent, 0, 100);
  return Math.round(powerPercent * 10);
}

/** Keep ordinary three-decimal formatting when it stays within the job. */
function formatSamplePosition(index, samples, start, end) {
  const position = Math.min(end, start + ((index + 0.5) / samples) * (end - start));
  const rounded = position.toFixed(3);
  if (Number(rounded) >= start && Number(rounded) <= end && !rounded.includes("e")) return rounded;

  // Preserve extra precision at fractional edges and avoid exponent syntax.
  const [mantissa, exponent] = String(position).split("e");
  if (!exponent) return mantissa;
  const [whole, fraction = ""] = mantissa.split(".");
  const digits = whole + fraction;
  const decimalIndex = whole.length + Number(exponent);
  if (decimalIndex <= 0) return "0." + "0".repeat(-decimalIndex) + digits;
  if (decimalIndex >= digits.length) return digits.padEnd(decimalIndex, "0");
  return digits.slice(0, decimalIndex) + "." + digits.slice(decimalIndex);
}

/**
 * Generate an illustrative, line-by-line raster toolpath.
 *
 * Assumptions requiring validation:
 * - G21/G90 set mm and absolute coordinates.
 * - G0 is rapid motion; G1 is feed-controlled motion.
 * - M3 Snnn turns on the laser, M5 turns it off.
 * - S is in the range 0–1000 (NOT universal).
 * - No automatic Z motion is included: targetZ is written as a comment only.
 * - Only the selected image pixels are engraved; each pass repeats darker areas.
 *
 * CAUTION: This is not a safe, production-ready toolpath. It has no validated
 * overscan, acceleration, laser timing, motion limits, or safety interlocks.
 */
export function generatePrototypeGcode(processed, settings) {
  const prototypePower = encodePrototypePower(settings.powerPercent);
  requireRange("Engraving speed", settings.feed, 10, 10000);
  requireRange("Travel speed", settings.travel, 10, 10000);
  if (!Number.isFinite(settings.targetZ)) {
    throw new Error("Target Z must be a valid number.");
  }

  const { columns, rows, levels, maxPasses } = processed;
  const { xMm, yMm, rightMm, bottomMm } = getJobGeometry(processed, processed);
  const xPositions = Array.from({ length: columns }, (_, index) => formatSamplePosition(index, columns, xMm, rightMm));
  const yPositions = Array.from({ length: rows }, (_, index) => formatSamplePosition(index, rows, yMm, bottomMm));
  const lines = [
    "; JMO2 - 2.5D Laser Engraver — PROTOTYPE ONLY — DO NOT RUN ON ENERGIZED LASER",
    "; Review toolpath, units, axis limits, laser commands and firmware compatibility",
    `; Job origin: X${xMm} Y${yMm} mm (+X right, +Y toward the front)`,
    `; Raster: ${columns} x ${rows} pixels; ${maxPasses} maximum passes`,
    `; Unverified focus Z estimate: ${settings.targetZ} mm (metadata only)`,
    `; Requested power: ${settings.powerPercent}% (provisional, unverified S${prototypePower})`,
    `; Requested travel speed: ${settings.travel} mm/min (controller G0 speed may differ)`,
    "G21 ; units: millimetres",
    "G90 ; absolute positioning",
    "M5 ; laser off"
  ];

  let engravedPixels = 0;

  for (let pass = 1; pass <= maxPasses && prototypePower > 0; pass += 1) {
    lines.push(`; --- PASS ${pass} / ${maxPasses} ---`);

    for (let row = 0; row < rows; row += 1) {
      // Alternate scan direction to reduce non-engraving return travel.
      const leftToRight = row % 2 === 0;
      const start = leftToRight ? 0 : columns - 1;
      const end = leftToRight ? columns : -1;
      const increment = leftToRight ? 1 : -1;
      let laserOn = false;

      for (let column = start; column !== end; column += increment) {
        const index = row * columns + column;
        const shouldEngrave = levels[index] >= pass;
        const x = xPositions[column];
        const y = yPositions[row];

        if (shouldEngrave) {
          if (!laserOn) {
            lines.push(`G0 X${x} Y${y}`);
            lines.push(`M3 S${prototypePower}`);
            laserOn = true;
          } else {
            lines.push(`G1 X${x} Y${y} F${settings.feed}`);
          }
          engravedPixels += 1;
        } else if (laserOn) {
          lines.push("M5");
          laserOn = false;
        }
      }

      if (laserOn) {
        lines.push("M5");
      }
    }
  }

  lines.push("M5 ; ensure laser is off", "; End of prototype job");
  return { text: lines.join("\n") + "\n", lineCount: lines.length, engravedPixels };
}
