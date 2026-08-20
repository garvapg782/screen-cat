import type { Finding, StatusPayload } from '../../shared/types';

/**
 * Everything here builds DOM nodes and assigns textContent. The one-liner,
 * explanation and suggested fix are model output, so they never touch innerHTML.
 */
function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  options: { className?: string; text?: string } = {},
  children: (Node | null)[] = [],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (options.className) node.className = options.className;
  if (options.text !== undefined) node.textContent = options.text;
  for (const child of children) if (child) node.append(child);
  return node;
}

function button(
  label: string,
  className: string,
  onClick: () => void,
  disabled = false,
): HTMLButtonElement {
  const node = el('button', { className, text: label });
  node.disabled = disabled;
  node.addEventListener('click', (event) => {
    event.stopPropagation();
    onClick();
  });
  return node;
}

export interface FindingHandlers {
  onTellMeMore: () => void;
  onNotNow: () => void;
}

export interface StatusHandlers {
  onToggleWatching: () => void;
  onCheckNow: () => void;
  onOpenSettings: () => void;
  onQuit: () => void;
}

export type BubbleContent =
  | { kind: 'finding'; finding: Finding; expanded: boolean; handlers: FindingHandlers }
  | { kind: 'status'; status: StatusPayload; handlers: StatusHandlers };

function confidenceLabel(confidence: number): string {
  if (confidence >= 0.9) return 'pretty sure';
  if (confidence >= 0.8) return 'fairly sure';
  return 'worth a look';
}

function renderFinding(finding: Finding, expanded: boolean, handlers: FindingHandlers): Node[] {
  const nodes: Node[] = [];

  nodes.push(
    el('div', { className: 'row' }, [
      finding.language ? el('span', { className: 'chip', text: finding.language }) : null,
      el('span', { className: 'chip neutral', text: confidenceLabel(finding.confidence) }),
    ]),
  );

  nodes.push(el('p', { className: 'headline', text: finding.oneLiner }));

  if (expanded) {
    if (finding.explanation) {
      nodes.push(el('p', { className: 'detail', text: finding.explanation }));
    }
    if (finding.suggestedFix) {
      nodes.push(el('p', { className: 'snippet-label', text: 'Suggested fix' }));
      nodes.push(el('pre', { className: 'snippet', text: finding.suggestedFix }));
    }
    if (!finding.explanation && !finding.suggestedFix) {
      nodes.push(el('p', { className: 'detail', text: 'That is all I could make out.' }));
    }
  }

  const actions = el('div', { className: 'actions' });
  if (!expanded && (finding.explanation || finding.suggestedFix)) {
    actions.append(button('Tell me more', 'primary', handlers.onTellMeMore));
  }
  actions.append(button('Not now', 'quiet', handlers.onNotNow));
  nodes.push(actions);

  return nodes;
}

function stateLabel(status: StatusPayload): string {
  if (!status.hasApiKey) return 'No API key yet';
  if (!status.watching) return 'Napping';
  switch (status.state) {
    case 'watching':
      return 'Looking at your screen';
    case 'alert':
      return 'Found something';
    default:
      return 'Watching';
  }
}

function stat(label: string, value: string): HTMLElement {
  return el('div', { className: 'stat' }, [
    el('span', { text: label }),
    el('b', { text: value }),
  ]);
}

function renderStatus(status: StatusPayload, handlers: StatusHandlers): Node[] {
  const nodes: Node[] = [];
  const { quota } = status;

  nodes.push(
    el('div', { className: 'row' }, [
      el('span', { className: 'chip', text: stateLabel(status) }),
    ]),
  );

  nodes.push(stat('Checks used today', `${quota.usedToday} of ${quota.dailyCap}`));
  nodes.push(stat('Things I mentioned', String(status.findingsToday)));
  // Deliberately not a live countdown: this bubble is only re-rendered when a
  // discrete field changes, so that a ticking clock cannot swap a button out
  // from under the pointer mid-click.
  nodes.push(
    stat(
      'Next check',
      !status.watching
        ? 'paused'
        : quota.blockedReason
          ? quota.blockedReason.toLowerCase()
          : 'when the screen changes',
    ),
  );

  if (status.lastError) {
    nodes.push(el('p', { className: 'error', text: status.lastError }));
  }

  const actions = el('div', { className: 'actions' }, [
    button(
      status.watching ? 'Take a nap' : 'Watch my screen',
      'primary',
      handlers.onToggleWatching,
      !status.hasApiKey,
    ),
    button('Check now', '', handlers.onCheckNow, !status.hasApiKey),
    button('Settings', '', handlers.onOpenSettings),
    button('Quit', 'quiet', handlers.onQuit),
  ]);
  nodes.push(actions);

  return nodes;
}

export function renderBubble(root: HTMLElement, content: BubbleContent | null): void {
  root.replaceChildren();
  if (!content) {
    root.dataset.open = 'false';
    return;
  }
  const nodes =
    content.kind === 'finding'
      ? renderFinding(content.finding, content.expanded, content.handlers)
      : renderStatus(content.status, content.handlers);
  root.append(...nodes);
  root.dataset.open = 'true';
}
