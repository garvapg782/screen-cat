import { Menu, Tray, app } from 'electron';
import { trayIcon } from './assets';
import { getSettings } from './store';
import type { StatusPayload } from '../shared/types';

let tray: Tray | null = null;

export interface TrayHandlers {
  onToggleWatching: () => void;
  onCheckNow: () => void;
  onOpenSettings: () => void;
  onQuit: () => void;
}

function describe(status: StatusPayload): string {
  if (!status.hasApiKey) return 'No API key yet';
  if (!status.watching) return 'Paused';
  const { blockedReason } = status.quota;
  return blockedReason ? `Watching (${blockedReason.toLowerCase()})` : 'Watching';
}

export function createTray(handlers: TrayHandlers, status: StatusPayload): Tray {
  tray = new Tray(trayIcon('watching'));
  tray.setToolTip('Screen Cat');
  updateTray(handlers, status);
  tray.on('double-click', handlers.onOpenSettings);
  return tray;
}

export function updateTray(handlers: TrayHandlers, status: StatusPayload): void {
  if (!tray || tray.isDestroyed()) return;

  const { usedToday, dailyCap } = status.quota;
  tray.setImage(trayIcon(status.watching ? 'watching' : 'paused'));
  tray.setToolTip(`Screen Cat - ${describe(status)}\n${usedToday}/${dailyCap} checks today`);

  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: `Screen Cat - ${describe(status)}`, enabled: false },
      { label: `${usedToday} of ${dailyCap} checks used today`, enabled: false },
      ...(status.lastError ? [{ label: `Last error: ${status.lastError}`, enabled: false }] : []),
      { type: 'separator' as const },
      {
        label: 'Watch my screen',
        type: 'checkbox' as const,
        checked: status.watching,
        enabled: status.hasApiKey,
        // Display only; the shortcut itself is registered globally in main.
        accelerator: getSettings().hotkey,
        click: handlers.onToggleWatching,
      },
      {
        label: 'Check right now',
        enabled: status.hasApiKey && status.watching,
        click: handlers.onCheckNow,
      },
      { type: 'separator' as const },
      { label: 'Settings...', click: handlers.onOpenSettings },
      { label: 'Quit Screen Cat', click: handlers.onQuit },
    ]),
  );
}

export function destroyTray(): void {
  tray?.destroy();
  tray = null;
}

app.on('will-quit', destroyTray);
