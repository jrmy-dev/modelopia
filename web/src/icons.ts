// Modelopia's own icon set: 16 px grid, 1.6 px rounded strokes, drawn in the current text colour.
const draw = (body: string) =>
  `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

export const ICONS = {
  /** A little island seen from the side, with a marker above it: bring the archipelago back in view. */
  recenter: draw('<path d="M3 9.5h10l-2.2 3.2a1 1 0 0 1-.8.4H6a1 1 0 0 1-.8-.4z"/><path d="M8 2.2v3.6"/><path d="M6.2 4.3 8 6.1l1.8-1.8"/>'),
  /** Two sliders: choose what is shown and in which order. */
  settings: draw('<path d="M2.5 5h6"/><path d="M12 5h1.5"/><circle cx="10.2" cy="5" r="1.7"/><path d="M2.5 11H4"/><path d="M7.5 11h6"/><circle cx="5.8" cy="11" r="1.7"/>'),
  /** A bell: alerts are on. */
  bell: draw('<path d="M4.2 11.2V7.300a3.8 3.8 0 0 1 7.6 0v3.900l1 1.200H3.200z"/><path d="M6.7 13.700a1.4 1.4 0 0 0 2.6 0"/><path d="M8 2.300v1.2"/>'),
  /** A struck-out bell: alerts are muted. */
  bellOff: draw('<path d="M11.8 9.400V7.300A3.8 3.8 0 0 0 6 4.1"/><path d="M4.3 6.300a3.8 3.8 0 0 0-.1 1v3.900l-1 1.200h8"/><path d="M6.7 13.700a1.4 1.4 0 0 0 2.6 0"/><path d="m2.5 2.5 11 11"/>'),
  /** A cross on the same grid as its neighbours, where a × glyph would follow each system font. */
  close: draw('<path d="m4.5 4.5 7 7"/><path d="m11.5 4.5-7 7"/>'),
  done: draw('<path d="m3.2 8.4 3.1 3.1 6.5-7"/>'),
  up: draw('<path d="m4 9.8 4-4 4 4"/>'),
  down: draw('<path d="m4 6.2 4 4 4-4"/>'),
  /** An open eye: this entry is shown. */
  shown: draw('<path d="M1.8 8s2.3-4 6.2-4 6.2 4 6.2 4-2.3 4-6.2 4-6.2-4-6.2-4z"/><circle cx="8" cy="8" r="1.8"/>'),
  /** A closed eye with lashes: this entry is hidden. */
  hidden: draw('<path d="M2 7c1.4 1.7 3.4 2.8 6 2.8s4.6-1.1 6-2.8"/><path d="m4.3 9.3-1 1.6"/><path d="M8 9.800v1.9"/><path d="m11.7 9.3 1 1.6"/>'),
  /** A speech bubble with an exclamation mark: an agent is waiting for you. */
  waiting: draw('<path d="M3.3 2.500h9.400a1 1 0 0 1 1 1v6.200a1 1 0 0 1-1 1H8.600L5.8 13.400v-2.700H3.300a1 1 0 0 1-1-1V3.500a1 1 0 0 1 1-1z"/><path d="M8 4.700v2.6"/><path d="M8 9.100v.01"/>'),
} as const;

export type IconName = keyof typeof ICONS;
