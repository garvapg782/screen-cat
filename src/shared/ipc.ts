import type { Finding, KeyResult, ModelOption, Settings, StatusPayload } from './types';

export const CHANNELS = {
  statusGet: 'status:get',
  statusChanged: 'status:changed',
  settingsGet: 'settings:get',
  settingsSet: 'settings:set',
  settingsChanged: 'settings:changed',
  keySave: 'key:save',
  keyClear: 'key:clear',
  modelsList: 'models:list',
  watchToggle: 'watch:toggle',
  reviewNow: 'review:now',
  findingNew: 'finding:new',
  findingSnooze: 'finding:snooze',
  findingDismiss: 'finding:dismiss',
  catClickThrough: 'cat:click-through',
  catDragStart: 'cat:drag-start',
  catDragMove: 'cat:drag-move',
  catDragEnd: 'cat:drag-end',
  catBubbleOpen: 'cat:bubble-open',
  openSettings: 'window:open-settings',
  openExternal: 'shell:open-external',
  quit: 'app:quit',
} as const;

/** The surface exposed on `window.screenCat` by the preload bridge. */
export interface ScreenCatApi {
  getStatus(): Promise<StatusPayload>;
  onStatus(handler: (status: StatusPayload) => void): () => void;

  getSettings(): Promise<Settings>;
  setSettings(patch: Partial<Settings>): Promise<Settings>;
  onSettings(handler: (settings: Settings) => void): () => void;

  saveKey(key: string): Promise<KeyResult>;
  clearKey(): Promise<void>;
  listModels(): Promise<ModelOption[]>;

  toggleWatching(on?: boolean): Promise<boolean>;
  reviewNow(): Promise<void>;

  onFinding(handler: (finding: Finding) => void): () => void;
  snoozeFinding(id: string): Promise<void>;
  dismissFinding(id: string): Promise<void>;

  setClickThrough(ignore: boolean): void;
  /** Tells main a bubble is open, so it can hold off on new findings. */
  setBubbleOpen(open: boolean): void;
  dragStart(cursorX: number, cursorY: number): void;
  dragMove(cursorX: number, cursorY: number): void;
  dragEnd(): void;

  openSettings(): void;
  openExternal(url: string): void;
  quit(): void;
}
