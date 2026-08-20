import { renderBubble, type BubbleContent } from './bubble';
import { CAT_SPRITES } from '../sprites.generated';
import type { CatState, Finding, StatusPayload } from '../../shared/types';
import type { ScreenCatApi } from '../../shared/ipc';

declare global {
  interface Window {
    screenCat: ScreenCatApi;
  }
}

const api = window.screenCat;
const catEl = document.getElementById('cat') as HTMLImageElement;
const bubbleEl = document.getElementById('bubble') as HTMLDivElement;

const AUTO_DISMISS_MS = 15_000;
const DRAG_THRESHOLD_PX = 4;

let status: StatusPayload | null = null;
let content: BubbleContent | null = null;
let dismissTimer: number | null = null;
let dragging = false;
let clickThrough = true;
let dragStart = { x: 0, y: 0 };

// ------------------------------------------------------------------ appearance

function spriteFor(state: CatState): string {
  return CAT_SPRITES[state] ?? CAT_SPRITES.idle;
}

function applyState(state: CatState): void {
  if (catEl.dataset.state === state) {
    if (!catEl.src) catEl.src = spriteFor(state);
    return;
  }
  catEl.dataset.state = state;
  catEl.src = spriteFor(state);
  catEl.title =
    state === 'sleeping'
      ? 'Screen Cat is napping. Click to wake me.'
      : 'Screen Cat is watching. Click for options.';
}

// ---------------------------------------------------------------------- bubble

function cancelAutoDismiss(): void {
  if (dismissTimer !== null) window.clearTimeout(dismissTimer);
  dismissTimer = null;
}

function scheduleAutoDismiss(): void {
  cancelAutoDismiss();
  dismissTimer = window.setTimeout(() => {
    if (content?.kind === 'finding' && !content.expanded) closeBubble();
  }, AUTO_DISMISS_MS);
}

function show(next: BubbleContent): void {
  content = next;
  renderBubble(bubbleEl, content);
  api.setBubbleOpen(true);
}

function closeBubble(): void {
  cancelAutoDismiss();
  content = null;
  renderBubble(bubbleEl, null);
  api.setBubbleOpen(false);
  // The pointer may be sitting where the bubble just was, so hand clicks back.
  refreshClickThrough(lastPointer.x, lastPointer.y);
}

const findingHandlers = (finding: Finding) => ({
  onTellMeMore: () => {
    cancelAutoDismiss();
    show({ kind: 'finding', finding, expanded: true, handlers: findingHandlers(finding) });
  },
  onNotNow: () => {
    void api.snoozeFinding(finding.id);
    closeBubble();
  },
});

const statusHandlers = {
  onToggleWatching: () => {
    void api.toggleWatching();
    closeBubble();
  },
  onCheckNow: () => {
    void api.reviewNow();
    closeBubble();
  },
  onOpenSettings: () => {
    api.openSettings();
    closeBubble();
  },
  onQuit: () => api.quit(),
};

function showStatusBubble(): void {
  if (!status) return;
  cancelAutoDismiss();
  show({ kind: 'status', status, handlers: statusHandlers });
}

function toggleStatusBubble(): void {
  if (content) closeBubble();
  else showStatusBubble();
}

/** Fields that change what the status bubble actually says. */
function statusSignature(value: StatusPayload): string {
  return [
    value.state,
    value.watching,
    value.hasApiKey,
    value.quota.usedToday,
    value.quota.dailyCap,
    value.quota.blockedReason,
    value.findingsToday,
    value.lastError,
  ].join('|');
}

// -------------------------------------------------------------- click-through

const lastPointer = { x: -1, y: -1 };

/**
 * The window is a large mostly-empty rectangle. It stays click-through so the
 * desktop underneath keeps working, and only claims the pointer while it is
 * genuinely over the cat or an open bubble.
 */
function isOverInteractive(x: number, y: number): boolean {
  const target = document.elementFromPoint(x, y);
  if (!target) return false;
  return target.closest('#cat, .bubble[data-open="true"]') !== null;
}

function setClickThrough(ignore: boolean): void {
  if (ignore === clickThrough) return;
  clickThrough = ignore;
  api.setClickThrough(ignore);
}

function refreshClickThrough(x: number, y: number): void {
  if (dragging) return;
  if (x < 0 || y < 0) {
    setClickThrough(true);
    return;
  }
  setClickThrough(!isOverInteractive(x, y));
}

window.addEventListener('pointermove', (event) => {
  lastPointer.x = event.clientX;
  lastPointer.y = event.clientY;
  refreshClickThrough(event.clientX, event.clientY);
});

document.addEventListener('mouseleave', () => {
  lastPointer.x = -1;
  lastPointer.y = -1;
  setClickThrough(true);
});

// ------------------------------------------------------------------- dragging

catEl.addEventListener('pointerdown', (event) => {
  if (event.button !== 0) return;
  event.preventDefault();
  catEl.setPointerCapture(event.pointerId);
  dragStart = { x: event.screenX, y: event.screenY };
  dragging = false;
  api.dragStart(event.screenX, event.screenY);
});

catEl.addEventListener('pointermove', (event) => {
  if (!catEl.hasPointerCapture(event.pointerId)) return;
  const travelled = Math.hypot(event.screenX - dragStart.x, event.screenY - dragStart.y);
  if (!dragging && travelled < DRAG_THRESHOLD_PX) return;
  dragging = true;
  api.dragMove(event.screenX, event.screenY);
});

catEl.addEventListener('pointerup', (event) => {
  if (catEl.hasPointerCapture(event.pointerId)) catEl.releasePointerCapture(event.pointerId);
  if (dragging) {
    dragging = false;
    api.dragEnd();
    return;
  }
  // A press that never moved is a click, not a drag.
  api.dragEnd();
  toggleStatusBubble();
});

catEl.addEventListener('dblclick', () => api.openSettings());

// Right-click anywhere on the cat is a shortcut to the controls.
catEl.addEventListener('contextmenu', (event) => {
  event.preventDefault();
  showStatusBubble();
});

// Hovering a finding means the user is reading it, so stop the countdown.
bubbleEl.addEventListener('pointerenter', cancelAutoDismiss);
bubbleEl.addEventListener('pointerleave', () => {
  if (content?.kind === 'finding' && !content.expanded) scheduleAutoDismiss();
});

// ----------------------------------------------------------------------- wiring

let lastSignature = '';

api.onStatus((next) => {
  const signature = statusSignature(next);
  const changed = signature !== lastSignature;
  status = next;
  lastSignature = signature;
  applyState(next.state);
  if (changed && content?.kind === 'status') {
    show({ kind: 'status', status: next, handlers: statusHandlers });
  }
});

api.onFinding((finding) => {
  show({ kind: 'finding', finding, expanded: false, handlers: findingHandlers(finding) });
  scheduleAutoDismiss();
});

void api.getStatus().then((initial) => {
  status = initial;
  lastSignature = statusSignature(initial);
  applyState(initial.state);
});

applyState('sleeping');
