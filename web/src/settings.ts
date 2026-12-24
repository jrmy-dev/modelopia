import { writeStore } from './storage.ts';

export type Theme = 'auto' | 'day' | 'night';
export type Quality = 'high' | 'balanced' | 'low';
export type Motion = 'system' | 'full' | 'reduced';

export interface Settings {
  /** Auto follows the clock; day and night pin the sky. */
  theme: Theme;
  /** Where the sun's course is computed for; undefined keeps the built-in mid-Europe default. */
  latitude: number | undefined;
  quality: Quality;
  /** Alert chime loudness, 0 to 1. */
  volume: number;
  /** Helpers' names and tasks on every island, not only the followed one. */
  labels: boolean;
  /** Camera glides and panel fades: as the system asks, or forced either way. */
  motion: Motion;
}

const STORAGE_KEY = 'modelopia.settings';
const DEFAULTS: Settings = { theme: 'auto', latitude: undefined, quality: 'high', volume: 1, labels: false, motion: 'system' };

export function loadSettings(): Settings {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Partial<Settings> & { calm?: boolean };
    // Earlier versions only had a "less motion" checkbox.
    const motion = stored.motion ?? (stored.calm ? 'reduced' : undefined);
    delete stored.calm;
    return { ...DEFAULTS, ...stored, ...(motion ? { motion } : {}) };
  } catch {
    return { ...DEFAULTS };
  }
}

function field(label: string, control: HTMLElement): HTMLLabelElement {
  const row = document.createElement('label');
  row.className = 'field';
  const text = document.createElement('span');
  text.textContent = label;
  row.append(text, control);
  return row;
}

function select<T extends string>(value: T, options: [T, string][], onChange: (value: T) => void): HTMLSelectElement {
  const node = document.createElement('select');
  for (const [key, text] of options) node.add(new Option(text, key, false, key === value));
  node.addEventListener('change', () => onChange(node.value as T));
  return node;
}

function checkbox(checked: boolean, onChange: (checked: boolean) => void): HTMLInputElement {
  const node = document.createElement('input');
  node.type = 'checkbox';
  node.checked = checked;
  node.addEventListener('change', () => onChange(node.checked));
  return node;
}

/** Fills the settings panel; every change is saved at once and handed to `apply`. */
export function createSettingsPanel(root: HTMLElement, settings: Settings, apply: (settings: Settings) => void): void {
  const change = (patch: Partial<Settings>) => {
    Object.assign(settings, patch);
    apply(settings);
    writeStore(STORAGE_KEY, JSON.stringify(settings));
  };

  const latitude = document.createElement('input');
  latitude.type = 'number';
  latitude.min = '-90';
  latitude.max = '90';
  latitude.step = '1';
  latitude.placeholder = '46';
  latitude.value = settings.latitude === undefined ? '' : String(settings.latitude);
  latitude.title = 'Sets sunrise and sunset times; empty uses 46° (mid-Europe)';
  latitude.addEventListener('change', () => {
    const value = Number(latitude.value);
    change({ latitude: latitude.value === '' || !Number.isFinite(value) ? undefined : Math.max(-90, Math.min(90, value)) });
  });

  const volume = document.createElement('input');
  volume.type = 'range';
  volume.min = '0';
  volume.max = '1';
  volume.step = '0.05';
  volume.value = String(settings.volume);
  volume.addEventListener('change', () => change({ volume: Number(volume.value) }));

  root.replaceChildren(
    field(
      'Sky',
      select(settings.theme, [['auto', 'Follow the clock'], ['day', 'Always day'], ['night', 'Always night']], (theme) => change({ theme })),
    ),
    field('Latitude', latitude),
    field(
      'Quality',
      select(settings.quality, [['high', 'High'], ['balanced', 'Balanced'], ['low', 'Low (no shadows)']], (quality) => change({ quality })),
    ),
    field('Chime volume', volume),
    field('All labels', checkbox(settings.labels, (labels) => change({ labels }))),
    field(
      'Animations',
      select(settings.motion, [['system', 'As the system'], ['full', 'On'], ['reduced', 'Reduced']], (motion) => change({ motion })),
    ),
  );
}

/** Adds, once known, where other devices on the network can open this page. */
export function showNetworkAddresses(root: HTMLElement, urls: string[]): void {
  root.querySelector('.network')?.remove();
  const list = document.createElement('span');
  list.className = 'network-links';
  if (urls.length) {
    for (const url of urls) {
      const link = document.createElement('a');
      link.href = url;
      link.textContent = url.replace('http://', '');
      list.append(link);
    }
  } else {
    list.textContent = 'This computer only (start with --lan to share)';
  }
  const row = field('On your network', list);
  row.classList.add('network');
  root.append(row);
}
