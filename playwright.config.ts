import { defineConfig } from '@playwright/test'

/**
 * T36: E2E smoke suite. Run against the `compose.test.yml` stack (see
 * `e2e/run.sh`): the app alone on :3000 with the fake sender. Tests are
 * serial — they share one seeded database, so a single worker keeps them
 * deterministic.
 */
export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? [['list'], ['github']] : 'list',
  use: {
    baseURL: process.env.BASE_URL ?? 'http://localhost:3000',
    // The app marks its test hooks with `data-test`, not the Playwright default.
    testIdAttribute: 'data-test',
    trace: 'on-first-retry',
  },
})
