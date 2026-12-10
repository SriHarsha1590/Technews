import { defineConfig, devices } from '@playwright/test';

const baseURL = process.env.TECHNEWS_STAGING_URL;
if (!baseURL) throw new Error('Set TECHNEWS_STAGING_URL to an isolated staging site URL');
if (process.env.TECHNEWS_ALLOW_PROVIDER_WRITES !== '1') {
  throw new Error('Set TECHNEWS_ALLOW_PROVIDER_WRITES=1 after confirming this is an isolated staging site');
}

export default defineConfig({
  testDir: 'e2e/provider',
  outputDir: 'test-results/provider',
  timeout: 120_000,
  workers: 1,
  use: { baseURL, trace: 'retain-on-failure' },
  projects: [{ name: 'desktop', use: { ...devices['Desktop Chrome'] } }],
});
