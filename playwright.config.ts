import { defineConfig, devices } from '@playwright/test'

/**
 * Real-browser smoke suite: the playground (`examples/vanilla`) in Chromium, Firefox and WebKit.
 * Run it with `npm run test:browsers`; it is deliberately not part of `npm run check` (needs browsers installed).
 */
const PORT = 5173
const VIEWPORT = { width: 1280, height: 800 }

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.ts',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : 3,
  timeout: 60_000,
  expect: { timeout: 8_000 },
  reporter: process.env.CI ? [['github'], ['list']] : [['list']],
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'retain-on-failure',
    // The suite drives the editor with real input; animations (camera easing, toasts) would only add waiting.
    reducedMotion: 'reduce',
  },
  projects: [
    // The device presets come with their own viewport; every browser gets the same 1280 x 800 one (the specs rely on it).
    { name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: VIEWPORT } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'], viewport: VIEWPORT } },
    { name: 'webkit', use: { ...devices['Desktop Safari'], viewport: VIEWPORT } },
  ],
  webServer: {
    command: `npm --prefix examples/vanilla run dev -- --strictPort`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
})
