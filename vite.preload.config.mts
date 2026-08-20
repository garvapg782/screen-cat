import { defineConfig } from 'vite';
import { resolve } from 'node:path';

const here = import.meta.dirname;

/**
 * The preload runs in Electron's sandbox, where `require` only resolves a small
 * allowlist and not relative paths. Bundling it into one self-contained CommonJS
 * file lets it keep sharing the channel constants with the main process while
 * leaving the sandbox switched on.
 */
export default defineConfig({
  build: {
    outDir: resolve(here, 'dist'),
    // dist/main and dist/renderer are produced by the other two build steps.
    emptyOutDir: false,
    target: 'node22',
    minify: false,
    lib: {
      entry: resolve(here, 'src/preload.ts'),
      formats: ['cjs'],
      fileName: () => 'preload.js',
    },
    rollupOptions: {
      external: ['electron'],
    },
  },
});
