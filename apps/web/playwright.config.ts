import { defineConfig } from '@playwright/test';

// T38B browser evidence for the mounted /player route (docs/TECHNICAL_DESIGN.md
// §19). Chromium only: the two golden instants are committed against one
// renderer, and the drift run measures the real rAF loop on the built app.
export default defineConfig({
  testDir: './e2e',
  // The drift run waits for the 10,900 ms reference lesson to play live.
  timeout: 60_000,
  expect: {
    toHaveScreenshot: { maxDiffPixelRatio: 0.02 },
  },
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  snapshotPathTemplate: '{snapshotDir}/__screenshots__/{arg}{ext}',
  use: {
    baseURL: 'http://127.0.0.1:3000',
    viewport: { width: 1280, height: 720 },
    deviceScaleFactor: 1,
    launchOptions: {
      // Headless WebGL is software-rendered; pin SwiftShader so local and CI
      // goldens use the same rasteriser.
      args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'],
    },
  },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
  webServer: {
    command: 'pnpm start',
    url: 'http://127.0.0.1:3000/player',
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
