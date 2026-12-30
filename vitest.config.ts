import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      { test: { name: 'rules', include: ['tests/unit/**/*.test.ts'] } },
      {
        test: {
          name: 'database',
          include: ['tests/db/**/*.test.ts'],
          globalSetup: ['tests/db/setup.ts'],
          fileParallelism: false,
          // Other work on the same computer can hold up the database for a moment.
          testTimeout: 15_000,
        },
      },
    ],
  },
});
