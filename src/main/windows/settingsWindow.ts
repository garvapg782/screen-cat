import { BrowserWindow } from 'electron';
import { appIcon } from '../assets';
import { attachDiagnostics } from '../diagnostics';
import { PRELOAD_PATH, rendererHtml } from '../paths';

let win: BrowserWindow | null = null;

export function openSettingsWindow(): BrowserWindow {
  if (win && !win.isDestroyed()) {
    win.show();
    win.focus();
    return win;
  }

  win = new BrowserWindow({
    width: 620,
    height: 780,
    minWidth: 520,
    minHeight: 600,
    title: 'Screen Cat',
    icon: appIcon(),
    backgroundColor: '#14121a',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  attachDiagnostics(win, 'settings');
  void win.loadFile(rendererHtml('settings'));
  win.once('ready-to-show', () => win?.show());
  win.on('closed', () => {
    win = null;
  });

  return win;
}

export function getSettingsWindow(): BrowserWindow | null {
  return win && !win.isDestroyed() ? win : null;
}
