import { defineConfig } from '@playwright/test';

export default defineConfig({
  testMatch: 'comparison.spec.ts',
  timeout: 120_000,
  outputDir: '../test-results/ringside-tests',
  use: {
    baseURL: 'http://localhost:4190',
    channel: process.env.CHROME_PATH ? undefined : 'chromium',
    viewport: { width: 1440, height: 900 },
    launchOptions: {
      executablePath: process.env.CHROME_PATH,
      args: process.env.DISPLAY ? ['--use-angle=gl-egl'] : ['--enable-unsafe-swiftshader'],
    },
  },
  webServer: {
    command: 'npx vite preview src/comparison --port 4190 --strictPort',
    cwd: '..',
    url: 'http://localhost:4190',
    reuseExistingServer: true,
  },
});
