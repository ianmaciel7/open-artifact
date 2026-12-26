/** Which side of a comparison: the older version, or the newer one. */
export type CompareSide = 'before' | 'after';

/** True only when both sides of `compared` match the pair currently requested in `comparing`. */
export function isComparedSideReady<P>(
  comparing: { before: number; after: number },
  compared: { before: { n: number; preview: P }; after: { n: number; preview: P } } | null,
  side: CompareSide,
): compared is { before: { n: number; preview: P }; after: { n: number; preview: P } } {
  if (!compared) return false;
  const other: CompareSide = side === 'before' ? 'after' : 'before';
  return compared[side].n === comparing[side] && compared[other].n === comparing[other];
}
