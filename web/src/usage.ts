import type { UsageEntry, UsageWindow } from '../../shared/protocol.ts';
import { addSample, emptyAt, type Sample } from './forecast.ts';
import { levelColor } from './hub.ts';
import type { UsageHub } from './hub.ts';
import { ICONS } from './icons.ts';
import type { IconName } from './icons.ts';
import { planLogo } from './logos.ts';
import { SHORT_NAMES } from './names.ts';
import { writeStore } from './storage.ts';

const STORAGE_KEY = 'modelopia.usage';
const STALE_AFTER_MS = 15 * 60_000;

interface Preferences {
  /** Entry ids in display order; unknown entries go last. */
  order: string[];
  hidden: string[];
}

function loadPreferences(): Preferences {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Partial<Preferences>;
    return { order: saved.order ?? [], hidden: saved.hidden ?? [] };
  } catch {
    return { order: [], hidden: [] };
  }
}

function resetLabel(window: UsageWindow): string {
  if (!window.resetsAt) return '';
  const minutes = Math.max(0, Math.round((window.resetsAt - Date.now()) / 60_000));
  if (minutes >= 48 * 60) return ` · ${Math.floor(minutes / 1440)}d`;
  if (minutes >= 24 * 60) {
    const hours = Math.floor((minutes - 1440) / 60);
    return ` · 1d${hours ? `${hours}h` : ''}`;
  }
  return minutes >= 60 ? ` · ${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, '0')}` : ` · ${minutes}m`;
}

/** Readings per window, kept only for this page: enough to tell the pace of the last hour. */
const history = new Map<string, Sample[]>();

function emptyLabel(entry: UsageEntry, window: UsageWindow): string {
  const at = emptyAt(history.get(`${entry.id}:${window.label}`) ?? [], window.resetsAt);
  if (at === undefined) return '';
  const minutes = Math.max(0, Math.round((at - Date.now()) / 60_000));
  return ` · empty in ~${minutes >= 60 ? `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, '0')}` : `${minutes}m`}`;
}

