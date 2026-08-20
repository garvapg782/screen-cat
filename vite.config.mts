import { defineConfig } from 'vite';
import { resolve } from 'node:path';

const here = import.meta.dirname;

// Renderers are always built to disk (never served) so the packaged app and the
// dev run load through the exact same file:// paths.
export default defineConfig({
  root: resolve(here, 'src/renderer'),
  base: './',
  build: {
    outDir: resolve(here, 'dist/renderer'),
    emptyOutDir: true,
    target: 'chrome136',
    rollupOptions: {
      input: {
        cat: resolve(here, 'src/renderer/cat/index.html'),
        settings: resolve(here, 'src/renderer/settings/index.html'),
      },
    },
  },
});
