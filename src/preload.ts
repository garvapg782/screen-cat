import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { CHANNELS, type ScreenCatApi } from './shared/ipc';
import type { Finding, KeyResult, ModelOption, Settings, StatusPayload } from './shared/types';

function subscribe<T>(channel: string, handler: (value: T) => void): () => void {
  const listener = (_event: IpcRendererEvent, value: T) => handler(value);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

const api: ScreenCatApi = {
  getStatus: () => ipcRenderer.invoke(CHANNELS.statusGet) as Promise<StatusPayload>,
  onStatus: (handler) => subscribe(CHANNELS.statusChanged, handler),

  getSettings: () => ipcRenderer.invoke(CHANNELS.settingsGet) as Promise<Settings>,
  setSettings: (patch) => ipcRenderer.invoke(CHANNELS.settingsSet, patch) as Promise<Settings>,
  onSettings: (handler) => subscribe(CHANNELS.settingsChanged, handler),

  saveKey: (key) => ipcRenderer.invoke(CHANNELS.keySave, key) as Promise<KeyResult>,
  clearKey: () => ipcRenderer.invoke(CHANNELS.keyClear) as Promise<void>,
  listModels: () => ipcRenderer.invoke(CHANNELS.modelsList) as Promise<ModelOption[]>,

  toggleWatching: (on) => ipcRenderer.invoke(CHANNELS.watchToggle, on) as Promise<boolean>,
  reviewNow: () => ipcRenderer.invoke(CHANNELS.reviewNow) as Promise<void>,

  onFinding: (handler) => subscribe<Finding>(CHANNELS.findingNew, handler),
  snoozeFinding: (id) => ipcRenderer.invoke(CHANNELS.findingSnooze, id) as Promise<void>,
  dismissFinding: (id) => ipcRenderer.invoke(CHANNELS.findingDismiss, id) as Promise<void>,

  setClickThrough: (ignore) => ipcRenderer.send(CHANNELS.catClickThrough, ignore),
  setBubbleOpen: (open) => ipcRenderer.send(CHANNELS.catBubbleOpen, open),
  dragStart: (x, y) => ipcRenderer.send(CHANNELS.catDragStart, { x, y }),
  dragMove: (x, y) => ipcRenderer.send(CHANNELS.catDragMove, { x, y }),
  dragEnd: () => ipcRenderer.send(CHANNELS.catDragEnd),

  openSettings: () => ipcRenderer.send(CHANNELS.openSettings),
  openExternal: (url) => ipcRenderer.send(CHANNELS.openExternal, url),
  quit: () => ipcRenderer.send(CHANNELS.quit),
};

contextBridge.exposeInMainWorld('screenCat', api);

export type { ModelOption };
