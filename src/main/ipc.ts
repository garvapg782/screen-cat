import { BrowserWindow, ipcMain, shell } from 'electron';
import { CHANNELS } from '../shared/ipc';
import type { Finding, KeyResult, Settings, StatusPayload } from '../shared/types';
import { InvalidKeyError, listModels } from './ai/geminiClient';
import { clearApiKey, getSettings, loadApiKey, saveApiKey, updateSettings } from './store';
import type { Supervisor } from './supervisor';
import {
  beginDrag,
  dragTo,
  endDrag,
  getCatWindow,
  setClickThrough,
} from './windows/catWindow';
import { openSettingsWindow } from './windows/settingsWindow';

function broadcast(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(channel, payload);
  }
}

export function broadcastStatus(status: StatusPayload): void {
  broadcast(CHANNELS.statusChanged, status);
}

export function sendFinding(finding: Finding): void {
  getCatWindow()?.webContents.send(CHANNELS.findingNew, finding);
}

export interface IpcDeps {
  supervisor: Supervisor;
  onQuit: () => void;
}

export function registerIpc({ supervisor, onQuit }: IpcDeps): void {
  ipcMain.handle(CHANNELS.statusGet, () => supervisor.status());
  ipcMain.handle(CHANNELS.settingsGet, () => getSettings());

  ipcMain.handle(CHANNELS.settingsSet, (_event, patch: Partial<Settings>) => {
    const settings = updateSettings(sanitiseSettings(patch));
    supervisor.applySettings(settings);
    broadcast(CHANNELS.settingsChanged, settings);
    return settings;
  });

  ipcMain.handle(CHANNELS.keySave, async (_event, key: string): Promise<KeyResult> => {
    const trimmed = (key ?? '').trim();
    if (!trimmed) return { ok: false, error: 'Paste a key first.' };
    try {
      const models = await listModels(trimmed);
      if (models.length === 0) {
        return { ok: false, error: 'That key works but exposes no usable Gemini models.' };
      }
      saveApiKey(trimmed);
      // Keep the configured model only if the key can actually reach it.
      const settings = getSettings();
      if (!models.some((m) => m.id === settings.model)) {
        const fallback = models[0];
        if (fallback) updateSettings({ model: fallback.id });
      }
      supervisor.refreshKeyState();
      broadcast(CHANNELS.settingsChanged, getSettings());
      return { ok: true, models };
    } catch (error) {
      if (error instanceof InvalidKeyError) {
        return { ok: false, error: 'Google rejected that key. Check you copied all of it.' };
      }
      const message = error instanceof Error ? error.message : String(error);
      return { ok: false, error: `Could not reach Gemini: ${message}` };
    }
  });

  ipcMain.handle(CHANNELS.keyClear, () => {
    clearApiKey();
    supervisor.refreshKeyState();
  });

  ipcMain.handle(CHANNELS.modelsList, async () => {
    const key = loadApiKey();
    if (!key) return [];
    try {
      return await listModels(key);
    } catch {
      return [];
    }
  });

  ipcMain.handle(CHANNELS.watchToggle, (_event, on?: boolean) =>
    supervisor.setWatching(on ?? !supervisor.watching),
  );

  ipcMain.handle(CHANNELS.reviewNow, () => supervisor.reviewNow());
  ipcMain.handle(CHANNELS.findingSnooze, (_event, id: string) => supervisor.snooze(id));
  ipcMain.handle(CHANNELS.findingDismiss, () => supervisor.setBubbleOpen(false));

  ipcMain.on(CHANNELS.catClickThrough, (_event, ignore: boolean) => setClickThrough(ignore));
  ipcMain.on(CHANNELS.catBubbleOpen, (_event, open: boolean) => supervisor.setBubbleOpen(open));
  ipcMain.on(CHANNELS.catDragStart, (_event, p: { x: number; y: number }) => beginDrag(p.x, p.y));
  ipcMain.on(CHANNELS.catDragMove, (_event, p: { x: number; y: number }) => dragTo(p.x, p.y));
  ipcMain.on(CHANNELS.catDragEnd, () => endDrag());

  ipcMain.on(CHANNELS.openSettings, () => openSettingsWindow());
  ipcMain.on(CHANNELS.openExternal, (_event, url: string) => {
    if (/^https:\/\//.test(url)) void shell.openExternal(url);
  });
  ipcMain.on(CHANNELS.quit, onQuit);
}

const clamp = (value: number, min: number, max: number) =>
  Math.min(Math.max(value, min), max);

/**
 * Settings arrive from a renderer, and several of them directly control how fast
 * we spend a finite daily quota. Clamp them to ranges that cannot get the user
 * rate-limited or peg the CPU.
 */
function sanitiseSettings(patch: Partial<Settings>): Partial<Settings> {
  const out: Partial<Settings> = {};
  if (typeof patch.model === 'string' && patch.model.trim()) out.model = patch.model.trim();
  if (typeof patch.pollIntervalMs === 'number') {
    out.pollIntervalMs = clamp(Math.round(patch.pollIntervalMs), 1000, 30_000);
  }
  if (typeof patch.minCallIntervalMs === 'number') {
    out.minCallIntervalMs = clamp(Math.round(patch.minCallIntervalMs), 10_000, 600_000);
  }
  if (typeof patch.changeThreshold === 'number') {
    out.changeThreshold = clamp(patch.changeThreshold, 0.005, 0.5);
  }
  if (typeof patch.confidenceThreshold === 'number') {
    out.confidenceThreshold = clamp(patch.confidenceThreshold, 0.3, 0.99);
  }
  if (typeof patch.dailyCallCap === 'number') {
    out.dailyCallCap = clamp(Math.round(patch.dailyCallCap), 10, 1500);
  }
  if (typeof patch.rpmLimit === 'number') {
    out.rpmLimit = clamp(Math.round(patch.rpmLimit), 1, 15);
  }
  if (typeof patch.captureWidth === 'number') {
    out.captureWidth = clamp(Math.round(patch.captureWidth), 800, 2560);
  }
  if (typeof patch.jpegQuality === 'number') {
    out.jpegQuality = clamp(Math.round(patch.jpegQuality), 30, 95);
  }
  if (typeof patch.watching === 'boolean') out.watching = patch.watching;
  return out;
}
