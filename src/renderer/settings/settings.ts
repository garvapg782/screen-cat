import { CAT_SPRITES } from '../sprites.generated';
import type { ModelOption, Settings, StatusPayload } from '../../shared/types';
import type { ScreenCatApi } from '../../shared/ipc';

declare global {
  interface Window {
    screenCat: ScreenCatApi;
  }
}

const api = window.screenCat;
const STUDIO_URL = 'https://aistudio.google.com/apikey';

function need<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing element #${id}`);
  return node as T;
}

const ui = {
  heroCat: need<HTMLImageElement>('hero-cat'),
  heroStatus: need<HTMLParagraphElement>('hero-status'),
  toggleWatching: need<HTMLButtonElement>('toggle-watching'),
  studioLink: need<HTMLAnchorElement>('studio-link'),
  apiKey: need<HTMLInputElement>('api-key'),
  saveKey: need<HTMLButtonElement>('save-key'),
  clearKey: need<HTMLButtonElement>('clear-key'),
  keyMessage: need<HTMLParagraphElement>('key-message'),
  meterFill: need<HTMLDivElement>('meter-fill'),
  statUsed: need<HTMLElement>('stat-used'),
  statFindings: need<HTMLElement>('stat-findings'),
  statLast: need<HTMLElement>('stat-last'),
  statBlocked: need<HTMLElement>('stat-blocked'),
  model: need<HTMLSelectElement>('model'),
  interval: need<HTMLInputElement>('interval'),
  intervalValue: need<HTMLElement>('interval-value'),
  intervalHint: need<HTMLElement>('interval-hint'),
  cap: need<HTMLInputElement>('cap'),
  capValue: need<HTMLElement>('cap-value'),
  confidence: need<HTMLInputElement>('confidence'),
  confidenceValue: need<HTMLElement>('confidence-value'),
  change: need<HTMLInputElement>('change'),
  changeValue: need<HTMLElement>('change-value'),
};

let settings: Settings | null = null;
let status: StatusPayload | null = null;

// ------------------------------------------------------------------- rendering

function setMessage(text: string, tone: 'good' | 'bad' | 'busy' | '' = ''): void {
  ui.keyMessage.textContent = text;
  ui.keyMessage.dataset.tone = tone;
}

function heroLine(value: StatusPayload): string {
  if (!value.hasApiKey) return 'Add a free Gemini API key to get started.';
  if (!value.watching) return 'Curled up asleep. Nothing is being captured.';
  switch (value.state) {
    case 'watching':
      return 'Taking a look at your screen right now.';
    case 'alert':
      return 'Just spotted something worth mentioning.';
    default:
      return 'Watching for bugs in whatever code is on screen.';
  }
}

function relativeTime(at: number | null): string {
  if (!at) return 'never';
  const seconds = Math.round((Date.now() - at) / 1000);
  if (seconds < 5) return 'just now';
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  return `${Math.floor(minutes / 60)}h ago`;
}

/**
 * Translates the minimum gap between calls into how long the daily budget will
 * actually last, which is the number people care about.
 */
function intervalHint(seconds: number, dailyCap: number): string {
  const perHour = Math.floor(3600 / seconds);
  const hours = perHour > 0 ? dailyCap / perHour : 0;
  const rounded = hours >= 10 ? Math.round(hours) : Math.round(hours * 10) / 10;
  return `At most ${perHour} checks an hour, so today's budget covers about ${rounded} hours of watching.`;
}

function renderStatus(value: StatusPayload): void {
  status = value;
  ui.heroCat.src = CAT_SPRITES[value.state] ?? CAT_SPRITES.idle;
  ui.heroStatus.textContent = heroLine(value);

  ui.toggleWatching.textContent = value.watching ? 'Take a nap' : 'Watch my screen';
  ui.toggleWatching.disabled = !value.hasApiKey;

  const { usedToday, dailyCap, blockedReason } = value.quota;
  ui.meterFill.style.width = `${Math.min(100, dailyCap > 0 ? (usedToday / dailyCap) * 100 : 0)}%`;
  ui.statUsed.textContent = `${usedToday} / ${dailyCap}`;
  ui.statFindings.textContent = String(value.findingsToday);
  ui.statLast.textContent = relativeTime(value.lastCheckedAt);
  ui.statBlocked.textContent = !value.hasApiKey
    ? 'no key'
    : !value.watching
      ? 'paused'
      : (blockedReason ?? 'ready');

  ui.clearKey.disabled = !value.hasApiKey;
  if (value.lastError) setMessage(value.lastError, 'bad');
}

