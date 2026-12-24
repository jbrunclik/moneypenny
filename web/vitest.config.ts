import { defineConfig } from 'vitest/config';
import { resolve } from 'path';

const EXCLUDE = ['tests/e2e/**', 'tests/visual/**'];

// These need what a shared jsdom context lacks (ReadableStream, performance
// entries, a replaceable window.location): a fresh environment per file
const OWN_ENVIRONMENT = [
  'tests/unit/boot-timing.test.ts',
  'tests/unit/deeplink.test.ts',
  'tests/unit/sse-reader.test.ts',
  'tests/unit/stale-chunks.test.ts',
];

// The household timezone, so a test means the same on any machine. Set before
// the workers start: a test file in a vmThreads worker can't change it (CI runs
// in UTC and failed, a laptop on Czech time didn't)
process.env.TZ = 'Europe/Prague';

export default defineConfig({
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['tests/unit/setup.ts'],
    // Test files only in the projects: a root `include` would run them twice
    projects: [
      {
        extends: true,
        test: {
          name: 'shared',
          // Reuses each worker's jsdom: 286 files in about 3 s instead of 13 (Dec 24 2026)
          pool: 'vmThreads',
          include: ['tests/**/*.test.ts'],
          exclude: [...EXCLUDE, ...OWN_ENVIRONMENT],
        },
      },
      {
        extends: true,
        test: { name: 'own-environment', pool: 'threads', include: OWN_ENVIRONMENT, exclude: EXCLUDE },
      },
    ],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html', 'lcov'],
      include: ['src/**/*.ts'],
      exclude: ['src/types/**', 'src/utils/react-stub.ts'],
      // Ratchet (T2): about 2 points under actual (Dec 24 2026: lines 85.4,
      // statements 83.6, functions 85.2, branches 76.2). Raise as coverage
      // grows; never lower to get a change through.
      thresholds: {
        lines: 83,
        statements: 81,
        functions: 83,
        branches: 74,
      },
    },
    server: {
      deps: {
        // Tell Vitest to inline zustand so our alias works
        inline: ['zustand'],
      },
    },
  },
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src'),
      // Zustand has React as optional peer dep - stub it out since we don't use React
      react: resolve(__dirname, 'src/utils/react-stub.ts'),
    },
  },
});
