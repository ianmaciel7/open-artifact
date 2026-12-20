/** Pure classification of measured scroll geometry. No DOM reads or mutations.
 * Findings are evidence, not proof of a visual defect.
 */
export interface OverflowMeasurement {
  clientWidth: number;
  clientHeight: number;
  scrollWidth: number;
  scrollHeight: number;
  overflowX: string;
  overflowY: string;
}

export interface OverflowFinding {
  axis: 'x' | 'y';
  excess: number;
  behavior: 'scrollable' | 'clipped' | 'visible' | 'unknown';
}

export function classifyOverflow(measurement: OverflowMeasurement, tolerance = 1): OverflowFinding[] {
  if (!Number.isFinite(tolerance) || tolerance < 0) throw new RangeError('Invalid overflow tolerance');
  const axes = [
    ['x', measurement.clientWidth, measurement.scrollWidth, measurement.overflowX],
    ['y', measurement.clientHeight, measurement.scrollHeight, measurement.overflowY],
  ] as const;
  const findings: OverflowFinding[] = [];
  for (const [axis, client, scroll, overflow] of axes) {
    if (!Number.isFinite(client) || !Number.isFinite(scroll) || client <= 0 || scroll < 0) continue;
    const excess = scroll - client;
    if (excess <= tolerance) continue;
    const behavior = overflow === 'auto' || overflow === 'scroll' ? 'scrollable'
      : overflow === 'hidden' || overflow === 'clip' ? 'clipped'
      : overflow === 'visible' ? 'visible' : 'unknown';
    findings.push({ axis, excess, behavior });
  }
  return findings;
}
