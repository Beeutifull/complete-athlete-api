import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['apps/**/src/**/*.test.ts', 'packages/**/src/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['packages/**/src/**', 'apps/**/src/**'],
      exclude: ['**/*.test.ts', '**/test/**', '**/cli/**'],
      // decide() is the engine's entry point: every branch is a rule from document 06 (COM-29 DoD)
      thresholds: {
        'packages/engine/src/decide.ts': { branches: 100, lines: 100, functions: 100 },
      },
    },
    // integration tests start a Postgres container (testcontainers); first run pulls the image
    testTimeout: 30_000,
    hookTimeout: 180_000,
  },
});
