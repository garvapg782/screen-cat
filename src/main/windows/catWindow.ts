import { BrowserWindow, screen } from 'electron';
import { PRELOAD_PATH, rendererHtml } from '../paths';
import { getSettings, updateSettings } from '../store';

// Generous, because the empty area is click-through and costs nothing, but an
// expanded bubble needs room for an explanation plus a code snippet.
export const CAT_WINDOW_WIDTH = 480;
export const CAT_WINDOW_HEIGHT = 460;
const EDGE_MARGIN = 24;

let win: BrowserWindow | null = null;
/** Offset from the window origin to the cursor when a drag began. */
let dragOffset: { x: number; y: number } | null = null;

function defaultPosition(): { x: number; y: number } {
  const { workArea } = screen.getPrimaryDisplay();
  return {
    x: workArea.x + workArea.width - CAT_WINDOW_WIDTH - EDGE_MARGIN,
    y: workArea.y + workArea.height - CAT_WINDOW_HEIGHT - EDGE_MARGIN,
  };
}

/** Keeps the cat reachable if the saved spot belonged to a display that is gone. */
function clampToDisplays(x: number, y: number): { x: number; y: number } {
  const nearest = screen.getDisplayNearestPoint({ x, y }).workArea;
  return {
    x: Math.min(Math.max(x, nearest.x), nearest.x + nearest.width - CAT_WINDOW_WIDTH),
    y: Math.min(Math.max(y, nearest.y), nearest.y + nearest.height - CAT_WINDOW_HEIGHT),
  };
}

export function createCatWindow(): BrowserWindow {
  const settings = getSettings();
  const saved =
    settings.catX !== null && settings.catY !== null
      ? clampToDisplays(settings.catX, settings.catY)
      : defaultPosition();

  win = new BrowserWindow({
    width: CAT_WINDOW_WIDTH,
    height: CAT_WINDOW_HEIGHT,
    x: saved.x,
    y: saved.y,
    transparent: true,
    frame: false,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    show: false,
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      // The overlay is usually not focused, and a throttled timer would stall
      // the bubble animations and status updates.
      backgroundThrottling: false,
    },
  });

  // 'screen-saver' keeps the cat above full-screen editors and browsers.
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  // Hides the overlay from screen capture, which solves two problems at once:
  // the cat never reviews its own speech bubble, and it never obscures the code
  // it is trying to read.
  win.setContentProtection(true);
  // The window is mostly empty pixels, so start fully click-through. The
  // renderer turns this off only while the pointer is over the cat or bubble.
  win.setIgnoreMouseEvents(true, { forward: true });

  void win.loadFile(rendererHtml('cat'));
  win.once('ready-to-show', () => win?.show());
  win.on('closed', () => {
    win = null;
  });

  return win;
}

export function getCatWindow(): BrowserWindow | null {
  return win && !win.isDestroyed() ? win : null;
}

export function setClickThrough(ignore: boolean): void {
  getCatWindow()?.setIgnoreMouseEvents(ignore, { forward: true });
}

export function beginDrag(cursorX: number, cursorY: number): void {
  const target = getCatWindow();
  if (!target) return;
  const bounds = target.getBounds();
  dragOffset = { x: cursorX - bounds.x, y: cursorY - bounds.y };
}

export function dragTo(cursorX: number, cursorY: number): void {
  const target = getCatWindow();
  if (!target || !dragOffset) return;
  target.setPosition(Math.round(cursorX - dragOffset.x), Math.round(cursorY - dragOffset.y));
}

export function endDrag(): void {
  const target = getCatWindow();
  dragOffset = null;
  if (!target) return;
  const { x, y } = target.getBounds();
  updateSettings({ catX: x, catY: y });
}

/**
 * Re-asserts always-on-top. Windows quietly demotes overlay windows when other
 * apps go full-screen, so this is called on a slow interval.
 */
export function reassertOnTop(): void {
  const target = getCatWindow();
  if (!target) return;
  target.setAlwaysOnTop(true, 'screen-saver');
}
