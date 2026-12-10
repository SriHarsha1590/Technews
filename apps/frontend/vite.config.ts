import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const releaseSha = process.env.TECHNEWS_RELEASE_SHA;
if (releaseSha && !/^[a-f0-9]{40}$/.test(releaseSha)) throw new Error('TECHNEWS_RELEASE_SHA must be a full Git commit SHA');

export default defineConfig({
  plugins: [react(), {
    name: 'release-manifest',
    apply: 'build',
    generateBundle() {
      if (releaseSha) this.emitFile({ type: 'asset', fileName: 'release.json', source: JSON.stringify({ sha: releaseSha }) });
    },
  }],
  envDir: '../..', // read VITE_* settings from the project's root .env (only VITE_* reach the browser)
  server: { host: '127.0.0.1', port: 5173, strictPort: true }, // dev server stays local; production uses Caddy
});