/** Numbers that could not be refreshed lately say how old they are. */
function ageLabel(entry: UsageEntry): string | undefined {
  const age = Date.now() - entry.updatedAt;
  if (age < STALE_AFTER_MS) return undefined;
  const minutes = Math.round(age / 60_000);
  if (minutes < 60) return `updated ${minutes}m ago`;
  return minutes < 48 * 60 ? `updated ${Math.round(minutes / 60)}h ago` : `updated ${Math.round(minutes / 1440)}d ago`;
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function track(left: number): HTMLElement {
  const bar = element('i', 'track');
  const fill = element('b', '');
  fill.style.width = `${left}%`;
  fill.style.background = levelColor(left);
  bar.append(fill);
  return bar;
}

function iconButton(icon: IconName, title: string, onClick: () => void, disabled = false): HTMLButtonElement {
  const button = element('button', 'icon');
  button.innerHTML = ICONS[icon];
  button.type = 'button';
  button.title = title;
  button.setAttribute('aria-label', title);
  button.disabled = disabled;
  button.addEventListener('click', (event) => {
    event.stopPropagation();
    onClick();
  });
  return button;
}

/**
 * The usage dock: one chip per subscription along the bottom edge, details in a popover on hover
 * or keyboard focus (a click pins it), and a gear to hide and reorder subscriptions.
 */
export function createUsageDock(root: HTMLElement, hub: UsageHub): (entries: UsageEntry[]) => void {
  const preferences = loadPreferences();
  let entries: UsageEntry[] = [];
  let pinned: string | undefined;
  let editing = false;

  const ordered = () => {
    const rank = (entry: UsageEntry) => {
      const index = preferences.order.indexOf(entry.id);
      return index === -1 ? preferences.order.length : index;
    };
    return [...entries].sort((a, b) => rank(a) - rank(b));
  };

  const save = () => {
    writeStore(STORAGE_KEY, JSON.stringify(preferences));
    render();
  };

  const move = (id: string, step: number) => {
    const ids = ordered().map((entry) => entry.id);
    const from = ids.indexOf(id);
    const to = from + step;
    if (to < 0 || to >= ids.length) return;
    [ids[from], ids[to]] = [ids[to]!, ids[from]!];
    preferences.order = ids;
    save();
  };

  const toggle = (id: string) => {
    preferences.hidden = preferences.hidden.includes(id)
      ? preferences.hidden.filter((hidden) => hidden !== id)
      : [...preferences.hidden, id];
    save();
  };

  function chip(entry: UsageEntry): HTMLElement {
    const left = entry.windows.map((window) => 100 - window.usedPercent);
    const node = element('div', `chip${pinned === entry.id ? ' pinned' : ''}`);
    if (left.length) {
      node.style.setProperty('--left', `${left[0]}%`);
      node.style.setProperty('--level', levelColor(left[0]!));
    }
    node.classList.toggle('stale', ageLabel(entry) !== undefined);
    node.addEventListener('click', () => {
      pinned = pinned === entry.id ? undefined : entry.id;
      editing = false;
      render();
    });

    // A real button, so the keyboard reaches the details the mouse gets on hover.
    const head = element('button', 'chip-head');
    head.type = 'button';
    head.dataset.focus = `chip:${entry.id}`;
    head.setAttribute('aria-expanded', String(pinned === entry.id));
    const percent = element('b', '', left.length ? `${left[0]}%` : '–');
    // The number only takes a colour once the level deserves attention; classes, because the
    // gauge hues are too pale for text on the light day panels.
    if (left.length && left[0]! <= 50) percent.classList.add(left[0]! > 20 ? 'level-mid' : 'level-low');
    // Antigravity's second quota covers the models it borrows: their marks say which, in less room than words.
    const borrowed = entry.id === 'antigravity:third-party';
    head.append(planLogo(entry.provider, entry.label), element('span', 'chip-name', borrowed ? 'Antigravity ·' : (SHORT_NAMES[entry.id] ?? entry.label)));
    if (borrowed) head.append(planLogo('claude', 'Claude'), planLogo('codex', 'GPT'));
    head.append(percent);
    node.append(head);

    const details = element('div', 'popover');
    // Read out with the chip, since a screen reader cannot hover to see it.
    details.id = `usage-${entry.id}`;
    head.setAttribute('aria-describedby', details.id);
    details.append(element('b', 'popover-title', entry.label));
    for (const window of entry.windows) {
      const windowLeft = 100 - window.usedPercent;
      details.append(element('span', 'line', `${window.label} · ${windowLeft}% left${resetLabel(window)}${emptyLabel(entry, window)}`), track(windowLeft));
    }
    const note = [entry.note, ageLabel(entry)].filter(Boolean).join(' · ');
    if (note) details.append(element('span', 'line', note));
    node.append(details);
    return node;
  }

  function settings(all: UsageEntry[]): HTMLElement {
    const node = element('div', `chip gear${editing ? ' pinned' : ''}`);
    // The toggle is a button of its own: a button's content is presentational, which would hide
    // the reorder buttons below from screen readers.
    const toggleButton = element('button', 'gear-toggle');
    toggleButton.type = 'button';
    toggleButton.innerHTML = editing ? ICONS.done : ICONS.settings;
    toggleButton.title = 'Choose and order what is shown';
    toggleButton.setAttribute('aria-label', toggleButton.title);
    toggleButton.setAttribute('aria-expanded', String(editing));
    toggleButton.dataset.focus = 'gear';
    node.append(toggleButton);
    node.addEventListener('click', () => {
      editing = !editing;
      pinned = undefined;
      render();
    });

    const list = element('div', 'popover settings');
    list.addEventListener('click', (event) => event.stopPropagation());
    list.append(element('b', 'popover-title', 'Usage shown'));
    all.forEach((entry, index) => {
      const hidden = preferences.hidden.includes(entry.id);
      const row = element('div', 'setting');
      const name = element('span', '', entry.label);
      row.style.opacity = hidden ? '0.5' : '1';
      const buttons = [
        iconButton('up', 'Move up', () => move(entry.id, -1), index === 0),
        iconButton('down', 'Move down', () => move(entry.id, 1), index === all.length - 1),
        iconButton(hidden ? 'hidden' : 'shown', hidden ? 'Show' : 'Hide', () => toggle(entry.id)),
      ];
      // Keyed by action, not title: Show and Hide swap on the very press that rebuilds the list.
      ['up', 'down', 'toggle'].forEach((action, i) => (buttons[i]!.dataset.focus = `${action}:${entry.id}`));
      row.append(planLogo(entry.provider, entry.label), name, ...buttons);
      list.append(row);
    });
    node.append(list);
    return node;
  }

  /** `focusKey` names the control to focus afterwards; by default the focused one keeps it. */
  function render(focusKey?: string): void {
    const active = document.activeElement;
    const restore = focusKey ?? (active instanceof HTMLElement && root.contains(active) ? active.dataset.focus : undefined);
    const all = ordered();
    const visible = all.filter((entry) => !preferences.hidden.includes(entry.id));
    hub.setUsage(visible);
    root.hidden = entries.length === 0;
    // Popovers already open before the rebuild must not play their entrance again.
    const open = [...root.querySelectorAll<HTMLElement>('.chip')]
      .filter((node) => node.matches('.pinned') || (!node.matches('.gear') && (node.matches(':hover') || node.querySelector(':focus-visible'))))
      .map((node) => node.querySelector<HTMLElement>('[data-focus]')?.dataset.focus);
    root.replaceChildren(...visible.map(chip), settings(all));
    for (const key of open) if (key) root.querySelector(`[data-focus="${CSS.escape(key)}"]`)?.parentElement?.classList.add('instant');
    // Every rebuild replaces the controls, which would drop the keyboard focus on the page body.
    if (restore === undefined) return;
    const controls = [...root.querySelectorAll<HTMLButtonElement>('[data-focus]')];
    const find = (key: string) => controls.find((node) => node.dataset.focus === key && !node.disabled);
    // Move up on the new first row is disabled and cannot take focus: the row's other arrow is
    // the nearest place, then the gear.
    const flipped = restore.replace(/^(up|down):/, (_, action: string) => (action === 'up' ? 'down:' : 'up:'));
    (find(restore) ?? find(flipped) ?? root.querySelector<HTMLElement>('.gear-toggle'))?.focus();
  }

  root.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || (!pinned && !editing)) return;
    // Kept from the page-wide shortcut, which would also recenter the camera.
    event.stopPropagation();
    const back = editing ? 'gear' : `chip:${pinned}`;
    pinned = undefined;
    editing = false;
    render(back);
  });

  // A click anywhere else closes whatever is pinned open.
  document.addEventListener('click', (event) => {
    // The path is fixed when the click starts; by now a re-render may have detached the clicked chip.
    if (event.composedPath().includes(root) || (!pinned && !editing)) return;
    pinned = undefined;
    editing = false;
    render();
  });

  // Reset countdowns and "updated … ago" notes keep moving between two server pushes.
  setInterval(() => {
    if (entries.length > 0) render();
  }, 30_000);

  return (next) => {
    entries = next;
    for (const entry of next) {
      for (const window of entry.windows) {
        const key = `${entry.id}:${window.label}`;
        history.set(key, addSample(history.get(key) ?? [], { at: entry.updatedAt, usedPercent: window.usedPercent }));
      }
    }
    render();
  };
}
