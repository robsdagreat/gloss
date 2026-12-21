import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';

// The Studio UI is built into dist/ui so the local server (milestone 3)
// can serve it as static files. Everything, fonts included, is bundled:
// the UI makes no third-party requests.
export default defineConfig({
  root: 'ui',
  plugins: [preact()],
  build: {
    outDir: '../dist/ui',
    emptyOutDir: true,
  },
  server: { host: '127.0.0.1' },
  preview: { host: '127.0.0.1' },
});
