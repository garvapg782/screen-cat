import { app, safeStorage } from 'electron';
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_SETTINGS, type Settings } from '../shared/types';

const SETTINGS_FILE = 'settings.json';
const KEY_FILE = 'apikey.bin';

function userDataPath(name: string): string {
  const dir = app.getPath('userData');
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  return join(dir, name);
}

function readJson<T>(file: string, fallback: T): T {
  try {
    const path = userDataPath(file);
    if (!existsSync(path)) return fallback;
    return { ...fallback, ...(JSON.parse(readFileSync(path, 'utf8')) as object) };
  } catch {
    return fallback;
  }
}

function writeJson(file: string, value: unknown): void {
  writeFileSync(userDataPath(file), JSON.stringify(value, null, 2), 'utf8');
}

let settings: Settings | null = null;

export function getSettings(): Settings {
  settings ??= readJson<Settings>(SETTINGS_FILE, DEFAULT_SETTINGS);
  return settings;
}

export function updateSettings(patch: Partial<Settings>): Settings {
  settings = { ...getSettings(), ...patch };
  writeJson(SETTINGS_FILE, settings);
  return settings;
}

/**
 * The key is encrypted with the OS keyring via safeStorage. When that is
 * unavailable we still persist it, because a companion app that forgets its key
 * on every launch is useless, but the caller is told so it can warn the user.
 */
export function saveApiKey(key: string): { encrypted: boolean } {
  const path = userDataPath(KEY_FILE);
  if (safeStorage.isEncryptionAvailable()) {
    writeFileSync(path, safeStorage.encryptString(key));
    return { encrypted: true };
  }
  writeFileSync(path, Buffer.concat([Buffer.from('plain:'), Buffer.from(key, 'utf8')]));
  return { encrypted: false };
}

export function loadApiKey(): string | null {
  try {
    const path = userDataPath(KEY_FILE);
    if (!existsSync(path)) return null;
    const raw = readFileSync(path);
    if (raw.subarray(0, 6).toString() === 'plain:') return raw.subarray(6).toString('utf8');
    return safeStorage.decryptString(raw) || null;
  } catch {
    return null;
  }
}

export function clearApiKey(): void {
  const path = userDataPath(KEY_FILE);
  if (existsSync(path)) rmSync(path);
}

export function hasApiKey(): boolean {
  return loadApiKey() !== null;
}

export { readJson as readStateFile, writeJson as writeStateFile };
