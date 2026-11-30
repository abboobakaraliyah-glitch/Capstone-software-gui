import { DEFAULT_MACHINE_SETTINGS } from "./config.js";

/** Build the millimetre rectangle shared by the preview and prototype export. */
export function getJobGeometry(job, machineSettings = DEFAULT_MACHINE_SETTINGS) {
  const { xMm = 0, yMm = 0, widthMm, heightMm } = job;
  const { workspaceXmm, workspaceYmm } = machineSettings;
  if (![xMm, yMm].every((value) => Number.isFinite(value) && value >= 0)) {
    throw new Error("Enter finite, non-negative job X and Y positions.");
  }
  if (![widthMm, heightMm].every((value) => Number.isFinite(value) && value > 0)) {
    throw new Error("Enter positive job width and height in millimetres.");
  }
  return {
    xMm, yMm, widthMm, heightMm, workspaceXmm, workspaceYmm,
    rightMm: getJobEdge("X", xMm, widthMm, workspaceXmm),
    bottomMm: getJobEdge("Y", yMm, heightMm, workspaceYmm)
  };
}

function getJobEdge(axis, position, size, limit) {
  const edge = position + size;
  // Allow only floating-point roundoff at a decimal boundary, e.g. 0.1 + 0.2.
  const tolerance = limit * Number.EPSILON;
  if (!Number.isFinite(edge) || position >= limit || size > limit || edge - limit > tolerance) {
    throw new Error(`Job exceeds the ${axis} workspace. Position plus job size must fit within ${limit} mm.`);
  }
  return Math.min(edge, limit);
}

/** Pick a readable 1, 2, or 5 × power-of-ten metric tick interval. */
function gridSpacing(limit, pixels) {
  const target = limit / Math.max(1, Math.floor(pixels / 55));
  const unit = 10 ** Math.floor(Math.log10(target));
  if (!unit) return limit;
  for (const multiple of [1, 2, 5, 10]) {
    const spacing = multiple * unit;
    if (spacing >= target) return spacing;
  }
}

function tickLabel(value) {
  return String(Number(value.toPrecision(8)));
}

function drawAxis(context, limit, pixels, project, line, label) {
  const spacing = gridSpacing(limit, pixels);
  for (let index = 1; index * spacing < limit; index += 1) {
    const value = index * spacing;
    const position = project(value);
    line(position);
    if ((1 - value / limit) * pixels >= 40) label(tickLabel(value), position);
  }
  label(tickLabel(limit), project(limit));
}

