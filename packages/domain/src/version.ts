/**
 * Version of the plan format (document 15 §7). Bumped when the ProgramTemplate
 * structure changes. Consumers refuse an unknown major version (§4 rule 9).
 */
export const FORMAT_VERSION = '0.1.0' as const;

export type SemVer = `${number}.${number}.${number}`;

export interface ParsedSemVer {
  major: number;
  minor: number;
  patch: number;
}

export function parseSemVer(value: string): ParsedSemVer | null {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(value);
  if (!match) return null;
  const [, major, minor, patch] = match;
  return { major: Number(major), minor: Number(minor), patch: Number(patch) };
}
