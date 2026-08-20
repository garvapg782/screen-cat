/**
 * End-to-end test of the watch loop: capture, quota gating, the API call, and
 * the filtering that decides whether the cat gets to speak.
 *
 * This is the only test that captures the screen for real, because that is the
 * behaviour under test. The image is sent to a stub HTTP server on 127.0.0.1,
 * nothing is written to disk, and userData points at a temp folder so real
 * saved state is untouched.
 *
 * Run with: npm run smoke
 */
const { app } = require('electron');
const http = require('node:http');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');

const tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'screen-cat-sup-'));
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

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let handler = () => ({ status: 200, body: {} });
let requestCount = 0;
let lastImageBytes = 0;

const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (chunk) => (raw += chunk));
  req.on('end', () => {
    requestCount++;
    if (raw) {
      const body = JSON.parse(raw);
      const image = body.contents?.[0]?.parts?.find((p) => p.inline_data);
      if (image) lastImageBytes = Buffer.from(image.inline_data.data, 'base64').length;
    }
    const { status, body } = handler();
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  });
});

function verdict(payload) {
  return {
    status: 200,
    body: { candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }] },
  };
}

const BUG = {
  found_issue: true,
  confidence: 0.9,
  language: 'typescript',
  one_liner: 'Line 42 compares with == instead of ===',
  explanation: 'Loose equality coerces the operands, so "0" matches zero.',
  suggested_fix: 'if (count === total) {',
};

server.listen(0, '127.0.0.1', () => {
  process.env.SCREEN_CAT_API_ROOT = `http://127.0.0.1:${server.address().port}/v1beta`;

  app.whenReady().then(async () => {
    const store = require('../dist/main/store.js');
    const { Supervisor } = require('../dist/main/supervisor.js');

    store.saveApiKey('test-key');
    store.updateSettings({
      watching: false,
      // Long enough that the background poll never fires during the test; the
      // loop is driven explicitly instead.
      pollIntervalMs: 30_000,
      minCallIntervalMs: 1000,
      confidenceThreshold: 0.7,
      dailyCallCap: 50,
      rpmLimit: 10,
      captureWidth: 1024,
    });

    const findings = [];
    const statuses = [];
    const supervisor = new Supervisor({
      onStatus: (s) => statuses.push(s),
      onFinding: (f) => findings.push(f),
    });
    supervisor.start();

    equal('starts asleep with no watching', supervisor.status().state, 'sleeping');
    equal('sees the saved key', supervisor.status().hasApiKey, true);

    // ------------------------------------------------- a confident bug is announced
    handler = () => verdict(BUG);
    await supervisor.reviewNow();

    equal('one request went out', requestCount, 1);
    check('a real screenshot was sent', lastImageBytes > 5000, `${lastImageBytes} bytes`);
    equal('the finding reached the cat', findings.length, 1);
    equal('the one-liner survived the round trip', findings[0]?.oneLiner, BUG.one_liner);
    equal('the fix survived the round trip', findings[0]?.suggestedFix, BUG.suggested_fix);
    check('the finding has an id', Boolean(findings[0]?.id));
    equal('the cat is alerting', supervisor.status().state, 'alert');
    equal('the check was counted', supervisor.status().quota.usedToday, 1);
    equal('the finding was counted', supervisor.status().findingsToday, 1);

    // --------------------------------------------------- the same bug is not repeated
    supervisor.setBubbleOpen(false);
    await supervisor.reviewNow();
    equal('a second request went out', requestCount, 2);
    equal('the repeated finding is suppressed', findings.length, 1);
    equal('and the cat goes back to sleep', supervisor.status().state, 'sleeping');

    // ------------------------------------------------------- low confidence is ignored
    handler = () => verdict({ ...BUG, confidence: 0.4, one_liner: 'Maybe an off-by-one here' });
    await supervisor.reviewNow();
    equal('a third request went out', requestCount, 3);
    equal('an unconfident guess is discarded', findings.length, 1);

    // ------------------------------------------------------------ a clean screen is quiet
    handler = () => verdict({ found_issue: false, confidence: 0.2, one_liner: '' });
    await supervisor.reviewNow();
    equal('a clean verdict says nothing', findings.length, 1);

    // ------------------------------------------------------------------- watching state
    supervisor.setWatching(true);
    equal('watching wakes the cat', supervisor.status().state, 'idle');
    equal('watching is persisted', store.getSettings().watching, true);
    supervisor.setWatching(false);
    equal('pausing puts it back to sleep', supervisor.status().state, 'sleeping');
    equal('pausing is persisted', store.getSettings().watching, false);

    // -------------------------------------------------------------- the daily cap holds
    const before = requestCount;
    store.updateSettings({ dailyCallCap: 4 });
    supervisor.applySettings(store.getSettings());
    handler = () => verdict(BUG);
    await supervisor.reviewNow();
    equal('no request is made once the budget is spent', requestCount, before);
    equal('the reason is reported', supervisor.status().quota.blockedReason, 'Daily call budget spent');

    // The remaining cases run through the automatic path rather than an explicit
    // check, so the failure has to be armed before watching is switched on:
    // enabling it captures a frame straight away, and a check already in flight
    // makes a concurrent manual one a no-op.
    store.updateSettings({ dailyCallCap: 50, minCallIntervalMs: 1 });
    supervisor.applySettings(store.getSettings());

    // ------------------------------------------------------------- a rejected key stops it
    handler = () => ({
      status: 400,
      body: { error: { message: 'API key not valid. Please pass a valid API key.' } },
    });
    supervisor.setWatching(true);
    await wait(700);

    equal('a rejected key stops watching', store.getSettings().watching, false);
    equal('and the cat sleeps', supervisor.status().state, 'sleeping');
    check('and the reason is user-readable',
      /API key was rejected/.test(supervisor.status().lastError ?? ''),
      String(supervisor.status().lastError));

    // ------------------------------------------------------------------- rate limiting
    handler = () => ({
      status: 429,
      body: { error: { message: 'Resource exhausted', details: [{ retryDelay: '30s' }] } },
    });
    supervisor.setWatching(true);
    await wait(700);

    check('a 429 backs the cat off',
      supervisor.status().quota.blockedReason === 'Backing off after a rate-limit response',
      String(supervisor.status().quota.blockedReason));
    equal('a 429 does not stop watching', store.getSettings().watching, true);

    const afterBackoff = requestCount;
    await supervisor.reviewNow();
    equal('and no request goes out while backing off', requestCount, afterBackoff);

    check('status updates were broadcast throughout', statuses.length > 5, String(statuses.length));

    supervisor.dispose();
    await wait(50);

    console.log('');
    for (const { name, ok, detail } of results) {
      console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `\n        ${detail}` : ''}`);
    }
    console.log(`\n${results.length - failures}/${results.length} checks passed`);

    server.closeAllConnections();
    server.close();
    fs.rmSync(tempUserData, { recursive: true, force: true });
    app.exit(failures === 0 ? 0 : 1);
  });
});