/** Fit a top-down metric workspace and the optional raster to one display canvas. */
export function drawWorkspace(canvas, machineSettings, job, rasterCanvas) {
  const { workspaceXmm, workspaceYmm } = machineSettings;
  const { width, height } = canvas.getBoundingClientRect();
  if (!width || !height) return;

  const density = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * density);
  canvas.height = Math.round(height * density);
  const context = canvas.getContext("2d");
  context.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);

  const availableWidth = Math.max(1, width - 91);
  const availableHeight = Math.max(1, height - 71);
  const aspect = workspaceXmm / workspaceYmm;
  const plotWidth = Math.min(availableWidth, availableHeight * aspect);
  const plotHeight = Math.min(availableHeight, availableWidth / aspect);
  const left = 65 + (availableWidth - plotWidth) / 2;
  const top = 47 + (availableHeight - plotHeight) / 2;
  const right = left + plotWidth;
  const bottom = top + plotHeight;
  const projectX = (x) => left + (x / workspaceXmm) * plotWidth;
  const projectY = (y) => top + (y / workspaceYmm) * plotHeight;

  context.fillStyle = "#111b2c";
  context.fillRect(left, top, plotWidth, plotHeight);
  if (job && rasterCanvas) {
    context.imageSmoothingEnabled = false;
    const x = projectX(job.xMm);
    const y = projectY(job.yMm);
    const jobWidth = projectX(job.rightMm) - x;
    const jobHeight = projectY(job.bottomMm) - y;
    context.drawImage(rasterCanvas, x, y, jobWidth, jobHeight);
  }

  function gridLine(x1, y1, x2, y2) {
    context.beginPath();
    context.moveTo(x1, y1);
    context.lineTo(x2, y2);
    context.stroke();
  }

  context.font = "11px system-ui, sans-serif";
  context.fillStyle = "#b8c9e5";
  context.strokeStyle = "#6a83a780";
  context.textAlign = "center";
  drawAxis(context, workspaceXmm, plotWidth, projectX,
    (x) => gridLine(x, top, x, bottom),
    (label, x) => context.fillText(label, x, top - 8, 48));
  context.textAlign = "right";
  context.textBaseline = "middle";
  drawAxis(context, workspaceYmm, plotHeight, projectY,
    (y) => gridLine(left, y, right, y),
    (label, y) => context.fillText(label, left - 8, Math.max(y, top + 12), 37));

  context.strokeStyle = "#80b5ff";
  context.strokeRect(left, top, plotWidth, plotHeight);
  context.fillStyle = "#80b5ff";
  context.fillRect(left - 2, top - 2, 4, 4);
  context.fillText("(0,0)", left - 8, top);
  context.textAlign = "left";
  context.textBaseline = "alphabetic";
  context.fillText("+X → (mm)", left, top - 30);
  context.fillText("+Y ↓ (mm)", left - 58, top - 15);
  return { width, height, projectX, projectY };
}

/** Accumulate completed motion in a job-local bitmap that can be rescaled with the grid. */
export function updateEngravingTrail(canvas, job, segments) {
  if (!job || !segments.length) return;
  const context = canvas.getContext("2d");
  const projectX = (x) => (x - job.xMm) / (job.rightMm - job.xMm) * canvas.width;
  const projectY = (y) => (y - job.yMm) / (job.bottomMm - job.yMm) * canvas.height;
  context.strokeStyle = context.fillStyle = "#f79c4b";
  context.lineWidth = 2;
  context.lineCap = "round";
  context.beginPath();
  for (const { fromX, fromY, x, y } of segments) {
    if (fromX === x && fromY === y) continue;
    context.moveTo(projectX(fromX), projectY(fromY));
    context.lineTo(projectX(x), projectY(y));
  }
  context.stroke();
  context.beginPath();
  for (const { fromX, fromY, x, y } of segments) {
    if (fromX !== x || fromY !== y) continue;
    const px = projectX(x);
    const py = projectY(y);
    context.moveTo(px + 1, py);
    context.arc(px, py, 1, 0, Math.PI * 2);
  }
  context.fill();
}

/** Paint telemetry over the existing grid using its metric projection. */
export function drawWorkspaceTelemetry(canvas, projection, status, trailCanvas) {
  if (!projection) return;
  const { width, height, projectX, projectY } = projection;
  const context = canvas.getContext("2d");
  context.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
  context.clearRect(0, 0, width, height);
  const job = status?.trailJob;
  if (trailCanvas && job) {
    const left = projectX(job.xMm);
    const top = projectY(job.yMm);
    context.drawImage(trailCanvas, left, top, projectX(job.rightMm) - left, projectY(job.bottomMm) - top);
  }

  if (status?.connection !== "connected") return;
  const { x, y } = status.positionMm;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  const px = projectX(x);
  const py = projectY(y);
  context.beginPath();
  context.arc(px, py, 6, 0, Math.PI * 2);
  context.moveTo(px - 10, py);
  context.lineTo(px + 10, py);
  context.moveTo(px, py - 10);
  context.lineTo(px, py + 10);
  context.strokeStyle = "#0a1020";
  context.lineWidth = 4;
  context.stroke();
  context.strokeStyle = status.laserEnabled ? "#ff555e" : "#80b5ff";
  context.lineWidth = 2;
  context.stroke();
}
