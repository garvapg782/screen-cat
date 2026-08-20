import { readStateFile, writeStateFile } from '../store';
import type { QuotaStatus } from '../../shared/types';

const QUOTA_FILE = 'quota.json';
const MAX_BACKOFF_MS = 15 * 60 * 1000;

interface QuotaState {
  /** Pacific-time date key, because Gemini's daily quota resets at midnight PT. */
  day: string;
  usedToday: number;
  backoffUntil: number;
  consecutive429: number;
}

const EMPTY: QuotaState = { day: '', usedToday: 0, backoffUntil: 0, consecutive429: 0 };

/** Gemini resets RPD at midnight America/Los_Angeles, not local midnight. */
export function pacificDayKey(at = Date.now()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(at));
}

export interface LimiterConfig {
  rpmLimit: number;
  dailyCap: number;
  minCallIntervalMs: number;
}

export class RateLimiter {
  private state: QuotaState;
  /** Timestamps of calls inside the trailing 60s window. */
  private recent: number[] = [];
  private lastCallAt = 0;

  constructor(private config: LimiterConfig) {
    this.state = readStateFile<QuotaState>(QUOTA_FILE, EMPTY);
    this.rollDay();
  }

  configure(config: LimiterConfig): void {
    this.config = config;
  }

  private rollDay(): void {
    const today = pacificDayKey();
    if (this.state.day !== today) {
      this.state = { ...EMPTY, day: today };
      this.persist();
    }
  }

  private persist(): void {
    writeStateFile(QUOTA_FILE, this.state);
  }

  private prune(now: number): void {
    const cutoff = now - 60_000;
    while (this.recent.length > 0 && this.recent[0]! < cutoff) this.recent.shift();
  }

  /** null when a call may go out now, otherwise why it may not. */
  private blocker(now: number, ignoreCooldown = false): { reason: string; retryInMs: number } | null {
    if (now < this.state.backoffUntil) {
      return {
        reason: 'Backing off after a rate-limit response',
        retryInMs: this.state.backoffUntil - now,
      };
    }
    if (this.state.usedToday >= this.config.dailyCap) {
      return { reason: 'Daily call budget spent', retryInMs: msUntilPacificMidnight(now) };
    }
    if (this.recent.length >= this.config.rpmLimit) {
      return {
        reason: 'Per-minute limit reached',
        retryInMs: Math.max(0, this.recent[0]! + 60_000 - now),
      };
    }
    const sinceLast = now - this.lastCallAt;
    if (!ignoreCooldown && this.lastCallAt > 0 && sinceLast < this.config.minCallIntervalMs) {
      return { reason: 'Cooling down', retryInMs: this.config.minCallIntervalMs - sinceLast };
    }
    return null;
  }

  /**
   * `ignoreCooldown` is for an explicit "check now" from the user. The daily cap
   * and per-minute ceiling still apply, because those protect the quota itself.
   */
  canCallNow(now = Date.now(), ignoreCooldown = false): boolean {
    this.rollDay();
    this.prune(now);
    return this.blocker(now, ignoreCooldown) === null;
  }

  /** Why a call cannot go out right now, for surfacing in the UI. */
  blockedReason(now = Date.now(), ignoreCooldown = false): string | null {
    this.rollDay();
    this.prune(now);
    return this.blocker(now, ignoreCooldown)?.reason ?? null;
  }

  recordCall(now = Date.now()): void {
    this.rollDay();
    this.prune(now);
    this.recent.push(now);
    this.lastCallAt = now;
    this.state.usedToday += 1;
    this.persist();
  }

  /** Exponential backoff on 429, honouring Retry-After when the API sends one. */
  record429(retryAfterMs?: number, now = Date.now()): void {
    this.state.consecutive429 += 1;
    const backoff =
      retryAfterMs ??
      Math.min(MAX_BACKOFF_MS, 60_000 * 2 ** (this.state.consecutive429 - 1));
    this.state.backoffUntil = now + backoff;
    this.persist();
  }

  recordSuccess(): void {
    if (this.state.consecutive429 === 0) return;
    this.state.consecutive429 = 0;
    this.state.backoffUntil = 0;
    this.persist();
  }

  status(now = Date.now()): QuotaStatus {
    this.rollDay();
    this.prune(now);
    const blocker = this.blocker(now);
    return {
      usedToday: this.state.usedToday,
      dailyCap: this.config.dailyCap,
      callsLastMinute: this.recent.length,
      rpmLimit: this.config.rpmLimit,
      nextAllowedInMs: blocker ? Math.ceil(blocker.retryInMs) : 0,
      blockedReason: blocker ? blocker.reason : null,
    };
  }
}

function msUntilPacificMidnight(now: number): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(new Date(now));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? '0');
  const elapsed = (get('hour') % 24) * 3600 + get('minute') * 60 + get('second');
  return (86_400 - elapsed) * 1000;
}
