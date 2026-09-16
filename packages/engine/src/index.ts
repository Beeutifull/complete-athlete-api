/**
 * @complete-athlete/engine — pure functions implementing the training rules (documents 05, 06).
 * No database, no clock, no network: the same code runs on the server and on the phone.
 * Phase 1a (COM-29): RTS/e1RM, initial loads, calibration, Rules A, B, F, decide().
 * Phase 1b (COM-30): readiness signal, Zone 2 range, week schedule, resolveSession.
 * Phase 1b (COM-35): assignment state (loads, reasons, calibration, Rule F counters).
 */
import { FORMAT_VERSION } from '@complete-athlete/domain';
import { roundLoad } from './rounding.js';

export const ENGINE_SUPPORTS_FORMAT = FORMAT_VERSION;

/** @deprecated use roundLoad */
export function roundToIncrement(kg: number, increment = 2.5): number {
  return roundLoad(kg, increment);
}

export * from './body.js';
export * from './calibration.js';
export * from './carry.js';
export * from './decide.js';
export * from './decision.js';
export * from './deload.js';
export * from './derive.js';
export * from './fatigue.js';
export * from './gates.js';
export * from './intervals.js';
export * from './loads.js';
export * from './pain.js';
export * from './readiness.js';
export * from './resolve.js';
export * from './rounding.js';
export * from './rts.js';
export * from './rules/rule-a.js';
export * from './rules/rule-b.js';
export * from './rules/rule-c.js';
export * from './rules/rule-d.js';
export * from './rules/rule-e.js';
export * from './rules/rule-f.js';
export * from './schedule.js';
export * from './session.js';
export * from './state.js';
export * from './substitutes.js';
export * from './zone2.js';
