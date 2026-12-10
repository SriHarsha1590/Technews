import { defineConfig, devices } from '@playwright/test';

const baseURL = process.env.TECHNEWS_SMOKE_URL;
if (!baseURL) throw new Error('Set TECHNEWS_SMOKE_URL to the deployed site URL');
if (!/^[a-f0-9]{40}$/.test(process.env.TECHNEWS_EXPECTED_SHA ?? '')) {
  throw new Error('Set TECHNEWS_EXPECTED_SHA to the full tested commit SHA');
}

export default defineConfig({
  testDir: 'e2e/smoke',
  outputDir: 'test-results/smoke',
  workers: 1,
  use: {
    baseURL,
    trace: 'retain-on-failure',
    launchOptions: process.env.TECHNEWS_SMOKE_DIRECT === '1' ? { args: ['--no-proxy-server'] } : {},
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile', use: { ...devices['Pixel 7'] } },
  ],
});
