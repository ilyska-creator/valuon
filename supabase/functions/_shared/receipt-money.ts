// Compensate for multiplication error at decimal half-cent boundaries.
export function round2(value: number): number {
  const cents = value * 100;
  return Math.round(cents + Math.abs(cents) * Number.EPSILON) / 100;
}
