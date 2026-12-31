import { defineConfig } from 'vitest/config';
import { workers } from './tests/db/workers.ts';

export default defineConfig({
  test: {
    maxWorkers: workers,
    projects: [
      { test: { name: 'rules', include: ['tests/unit/**/*.test.ts'] } },
      {
        test: {
          name: 'database',
          include: ['tests/db/**/*.test.ts'],
          globalSetup: ['tests/db/setup.ts'],
          // Other work on the same computer can hold up the database for a moment.
          testTimeout: 15_000,
        },
      },
    ],
  },
});
