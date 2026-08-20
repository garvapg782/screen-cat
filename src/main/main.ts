import { app, globalShortcut } from 'electron';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { attachDiagnostics } from './diagnostics';
import { broadcastStatus, registerIpc, sendFinding } from './ipc';
import { Supervisor } from './supervisor';
import { createTray, updateTray, type TrayHandlers } from './tray';
import { getSettings, hasApiKey, saveApiKey } from './store';
import { createCatWindow, reassertOnTop } from './windows/catWindow';
import { openSettingsWindow } from './windows/settingsWindow';
import type { StatusPayload } from '../shared/types';

const ON_TOP_INTERVAL_MS = 5000;

// A second instance would fight the first one over the tray icon and the
// screenshot loop, so hand focus back to the original and exit.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  void main();
}

async function main(): Promise<void> {
  let supervisor: Supervisor | null = null;
  let trayHandlers: TrayHandlers | null = null;
  let onTopTimer: NodeJS.Timeout | null = null;
  let quitting = false;

  const quit = () => {
    quitting = true;
    supervisor?.dispose();
    if (onTopTimer) clearInterval(onTopTimer);
    globalShortcut.unregisterAll();
    app.quit();
  };

  app.on('second-instance', () => openSettingsWindow());
  app.on('window-all-closed', () => {
    // The cat lives in the tray, so closing the settings window is not a quit.
    if (!quitting) return;
    app.quit();
  });

  await app.whenReady();

  seedKeyFromEnvironment();

  const handleStatus = (status: StatusPayload) => {
    broadcastStatus(status);
    if (trayHandlers) updateTray(trayHandlers, status);
  };

  supervisor = new Supervisor({
    onStatus: handleStatus,
    onFinding: (finding) => sendFinding(finding),
  });

  trayHandlers = {
    onToggleWatching: () => supervisor?.toggleWatching(),
    onCheckNow: () => void supervisor?.reviewNow(),
    onOpenSettings: () => openSettingsWindow(),
    onQuit: quit,
  };

  registerIpc({ supervisor, onQuit: quit });
  attachDiagnostics(createCatWindow(), 'cat');
  createTray(trayHandlers, supervisor.status());

  // A global shortcut takes the combination away from every other app, so a
  // clash is the user's problem to see rather than something to swallow.
  const hotkey = getSettings().hotkey;
  try {
    if (!globalShortcut.register(hotkey, () => supervisor?.toggleWatching())) {
      console.warn(`Could not register ${hotkey}; another app already owns it.`);
    }
  } catch (error) {
    console.warn(`Invalid hotkey ${hotkey} in settings.json:`, error);
  }

  // Windows silently demotes always-on-top windows when another app goes
  // full-screen, so the cat re-asserts itself on a slow timer.
  onTopTimer = setInterval(reassertOnTop, ON_TOP_INTERVAL_MS);

  supervisor.start();

  // First run has nothing configured, so send the user somewhere useful.
  if (!hasApiKey()) openSettingsWindow();
}

/**
 * Development convenience: GEMINI_API_KEY, either exported in the shell or put
 * in a local .env, seeds the store on first run so there is no manual paste in
 * the loop while iterating. An already-saved key always wins.
 */
function seedKeyFromEnvironment(): void {
  if (hasApiKey()) return;
  const key = (process.env.GEMINI_API_KEY ?? readDotEnvKey())?.trim();
  if (key) saveApiKey(key);
}

function readDotEnvKey(): string | undefined {
  try {
    const contents = readFileSync(join(app.getAppPath(), '.env'), 'utf8');
    return /^\s*GEMINI_API_KEY\s*=\s*(.+?)\s*$/m.exec(contents)?.[1]?.replace(/^["']|["']$/g, '');
  } catch {
    return undefined;
  }
}
