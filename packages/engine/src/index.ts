/**
 * @complete-athlete/engine — pure functions implementing the training rules (documents 05, 06).
 * No database, no clock, no network: the same code runs on the server and on the phone.
 * Phase 1a (COM-29): RTS/e1RM, initial loads, calibration, Rule A, Rule B, decide().
 */
import { FORMAT_VERSION } from '@complete-athlete/domain';
import { roundLoad } from './rounding.js';

export const ENGINE_SUPPORTS_FORMAT = FORMAT_VERSION;

/** @deprecated use roundLoad */
export function roundToIncrement(kg: number, increment = 2.5): number {
  return roundLoad(kg, increment);
}

export * from './calibration.js';
export * from './decide.js';
export * from './decision.js';
export * from './loads.js';
export * from './rounding.js';
export * from './rts.js';
export * from './rules/rule-a.js';
export * from './rules/rule-b.js';
export * from './rules/rule-f.js';
export * from './session.js';
