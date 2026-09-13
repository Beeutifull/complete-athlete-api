/**
 * @complete-athlete/domain — types and zod schemas shared by the API, the seed
 * validator and the mobile app. No runtime dependency on Node or any framework.
 */

/**
 * Version of the plan format (document 15 §7). Bumped when the ProgramTemplate
 * structure changes. Consumers refuse an unknown major version.
 */
export const FORMAT_VERSION = '0.1.0' as const;

export type SemVer = `${number}.${number}.${number}`;

export function parseSemVer(value: string): { major: number; minor: number; patch: number } | null {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(value);
  if (!match) return null;
  const [, major, minor, patch] = match;
  return { major: Number(major), minor: Number(minor), patch: Number(patch) };
}

export * from './athlete.js';
export * from './enums.js';
export * from './exercise.js';
export * from './program.js';
export * from './progression.js';
export * from './schema.js';
export * from './skill.js';
export * from './validate.js';
export * from './workout.js';
