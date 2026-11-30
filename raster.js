/** Sample centres use the validated workspace rectangle in millimetres. */
export function samplePositionMm(index, samples, start, end) {
  return Math.min(end, start + ((index + 0.5) / samples) * (end - start));
}

/** Yield marked cells in serpentine order. A gap or new row requires travel. */
export function* rasterPassSamples({ columns, rows, levels }, pass) {
  for (let row = 0; row < rows; row += 1) {
    const direction = row % 2 === 0 ? 1 : -1;
    let travelBefore = true;
    for (let step = 0; step < columns; step += 1) {
      const column = direction === 1 ? step : columns - 1 - step;
      if (!(levels[row * columns + column] >= pass)) {
        travelBefore = true;
        continue;
      }
      yield { row, column, travelBefore };
      travelBefore = false;
    }
  }
}
