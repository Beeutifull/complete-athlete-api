/**
 * Writes schema/<Name>.schema.json for every public domain entity.
 * CI runs this and fails if the committed files differ (ADR 0005).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { generateJsonSchemas } from '../packages/domain/src/schema.js';

const outDir = join(import.meta.dirname, '..', 'schema');
mkdirSync(outDir, { recursive: true });

const schemas = generateJsonSchemas();
for (const [name, schema] of Object.entries(schemas)) {
  writeFileSync(join(outDir, `${name}.schema.json`), `${JSON.stringify(schema, null, 2)}\n`);
}
console.log(`wrote ${Object.keys(schemas).length} schema files to ${outDir}`);
