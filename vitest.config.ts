import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['apps/*/test/**/*.test.ts', 'packages/*/test/**/*.test.ts'],
    // every test file builds its own in-memory Postgres (PGlite); give the first migration time to run
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
