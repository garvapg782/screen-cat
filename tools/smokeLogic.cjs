/**
 * Tests the main-process logic that decides how much of the free quota gets
 * spent. Runs under Electron because these modules touch app paths and
 * nativeImage, with userData pointed at a temp folder so the real saved state is
 * never touched.
 *
 * Run with: npm run smoke
 */
const { app, nativeImage } = require('electron');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');

const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'screen-cat-test-'));
app.setPath('userData', tempUserData);

const results = [];
let failures = 0;

function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  if (!ok) failures++;
}

function equal(name, actual, expected) {
  const ok = actual === expected;
  check(name, ok, ok ? '' : `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

/** Builds a BGRA bitmap: the left `fillCols` columns white, the rest black. */
function splitImage(width, height, fillCols) {
  const buffer = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const value = x < fillCols ? 255 : 0;
      const i = (y * width + x) * 4;
      buffer[i] = value;
      buffer[i + 1] = value;
      buffer[i + 2] = value;
      buffer[i + 3] = 255;
    }
  }
  return nativeImage.createFromBitmap(buffer, { width, height });
}

/**
 * Two near-black shades on a dark background, standing in for dark-theme code.
 * Both sit below the frame mean, so an average hash sees no difference at all.
 */
function lowContrastImage(width, height, barOffset) {
  const buffer = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const onBar = x >= barOffset && x < barOffset + 180;
      const value = onBar ? 56 : 24;
      const i = (y * width + x) * 4;
      buffer[i] = value;
      buffer[i + 1] = value;
      buffer[i + 2] = value;
      buffer[i + 3] = 255;
    }
  }
  return nativeImage.createFromBitmap(buffer, { width, height });
}

app.whenReady().then(() => {
  const { RateLimiter, pacificDayKey } = require('../dist/main/ai/rateLimiter.js');
  const { FindingMemory } = require('../dist/main/ai/dedupe.js');
  const { fingerprint, changedFraction } = require('../dist/main/capture/screenWatcher.js');

  // ------------------------------------------------------------- change detection
  {
    const base = fingerprint(splitImage(512, 512, 256));
    const same = fingerprint(splitImage(512, 512, 256));
    const nudged = fingerprint(splitImage(512, 512, 264));
    const halfMoved = fingerprint(splitImage(512, 512, 384));
    const allWhite = fingerprint(splitImage(512, 512, 512));
    const allBlack = fingerprint(splitImage(512, 512, 0));

    equal('an unchanged screen scores zero', changedFraction(base, same), 0);

    const small = changedFraction(base, nudged);
    check('a small edit is detected but scores low', small > 0 && small < 0.05, small.toFixed(4));

    const medium = changedFraction(base, halfMoved);
    check('a quarter of the screen scores about a quarter',
      medium > 0.2 && medium < 0.3, medium.toFixed(4));

    const big = changedFraction(allWhite, allBlack);
    check('replacing the whole screen scores one', big > 0.99, big.toFixed(4));

    check(
      'the default threshold skips small edits and catches real ones',
      small < 0.06 && medium >= 0.06 && big >= 0.06,
      `small=${small.toFixed(4)} medium=${medium.toFixed(4)} big=${big.toFixed(4)}`,
    );

    // Dark text on a dark theme: the case an average hash cannot see, because
    // neither shade crosses the frame's overall mean.
    const darkA = fingerprint(lowContrastImage(512, 512, 0));
    const darkB = fingerprint(lowContrastImage(512, 512, 200));
    const darkDelta = changedFraction(darkA, darkB);
    check('low-contrast changes are still visible', darkDelta > 0.1, darkDelta.toFixed(4));
  }

  // -------------------------------------------------------------- rate limiting
  {
    const t0 = Date.UTC(2026, 7, 20, 18, 0, 0);
    const limiter = new RateLimiter({ rpmLimit: 3, dailyCap: 5, minCallIntervalMs: 10_000 });

    check('a fresh limiter allows a call', limiter.canCallNow(t0));
    limiter.recordCall(t0);

    equal('cooldown blocks the next call', limiter.blockedReason(t0 + 5000), 'Cooling down');
    check('check now bypasses the cooldown', limiter.canCallNow(t0 + 5000, true));
    check('cooldown expires', limiter.canCallNow(t0 + 10_000));

    limiter.recordCall(t0 + 10_000);
    limiter.recordCall(t0 + 20_000);
    equal(
      'per-minute ceiling blocks even a manual check',
      limiter.blockedReason(t0 + 30_000, true),
      'Per-minute limit reached',
    );
    check('the minute window slides', limiter.canCallNow(t0 + 61_000, true));

    limiter.recordCall(t0 + 61_000);
    limiter.recordCall(t0 + 71_000);
    equal(
      'daily cap blocks further calls',
      limiter.blockedReason(t0 + 200_000, true),
      'Daily call budget spent',
    );
    equal('usage is counted', limiter.status(t0 + 200_000).usedToday, 5);

    const revived = new RateLimiter({ rpmLimit: 3, dailyCap: 5, minCallIntervalMs: 10_000 });
    equal(
      'daily usage survives a restart',
      revived.status().usedToday,
      pacificDayKey() === pacificDayKey(t0) ? 5 : 0,
    );
  }

  // ---------------------------------------------------------------- 429 backoff
  {
    const t0 = Date.now();
    const limiter = new RateLimiter({ rpmLimit: 10, dailyCap: 1000, minCallIntervalMs: 1000 });
    limiter.record429(undefined, t0);
    equal(
      'a 429 triggers backoff',
      limiter.blockedReason(t0 + 30_000, true),
      'Backing off after a rate-limit response',
    );
    check('backoff clears after a minute', limiter.canCallNow(t0 + 61_000, true));

    limiter.record429(undefined, t0);
    limiter.record429(undefined, t0);
    check(
      'repeated 429s back off exponentially',
      !limiter.canCallNow(t0 + 121_000, true) && limiter.canCallNow(t0 + 241_000, true),
      `nextAllowedInMs=${limiter.status(t0).nextAllowedInMs}`,
    );

    limiter.record429(5000, t0);
    check('a server-supplied delay is honoured', limiter.canCallNow(t0 + 6000, true));

    limiter.record429(60_000, t0);
    limiter.recordSuccess();
    check('a success clears the backoff', limiter.canCallNow(t0 + 1000, true));
  }

  // --------------------------------------------------------------------- dedupe
  {
    const t0 = Date.now();
    const memory = new FindingMemory(1000);
    const say = 'Line 42 compares with == instead of ===';

    check('a new finding is not suppressed', !memory.isSuppressed('ts', say, t0));
    memory.remember('ts', say, 1000, t0);
    check('the same finding is suppressed', memory.isSuppressed('ts', say, t0 + 500));
    check(
      'the same mistake on another line is suppressed',
      memory.isSuppressed('ts', 'Line 87 compares with == instead of ===', t0 + 500),
    );
    check(
      'a different mistake still gets through',
      !memory.isSuppressed('ts', 'Missing await on fetchUser call', t0 + 500),
    );
    check(
      'the same text in another language gets through',
      !memory.isSuppressed('python', say, t0 + 500),
    );
    check('suppression expires', !memory.isSuppressed('ts', say, t0 + 1500));
  }

  console.log('');
  for (const { name, ok, detail } of results) {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `\n        ${detail}` : ''}`);
  }
  console.log(`\n${results.length - failures}/${results.length} checks passed`);

  fs.rmSync(tempUserData, { recursive: true, force: true });
  app.exit(failures === 0 ? 0 : 1);
});