function renderSettings(value: Settings): void {
  settings = value;

  const intervalSeconds = Math.round(value.minCallIntervalMs / 1000);
  ui.interval.value = String(intervalSeconds);
  ui.intervalValue.textContent = `${intervalSeconds}s`;
  ui.intervalHint.textContent = intervalHint(intervalSeconds, value.dailyCallCap);

  ui.cap.value = String(value.dailyCallCap);
  ui.capValue.textContent = String(value.dailyCallCap);

  const confidencePercent = Math.round(value.confidenceThreshold * 100);
  ui.confidence.value = String(confidencePercent);
  ui.confidenceValue.textContent = `${confidencePercent}%`;

  const changePercent = Math.round(value.changeThreshold * 100);
  ui.change.value = String(Math.max(1, changePercent));
  ui.changeValue.textContent = `${Math.max(1, changePercent)}%`;

  ensureModelOption(value.model);
  ui.model.value = value.model;
}

function ensureModelOption(id: string): void {
  if ([...ui.model.options].some((option) => option.value === id)) return;
  const option = document.createElement('option');
  option.value = id;
  option.textContent = id;
  ui.model.append(option);
}

function renderModels(models: ModelOption[]): void {
  const current = settings?.model ?? ui.model.value;
  ui.model.replaceChildren();
  for (const model of models) {
    const option = document.createElement('option');
    option.value = model.id;
    option.textContent = model.label === model.id ? model.id : `${model.label} (${model.id})`;
    ui.model.append(option);
  }
  if (current) {
    ensureModelOption(current);
    ui.model.value = current;
  }
}

// ------------------------------------------------------------------- behaviour

function patch(update: Partial<Settings>): void {
  void api.setSettings(update).then(renderSettings);
}

ui.studioLink.addEventListener('click', (event) => {
  event.preventDefault();
  api.openExternal(STUDIO_URL);
});

ui.saveKey.addEventListener('click', async () => {
  const key = ui.apiKey.value.trim();
  if (!key) {
    setMessage('Paste a key first.', 'bad');
    return;
  }
  ui.saveKey.disabled = true;
  setMessage('Checking that key with Google...', 'busy');
  try {
    const result = await api.saveKey(key);
    if (result.ok) {
      ui.apiKey.value = '';
      renderModels(result.models);
      setMessage(
        `Key saved. ${result.models.length} models available. You can start watching now.`,
        'good',
      );
      void api.getSettings().then(renderSettings);
    } else {
      setMessage(result.error, 'bad');
    }
  } finally {
    ui.saveKey.disabled = false;
  }
});

ui.apiKey.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') ui.saveKey.click();
});

ui.clearKey.addEventListener('click', async () => {
  await api.clearKey();
  ui.model.replaceChildren();
  setMessage('Key removed. The cat is asleep until you add another.', '');
});

ui.toggleWatching.addEventListener('click', () => {
  void api.toggleWatching(!(status?.watching ?? false));
});

ui.model.addEventListener('change', () => patch({ model: ui.model.value }));

ui.interval.addEventListener('input', () => {
  const seconds = Number(ui.interval.value);
  ui.intervalValue.textContent = `${seconds}s`;
  ui.intervalHint.textContent = intervalHint(seconds, settings?.dailyCallCap ?? 1200);
});
ui.interval.addEventListener('change', () =>
  patch({ minCallIntervalMs: Number(ui.interval.value) * 1000 }),
);

ui.cap.addEventListener('input', () => {
  ui.capValue.textContent = ui.cap.value;
  ui.intervalHint.textContent = intervalHint(Number(ui.interval.value), Number(ui.cap.value));
});
ui.cap.addEventListener('change', () => patch({ dailyCallCap: Number(ui.cap.value) }));

ui.confidence.addEventListener('input', () => {
  ui.confidenceValue.textContent = `${ui.confidence.value}%`;
});
ui.confidence.addEventListener('change', () =>
  patch({ confidenceThreshold: Number(ui.confidence.value) / 100 }),
);

ui.change.addEventListener('input', () => {
  ui.changeValue.textContent = `${ui.change.value}%`;
});
ui.change.addEventListener('change', () =>
  patch({ changeThreshold: Number(ui.change.value) / 100 }),
);

// ----------------------------------------------------------------------- start

api.onStatus(renderStatus);
api.onSettings(renderSettings);

void api.getSettings().then(renderSettings);
void api.getStatus().then((initial) => {
  renderStatus(initial);
  if (!initial.hasApiKey) {
    ui.apiKey.focus();
    setMessage('');
  }
});
void api.listModels().then((models) => {
  if (models.length > 0) renderModels(models);
});

// Keeps the "last check" line honest without a status push.
window.setInterval(() => {
  if (status) ui.statLast.textContent = relativeTime(status.lastCheckedAt);
}, 5000);
