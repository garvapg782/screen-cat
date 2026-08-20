/**
 * Stub bridge for the renderer smoke test. Exposes the same shape as the real
 * preload, plus a `__test` hook so the test can push a status or a finding and
 * inspect what the renderer did with it.
 */
const { contextBridge } = require('electron');

let statusHandler = () => {};
let settingsHandler = () => {};
let findingHandler = () => {};
const calls = [];

const status = {
  state: 'idle',
  watching: true,
  hasApiKey: true,
  quota: {
    usedToday: 12,
    dailyCap: 1200,
    callsLastMinute: 1,
    rpmLimit: 10,
    nextAllowedInMs: 0,
    blockedReason: null,
  },
  lastError: null,
  lastCheckedAt: Date.now() - 8000,
  findingsToday: 3,
};

const settings = {
  model: 'gemini-3.1-flash-lite',
  pollIntervalMs: 2000,
  minCallIntervalMs: 25000,
  changeThreshold: 0.06,
  confidenceThreshold: 0.7,
  dailyCallCap: 1200,
  rpmLimit: 10,
  watching: true,
  captureWidth: 1600,
  jpegQuality: 60,
  catX: null,
  catY: null,
};

const record = (name) => (...args) => {
  calls.push(args.length > 0 ? `${name}:${JSON.stringify(args[0])}` : name);
};

contextBridge.exposeInMainWorld('screenCat', {
  getStatus: async () => status,
  onStatus: (handler) => {
    statusHandler = handler;
    return () => {};
  },
  getSettings: async () => settings,
  setSettings: async (patch) => {
    calls.push(`setSettings:${JSON.stringify(patch)}`);
    return { ...settings, ...patch };
  },
  onSettings: (handler) => {
    settingsHandler = handler;
    return () => {};
  },
  saveKey: async () => ({ ok: true, models: [{ id: 'gemini-3.1-flash-lite', label: 'Flash Lite' }] }),
  clearKey: async () => {},
  listModels: async () => [
    { id: 'gemini-3.1-flash-lite', label: 'Gemini 3.1 Flash-Lite' },
    { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash' },
  ],
  toggleWatching: async () => true,
  reviewNow: async () => {
    calls.push('reviewNow');
  },
  onFinding: (handler) => {
    findingHandler = handler;
    return () => {};
  },
  snoozeFinding: record('snoozeFinding'),
  dismissFinding: record('dismissFinding'),
  setClickThrough: record('setClickThrough'),
  setBubbleOpen: record('setBubbleOpen'),
  dragStart: record('dragStart'),
  dragMove: record('dragMove'),
  dragEnd: record('dragEnd'),
  openSettings: record('openSettings'),
  openExternal: record('openExternal'),
  quit: record('quit'),
});

contextBridge.exposeInMainWorld('__test', {
  pushStatus: (patch) => statusHandler({ ...status, ...patch }),
  pushSettings: (patch) => settingsHandler({ ...settings, ...patch }),
  pushFinding: (finding) => findingHandler(finding),
  calls: () => calls.slice(),
});
