import { defineConfig, devices } from '@playwright/test'

// Browser E2E runs against the Go server binary serving the embedded SPA plus a
// seeded SQLite database. The global setup script builds everything, seeds an
// admin + one agent with metrics, and starts the server on port 18091.
const PORT = Number(process.env.SM_E2E_PORT ?? 18091)

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  timeout: 30_000,
  reporter: [['list']],
  globalSetup: './e2e/global-setup.ts',
  globalTeardown: './e2e/global-teardown.ts',
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
})
