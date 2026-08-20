import { app, type BrowserWindow } from 'electron';

export const IS_DEV = process.argv.includes('--dev') || !app.isPackaged;

interface ConsoleDetails {
  level?: string | number;
  message?: string;
  sourceId?: string;
  lineNumber?: number;
}

/**
 * Renderer failures in a transparent, frameless overlay are invisible: there is
 * no console to open and a thrown error just leaves an empty window. Forwarding
 * them to the terminal is the only practical way to debug the cat.
 */
export function attachDiagnostics(win: BrowserWindow, label: string): void {
  const { webContents } = win;

  webContents.on('console-message', (...args: unknown[]) => {
    if (!IS_DEV) return;
    const details = args[0] as ConsoleDetails | undefined;
    // The signature changed across Electron versions: newer builds pass a
    // details object, older ones pass (event, level, message, line, source).
    const message =
      typeof details?.message === 'string' ? details.message : String(args[2] ?? '');
    if (message) console.log(`[${label}] ${message}`);
  });

  webContents.on('preload-error', (_event, preloadPath, error) => {
    console.error(`[${label}] preload failed (${preloadPath}):`, error);
  });

  webContents.on('did-fail-load', (_event, code, description, url) => {
    console.error(`[${label}] failed to load ${url}: ${description} (${code})`);
  });

  webContents.on('render-process-gone', (_event, details) => {
    console.error(`[${label}] render process gone: ${details.reason}`);
  });
}
