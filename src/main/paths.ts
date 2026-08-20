import { join } from 'node:path';

/**
 * Resolved once, from a module that always compiles to `dist/main/`, so callers
 * nested deeper (like `dist/main/windows/`) cannot get the depth wrong.
 */
const DIST_ROOT = join(__dirname, '..');

export const PRELOAD_PATH = join(DIST_ROOT, 'preload.js');

export function rendererHtml(name: 'cat' | 'settings'): string {
  return join(DIST_ROOT, 'renderer', name, 'index.html');
}
