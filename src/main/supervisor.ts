import { randomUUID } from 'node:crypto';
import { FindingMemory } from './ai/dedupe';
import {
  InvalidKeyError,
  RateLimitError,
  TransientError,
  reviewScreenshot,
} from './ai/geminiClient';
import { RateLimiter, pacificDayKey } from './ai/rateLimiter';
import { ScreenWatcher } from './capture/screenWatcher';
import { getSettings, loadApiKey, updateSettings } from './store';
import type { CatState, Finding, Settings, StatusPayload } from '../shared/types';

const SNOOZE_MS = 10 * 60 * 1000;
/** How long the cat keeps looking pleased with itself after a finding. */
const ALERT_LINGER_MS = 20_000;

export interface SupervisorEvents {
  onStatus: (status: StatusPayload) => void;
  onFinding: (finding: Finding) => void;
}

/**
 * Owns the watch loop: local change detection, quota gating, the API call, and
 * the filtering that decides whether the cat gets to speak.
 */
export class Supervisor {
  private readonly watcher: ScreenWatcher;
  private readonly limiter: RateLimiter;
  private readonly memory = new FindingMemory(SNOOZE_MS);

  private state: CatState = 'sleeping';
  private inFlight = false;
  private bubbleOpen = false;
  private lastError: string | null = null;
  private lastCheckedAt: number | null = null;
  private findingsToday = 0;
  private findingsDay = pacificDayKey();
  private alertTimer: NodeJS.Timeout | null = null;
  private statusTimer: NodeJS.Timeout | null = null;

  constructor(private readonly events: SupervisorEvents) {
    const settings = getSettings();
    this.watcher = new ScreenWatcher(watcherOptions(settings));
    this.limiter = new RateLimiter(limiterConfig(settings));
    this.watcher.onFrameConsidered(() => void this.considerFrame(false));
    this.watcher.onCaptureError((message) => {
      this.lastError = `Screen capture failed: ${message}`;
      this.publish();
    });
  }

  start(): void {
    // A slow heartbeat so countdowns and quota figures in the UI stay honest
    // even while nothing is happening.
    this.statusTimer ??= setInterval(() => this.publish(), 1000);
    const settings = getSettings();
    if (settings.watching && loadApiKey()) this.resumeWatching();
    else this.setState('sleeping');
    this.publish();
  }

  dispose(): void {
    this.watcher.stop();
    if (this.statusTimer) clearInterval(this.statusTimer);
    if (this.alertTimer) clearTimeout(this.alertTimer);
    this.statusTimer = null;
    this.alertTimer = null;
  }

  // ------------------------------------------------------------------ watching

  setWatching(on: boolean): boolean {
    if (on && !loadApiKey()) {
      this.lastError = 'Add a Gemini API key before watching.';
      this.publish();
      return false;
    }
    updateSettings({ watching: on });
    if (on) this.resumeWatching();
    else this.pauseWatching();
    return on;
  }

  toggleWatching(): boolean {
    return this.setWatching(!getSettings().watching);
  }

  get watching(): boolean {
    return getSettings().watching;
  }

  private resumeWatching(): void {
    this.lastError = null;
    this.watcher.configure(watcherOptions(getSettings()));
    this.watcher.start();
    this.setState('idle');
  }

  private pauseWatching(): void {
    this.watcher.stop();
    this.setState('sleeping');
  }

  applySettings(settings: Settings): void {
    this.watcher.configure(watcherOptions(settings));
    this.limiter.configure(limiterConfig(settings));
    if (settings.watching && loadApiKey() && !this.watcher.running) this.resumeWatching();
    if (!settings.watching && this.watcher.running) this.pauseWatching();
    this.publish();
  }

  /** Called when the key is added or removed so the cat wakes or sleeps. */
  refreshKeyState(): void {
    if (!loadApiKey()) {
      this.pauseWatching();
      updateSettings({ watching: false });
    }
    this.publish();
  }

  setBubbleOpen(open: boolean): void {
    this.bubbleOpen = open;
    if (!open && this.state === 'alert') this.setState(this.watching ? 'idle' : 'sleeping');
  }

  snooze(_id: string): void {
    // The finding text was already remembered when it was shown, so the ten
    // minute TTL is doing the work here. Just drop the bubble.
    this.setBubbleOpen(false);
  }

  // -------------------------------------------------------------------- review

