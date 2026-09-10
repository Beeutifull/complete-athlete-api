import { FORMAT_VERSION } from '@complete-athlete/domain';

/** Rounds a load to the nearest available increment (2.5 kg for a barbell). */
export function roundToIncrement(kg: number, increment = 2.5): number {
  if (increment <= 0) throw new RangeError('increment must be positive');
  return Math.round(kg / increment) * increment;
}

export const ENGINE_SUPPORTS_FORMAT = FORMAT_VERSION;
