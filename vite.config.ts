import { defineConfig } from 'vite';

// The Studio UI is built into dist/ui so the local server can serve it as
// static files. Everything, fonts included, is bundled: the UI makes no
// third-party requests. Preact JSX is compiled by Vite's own transformer, so no
// framework plugin is needed (fewer dependencies, S8).
export default defineConfig({
  root: 'ui',
  oxc: { jsx: { runtime: 'automatic', importSource: 'preact' } },
  build: {
    outDir: '../dist/ui',
    emptyOutDir: true,
  },
  server: { host: '127.0.0.1' },
  preview: { host: '127.0.0.1' },
});
