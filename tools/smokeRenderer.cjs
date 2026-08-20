/**
 * Renderer smoke test. Loads the built cat and settings pages in hidden windows
 * behind a stub bridge, drives them, and asserts on the resulting DOM.
 *
 * This exists because the cat lives in a transparent frameless overlay with no
 * menu and no console, where a renderer exception looks exactly like an empty
 * screen. Run with: npm run smoke
 */
const { app, BrowserWindow } = require('electron');
const path = require('node:path');

const PRELOAD = path.join(__dirname, 'smokePreload.cjs');
const DIST = path.join(__dirname, '..', 'dist', 'renderer');

const results = [];
let failures = 0;

function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  if (!ok) failures++;
}

async function openPage(file, label) {
  const win = new BrowserWindow({
    show: false,
    width: 620,
    height: 780,
    webPreferences: { preload: PRELOAD, contextIsolation: true },
  });
  const errors = [];
  win.webContents.on('console-message', (...args) => {
    const message = typeof args[0]?.message === 'string' ? args[0].message : String(args[2] ?? '');
    const level = args[0]?.level ?? args[1];
    if (message) {
      const isError = level === 'error' || level === 3 || /error|uncaught/i.test(message);
      if (isError) errors.push(message);
      console.log(`  [${label}] ${message}`);
    }
  });
  win.webContents.on('preload-error', (_e, p, err) => errors.push(`preload: ${err.message}`));
  await win.loadFile(file);
  // Let the module's async getStatus/getSettings round trips settle.
  await new Promise((resolve) => setTimeout(resolve, 700));
  return { win, errors };
}

const CAT_SCRIPT = `(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const cat = document.getElementById('cat');
  const bubble = document.getElementById('bubble');
  const buttons = () => [...bubble.querySelectorAll('button')].map((b) => b.textContent);
  const clickButton = (label) => {
    const target = [...bubble.querySelectorAll('button')].find((b) => b.textContent === label);
    if (target) target.click();
    return Boolean(target);
  };

  const bridge = typeof window.screenCat;
  const sprite = { state: cat.dataset.state, width: cat.naturalWidth, height: cat.naturalHeight };

  window.__test.pushStatus({ state: 'sleeping' });
  const sleeping = { state: cat.dataset.state, src: cat.src.slice(0, 22) };
  window.__test.pushStatus({ state: 'idle' });
  const idle = { state: cat.dataset.state, width: cat.naturalWidth };

  window.__test.pushFinding({
    id: 'finding-1',
    confidence: 0.86,
    language: 'typescript',
    oneLiner: 'Line 42 compares with == instead of ===',
    explanation: 'Loose equality coerces the string to a number here, so "0" matches zero.',
    suggestedFix: 'if (count === total) {\\n  flush();\\n}',
    createdAt: Date.now(),
  });
  await wait(60);
  const collapsed = {
    open: bubble.dataset.open,
    text: bubble.textContent,
    buttons: buttons(),
    hasSnippet: Boolean(bubble.querySelector('.snippet')),
  };

  const expandedClicked = clickButton('Tell me more');
  await wait(60);
  const expanded = {
    text: bubble.textContent,
    hasSnippet: Boolean(bubble.querySelector('.snippet')),
    snippet: bubble.querySelector('.snippet') ? bubble.querySelector('.snippet').textContent : '',
    buttons: buttons(),
  };

  const dismissed = clickButton('Not now');
  await wait(60);
  const closed = { open: bubble.dataset.open, text: bubble.textContent };

  // Clicking the cat should open the status bubble.
  cat.dispatchEvent(new PointerEvent('pointerdown', { button: 0, bubbles: true, pointerId: 1 }));
  cat.dispatchEvent(new PointerEvent('pointerup', { button: 0, bubbles: true, pointerId: 1 }));
  await wait(60);
  const statusBubble = { open: bubble.dataset.open, text: bubble.textContent, buttons: buttons() };

  return {
    bridge, sprite, sleeping, idle, collapsed,
    expandedClicked, expanded, dismissed, closed, statusBubble,
    calls: window.__test.calls(),
  };
})()`;

const SETTINGS_SCRIPT = `(async () => {
  const text = (id) => document.getElementById(id).textContent;
  const value = (id) => document.getElementById(id).value;
  return {
    bridge: typeof window.screenCat,
    heroWidth: document.getElementById('hero-cat').naturalWidth,
    heroStatus: text('hero-status'),
    toggleLabel: text('toggle-watching'),
    toggleDisabled: document.getElementById('toggle-watching').disabled,
    interval: { value: value('interval'), label: text('interval-value'), hint: text('interval-hint') },
    cap: { value: value('cap'), label: text('cap-value') },
    confidence: { value: value('confidence'), label: text('confidence-value') },
    change: { value: value('change'), label: text('change-value') },
    modelOptions: [...document.getElementById('model').options].map((o) => o.value),
    modelSelected: value('model'),
    statUsed: text('stat-used'),
    statFindings: text('stat-findings'),
    statBlocked: text('stat-blocked'),
    meterWidth: document.getElementById('meter-fill').style.width,
  };
})()`;

