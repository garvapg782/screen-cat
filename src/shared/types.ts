export type CatState = 'sleeping' | 'idle' | 'watching' | 'alert';

/** A correction the cat wants to offer, after filtering. */
export interface Finding {
  id: string;
  confidence: number;
  language: string;
  oneLiner: string;
  explanation: string;
  suggestedFix: string;
  createdAt: number;
}

export interface Settings {
  model: string;
  /** Local screenshot cadence. Costs nothing but CPU. */
  pollIntervalMs: number;
  /** Hard floor between two API calls. The main lever on daily quota burn. */
  minCallIntervalMs: number;
  /** Fraction of differing hash bits that counts as "the screen changed". */
  changeThreshold: number;
  confidenceThreshold: number;
  dailyCallCap: number;
  rpmLimit: number;
  watching: boolean;
  captureWidth: number;
  jpegQuality: number;
  /**
   * Electron accelerator for the global pause toggle. Registering a global
   * shortcut takes it away from every other app, so this is editable in
   * settings.json for anyone whose terminal or editor already claims it.
   */
  hotkey: string;
  catX: number | null;
  catY: number | null;
}

export interface QuotaStatus {
  usedToday: number;
  dailyCap: number;
  callsLastMinute: number;
  rpmLimit: number;
  /** 0 when a call could go out right now. */
  nextAllowedInMs: number;
  /** Human-readable reason the next call is blocked, or null if unblocked. */
  blockedReason: string | null;
}

export interface StatusPayload {
  state: CatState;
  watching: boolean;
  hasApiKey: boolean;
  quota: QuotaStatus;
  lastError: string | null;
  lastCheckedAt: number | null;
  findingsToday: number;
}

export interface ModelOption {
  id: string;
  label: string;
}

export type KeyResult = { ok: true; models: ModelOption[] } | { ok: false; error: string };

export const DEFAULT_SETTINGS: Settings = {
  model: 'gemini-3.1-flash-lite',
  pollIntervalMs: 2000,
  minCallIntervalMs: 25000,
  changeThreshold: 0.06,
  confidenceThreshold: 0.7,
  dailyCallCap: 1200,
  rpmLimit: 10,
  watching: false,
  captureWidth: 1600,
  jpegQuality: 60,
  hotkey: 'CommandOrControl+Shift+C',
  catX: null,
  catY: null,
};

/** Tried in order when the configured model is rejected by the API. */
export const MODEL_FALLBACKS = [
  'gemini-3.1-flash-lite',
  'gemini-flash-lite-latest',
  'gemini-2.5-flash-lite',
  'gemini-2.5-flash',
];
