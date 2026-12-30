import { defineConfig, devices } from '@playwright/test';

const port = 4331;

export default defineConfig({
  testDir: 'tests/browser',
  outputDir: 'test-results',
  globalSetup: './tests/browser/setup.ts',
  fullyParallel: true,
  // More browsers at once than this makes an ordinary laptop too slow to be a fair test.
  workers: 2,
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  // The laptop's own Chrome is used, so no browser is downloaded.
  timeout: 20_000,
  expect: { timeout: 5_000 },
  use: {
    actionTimeout: 5_000,
    baseURL: `http://localhost:${port}`,
    channel: 'chrome',
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'node scripts/browser-store.ts',
    env: { PORT: String(port) },
    url: `http://localhost:${port}/`,
    reuseExistingServer: !process.env.CI,
    timeout: 90_000,
  },
  projects: [
    {
      name: 'laptop',
      use: { ...devices['Desktop Chrome'], channel: 'chrome', viewport: { width: 1440, height: 900 } },
    },
    {
      name: 'phone',
      use: { ...devices['Pixel 7'], channel: 'chrome', viewport: { width: 360, height: 780 } },
    },
  ],
});