app.whenReady().then(async () => {
  try {
    console.log('\ncat overlay');
    const cat = await openPage(path.join(DIST, 'cat', 'index.html'), 'cat');
    const r = await cat.win.webContents.executeJavaScript(CAT_SCRIPT);

    check('no renderer errors', cat.errors.length === 0, cat.errors.join('; '));
    check('preload bridge exposed', r.bridge === 'object', `typeof = ${r.bridge}`);
    check('sprite decoded', r.sprite.width > 0 && r.sprite.height > 0, JSON.stringify(r.sprite));
    check('sprites are data URLs', r.sleeping.src.startsWith('data:image/png'), r.sleeping.src);
    check('state follows status', r.sleeping.state === 'sleeping' && r.idle.state === 'idle',
      `${r.sleeping.state} then ${r.idle.state}`);

    check('finding opens bubble', r.collapsed.open === 'true', r.collapsed.open);
    check('one-liner shown', r.collapsed.text.includes('== instead of ==='), r.collapsed.text);
    check('language chip shown', r.collapsed.text.includes('typescript'), r.collapsed.text);
    check('collapsed hides the fix', !r.collapsed.hasSnippet);
    check('collapsed offers both actions',
      r.collapsed.buttons.join(',') === 'Tell me more,Not now', r.collapsed.buttons.join(','));

    check('tell me more expands', r.expandedClicked && r.expanded.hasSnippet,
      JSON.stringify(r.expanded.buttons));
    check('explanation shown', r.expanded.text.includes('Loose equality coerces'));
    check('suggested fix shown', r.expanded.snippet.includes('count === total'), r.expanded.snippet);
    check('expanded drops tell me more',
      !r.expanded.buttons.includes('Tell me more'), r.expanded.buttons.join(','));

    check('not now closes bubble', r.dismissed && r.closed.open === 'false', r.closed.open);
    check('not now snoozes the finding',
      r.calls.some((c) => c.startsWith('snoozeFinding:"finding-1"')), r.calls.join(' | '));
    check('bubble open state reported to main',
      r.calls.includes('setBubbleOpen:true') && r.calls.includes('setBubbleOpen:false'),
      r.calls.join(' | '));

    check('clicking the cat opens controls', r.statusBubble.open === 'true');
    check('controls show the budget', r.statusBubble.text.includes('12 of 1200'),
      r.statusBubble.text);
    check('controls offer nap and check',
      r.statusBubble.buttons.includes('Take a nap') && r.statusBubble.buttons.includes('Check now'),
      r.statusBubble.buttons.join(','));
    check('press without movement is not a drag',
      !r.calls.includes('dragMove'), r.calls.join(' | '));

    // The cat window is kept alive until the end: destroying the only open
    // window starts app teardown, which cancels the next window's load.
    console.log('\nsettings window');
    const settings = await openPage(path.join(DIST, 'settings', 'index.html'), 'settings');
    const s = await settings.win.webContents.executeJavaScript(SETTINGS_SCRIPT);

    check('no settings errors', settings.errors.length === 0, settings.errors.join('; '));
    check('settings bridge exposed', s.bridge === 'object');
    check('hero sprite decoded', s.heroWidth > 0, String(s.heroWidth));
    check('controls reflect saved settings',
      s.interval.value === '25' && s.cap.value === '1200' &&
      s.confidence.value === '70' && s.change.value === '6',
      JSON.stringify({ i: s.interval.value, c: s.cap.value, f: s.confidence.value, g: s.change.value }));
    check('slider labels formatted',
      s.interval.label === '25s' && s.confidence.label === '70%' && s.change.label === '6%',
      `${s.interval.label} ${s.confidence.label} ${s.change.label}`);
    check('budget hint computed', /covers about [\d.]+ hours/.test(s.interval.hint), s.interval.hint);
    check('model list populated and selected',
      s.modelOptions.length >= 2 && s.modelSelected === 'gemini-3.1-flash-lite',
      `${s.modelOptions.join(',')} -> ${s.modelSelected}`);
    check('quota rendered', s.statUsed === '12 / 1200' && s.statFindings === '3',
      `${s.statUsed} / ${s.statFindings}`);
    check('meter reflects usage', s.meterWidth === '1%', s.meterWidth);
  } catch (error) {
    check('smoke test ran to completion', false, error.stack ?? String(error));
  }

  console.log('');
  for (const { name, ok, detail } of results) {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `\n        ${detail}` : ''}`);
  }
  console.log(`\n${results.length - failures}/${results.length} checks passed`);
  app.exit(failures === 0 ? 0 : 1);
});
