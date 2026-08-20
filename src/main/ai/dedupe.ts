const DEFAULT_TTL_MS = 10 * 60 * 1000;

/**
 * Staring at the same buggy line for ten minutes should not produce the same
 * advice ten times. Findings are keyed on their normalised text so near-identical
 * phrasings collapse together.
 */
export class FindingMemory {
  private seen = new Map<string, number>();

  constructor(private ttlMs = DEFAULT_TTL_MS) {}

  private static key(language: string, oneLiner: string): string {
    const text = `${language}|${oneLiner}`
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
    // Collapse digits so "line 42" and "line 43" of the same mistake match.
    return text.replace(/\b\d+\b/g, '#');
  }

  private sweep(now: number): void {
    for (const [key, expiry] of this.seen) {
      if (expiry <= now) this.seen.delete(key);
    }
  }

  isSuppressed(language: string, oneLiner: string, now = Date.now()): boolean {
    this.sweep(now);
    return this.seen.has(FindingMemory.key(language, oneLiner));
  }

  remember(language: string, oneLiner: string, ttlMs = this.ttlMs, now = Date.now()): void {
    this.seen.set(FindingMemory.key(language, oneLiner), now + ttlMs);
  }

  clear(): void {
    this.seen.clear();
  }
}
