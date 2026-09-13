import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['apps/**/src/**/*.test.ts', 'packages/**/src/**/*.test.ts'],
    coverage: { provider: 'v8', include: ['packages/**/src/**', 'apps/**/src/**'] },
    // integration tests start a Postgres container (testcontainers); first run pulls the image
    testTimeout: 30_000,
    hookTimeout: 180_000,
  },
});