  /** Explicit user request, so it bypasses change detection and the cooldown. */
  async reviewNow(): Promise<void> {
    await this.watcher.forceCapture();
    await this.considerFrame(true);
  }

  private async considerFrame(manual: boolean): Promise<void> {
    if (this.inFlight) return;
    if (!manual && (!this.watching || this.bubbleOpen)) return;

    const apiKey = loadApiKey();
    if (!apiKey) return;
    if (!this.limiter.canCallNow(Date.now(), manual)) return;

    const frame = this.watcher.takeDirtyFrame();
    if (!frame) return;

    const settings = getSettings();
    this.inFlight = true;
    this.limiter.recordCall();
    this.setState('watching');

    try {
      const { verdict, usedModel } = await reviewScreenshot(apiKey, settings.model, frame.jpeg);
      this.limiter.recordSuccess();
      this.lastError = null;
      this.lastCheckedAt = Date.now();
      if (usedModel !== settings.model) updateSettings({ model: usedModel });

      const finding = this.toFinding(verdict, settings);
      if (finding) this.announce(finding);
      else this.setState(this.watching ? 'idle' : 'sleeping');
    } catch (error) {
      this.handleError(error);
    } finally {
      this.inFlight = false;
      this.publish();
    }
  }

  private toFinding(
    verdict: Awaited<ReturnType<typeof reviewScreenshot>>['verdict'],
    settings: Settings,
  ): Finding | null {
    if (!verdict || !verdict.foundIssue) return null;
    if (verdict.confidence < settings.confidenceThreshold) return null;
    if (!verdict.oneLiner) return null;
    if (this.memory.isSuppressed(verdict.language, verdict.oneLiner)) return null;

    this.memory.remember(verdict.language, verdict.oneLiner);
    return {
      id: randomUUID(),
      confidence: verdict.confidence,
      language: verdict.language,
      oneLiner: verdict.oneLiner,
      explanation: verdict.explanation,
      suggestedFix: verdict.suggestedFix,
      createdAt: Date.now(),
    };
  }

  private announce(finding: Finding): void {
    if (this.findingsDay !== pacificDayKey()) {
      this.findingsDay = pacificDayKey();
      this.findingsToday = 0;
    }
    this.findingsToday += 1;
    this.setState('alert');
    this.events.onFinding(finding);

    // If the bubble is ignored, drop back to idle rather than staying alert.
    if (this.alertTimer) clearTimeout(this.alertTimer);
    this.alertTimer = setTimeout(() => {
      if (this.state === 'alert' && !this.bubbleOpen) {
        this.setState(this.watching ? 'idle' : 'sleeping');
      }
    }, ALERT_LINGER_MS);
  }

  private handleError(error: unknown): void {
    if (error instanceof RateLimitError) {
      this.limiter.record429(error.retryAfterMs);
      this.lastError = 'Gemini rate limit hit; backing off.';
    } else if (error instanceof InvalidKeyError) {
      this.lastError = 'API key was rejected. Open settings to fix it.';
      this.pauseWatching();
      updateSettings({ watching: false });
    } else if (error instanceof TransientError) {
      this.lastError = 'Gemini is temporarily unavailable.';
    } else if (error instanceof Error && error.name === 'TimeoutError') {
      this.lastError = 'Gemini took too long to answer.';
    } else {
      this.lastError = error instanceof Error ? error.message : String(error);
    }
    this.setState(this.watching ? 'idle' : 'sleeping');
  }

  // -------------------------------------------------------------------- status

  private setState(state: CatState): void {
    if (this.state === state) return;
    this.state = state;
    this.publish();
  }

  status(): StatusPayload {
    return {
      state: this.state,
      watching: this.watching,
      hasApiKey: loadApiKey() !== null,
      quota: this.limiter.status(),
      lastError: this.lastError,
      lastCheckedAt: this.lastCheckedAt,
      findingsToday: this.findingsDay === pacificDayKey() ? this.findingsToday : 0,
    };
  }

  publish(): void {
    this.events.onStatus(this.status());
  }
}

function watcherOptions(settings: Settings) {
  return {
    pollIntervalMs: settings.pollIntervalMs,
    changeThreshold: settings.changeThreshold,
    captureWidth: settings.captureWidth,
    jpegQuality: settings.jpegQuality,
  };
}

function limiterConfig(settings: Settings) {
  return {
    rpmLimit: settings.rpmLimit,
    dailyCap: settings.dailyCallCap,
    minCallIntervalMs: settings.minCallIntervalMs,
  };
}
