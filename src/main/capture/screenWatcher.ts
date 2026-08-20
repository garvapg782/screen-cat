import { desktopCapturer, screen, type NativeImage } from 'electron';

const GRID_SIDE = 64;
const GRID_CELLS = GRID_SIDE * GRID_SIDE;
/** Ignore per-cell wobble below this, so resampling noise is not "a change". */
const CELL_DELTA = 12;

/**
 * Reduces a screenshot to a grid of grayscale cells. On a 1600x900 capture each
 * cell covers roughly one character, which is the granularity we care about.
 *
 * An average hash was the obvious choice here, but it only records whether a
 * cell sits above or below the frame's overall mean. That makes it blind to
 * low-contrast edits, exactly the dark-text-on-dark-theme case this app spends
 * most of its time looking at. Comparing cells directly avoids that.
 */
export function fingerprint(image: NativeImage): Uint8Array {
  const small = image.resize({ width: GRID_SIDE, height: GRID_SIDE, quality: 'good' });
  const bitmap = small.toBitmap(); // BGRA, 4 bytes per pixel
  const cells = new Uint8Array(GRID_CELLS);
  for (let i = 0; i < GRID_CELLS; i++) {
    const o = i * 4;
    // Rec. 601 luma, on BGRA byte order.
    cells[i] = (bitmap[o + 2]! * 299 + bitmap[o + 1]! * 587 + bitmap[o]! * 114) / 1000;
  }
  return cells;
}

/** The fraction of the screen that visibly changed, from 0 to 1. */
export function changedFraction(a: Uint8Array, b: Uint8Array): number {
  let changed = 0;
  for (let i = 0; i < a.length; i++) {
    if (Math.abs(a[i]! - b[i]!) > CELL_DELTA) changed++;
  }
  return changed / a.length;
}

export interface WatcherOptions {
  pollIntervalMs: number;
  changeThreshold: number;
  captureWidth: number;
  jpegQuality: number;
}

export interface DirtyFrame {
  jpeg: Buffer;
  /** How much of the screen changed since the last frame we looked at. */
  distance: number;
  capturedAt: number;
}

/**
 * Polls the primary display, tracking whether anything meaningful changed.
 * It never sends anything itself: the caller pulls a frame only when it has
 * quota to spend, so a busy screen during a cooldown does not waste calls.
 */
export class ScreenWatcher {
  private timer: NodeJS.Timeout | null = null;
  private lastPrint: Uint8Array | null = null;
  private latest: NativeImage | null = null;
  private dirty = false;
  private dirtyDistance = 0;
  private capturedAt = 0;
  private capturing = false;
  private onTick: (() => void) | null = null;
  private onError: ((message: string) => void) | null = null;

  constructor(private options: WatcherOptions) {}

  configure(options: WatcherOptions): void {
    const restart = this.timer !== null && options.pollIntervalMs !== this.options.pollIntervalMs;
    this.options = options;
    if (restart) {
      this.stop();
      this.start();
    }
  }

  onFrameConsidered(handler: () => void): void {
    this.onTick = handler;
  }

  onCaptureError(handler: (message: string) => void): void {
    this.onError = handler;
  }

  get running(): boolean {
    return this.timer !== null;
  }

  start(): void {
    if (this.timer) return;
    void this.tick();
    this.timer = setInterval(() => void this.tick(), this.options.pollIntervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.lastPrint = null;
    this.latest = null;
    this.dirty = false;
  }

  private async tick(): Promise<void> {
    if (this.capturing) return;
    this.capturing = true;
    try {
      const image = await this.capture();
      if (!image || image.isEmpty()) return;
      const print = fingerprint(image);
      // The first frame counts as a full change so the cat looks once on wake.
      const distance = this.lastPrint ? changedFraction(this.lastPrint, print) : 1;
      this.lastPrint = print;
      this.latest = image;
      this.capturedAt = Date.now();
      if (distance >= this.options.changeThreshold) {
        this.dirty = true;
        this.dirtyDistance = Math.max(this.dirtyDistance, distance);
      }
      this.onTick?.();
    } catch (error) {
      this.onError?.(error instanceof Error ? error.message : String(error));
    } finally {
      this.capturing = false;
    }
  }

  private async capture(): Promise<NativeImage | null> {
    const { width, height } = screen.getPrimaryDisplay().size;
    const targetWidth = Math.min(this.options.captureWidth, width);
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: {
        width: targetWidth,
        height: Math.round((height / width) * targetWidth),
      },
      fetchWindowIcons: false,
    });
    return sources[0]?.thumbnail ?? null;
  }

  /**
   * Grabs a frame immediately and marks it worth sending regardless of how
   * little changed. Used by "check right now", which also works while paused.
   */
  async forceCapture(): Promise<void> {
    await this.tick();
    if (this.latest) {
      this.dirty = true;
      this.dirtyDistance = Math.max(this.dirtyDistance, 1);
    }
  }

  /**
   * Hands over the freshest frame and clears the dirty flag. JPEG encoding is
   * deferred to here so we never pay for it on an unchanged screen.
   */
  takeDirtyFrame(): DirtyFrame | null {
    if (!this.dirty || !this.latest) return null;
    const jpeg = this.latest.toJPEG(this.options.jpegQuality);
    const frame: DirtyFrame = { jpeg, distance: this.dirtyDistance, capturedAt: this.capturedAt };
    this.dirty = false;
    this.dirtyDistance = 0;
    return frame;
  }
}
