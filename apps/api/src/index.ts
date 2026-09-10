import { ENGINE_SUPPORTS_FORMAT } from '@complete-athlete/engine';
import { buildInfo } from './build-info.js';

// Placeholder entrypoint. The Fastify server arrives with COM-28 / COM-32.
console.log(JSON.stringify({ ...buildInfo(), formatVersion: ENGINE_SUPPORTS_FORMAT }));
