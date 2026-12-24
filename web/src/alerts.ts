import type { AgentState } from '../../shared/protocol.ts';
import { ICONS } from './icons.ts';
import { readStore, writeStore } from './storage.ts';

const STORAGE_KEY = 'modelopia.alerts';
/** A turn shorter than this ends without a word: you were probably still watching. */
const LONG_TURN_MS = 60_000;

/**
 * Calls for attention when the page is not being watched: a count in the tab title and an amber
 * favicon always; a chime and a system notification when the bell is on.
 */
export class Alerts {
  private button: HTMLElement;
  private focus: (sessionKey: string) => void;
  // The demo hides the bell: a value saved before that must not leave it ringing out of reach.
  private enabled = import.meta.env.MODE !== 'demo' && readStore(STORAGE_KEY) === 'on';
  private audio: AudioContext | undefined;
  private icon: HTMLLinkElement;
  private waiting = new Set<string>();
  private busySince = new Map<string, number>();
  private icons = {
    calm: `${import.meta.env.BASE_URL}favicon-32.png`,
    alert: `${import.meta.env.BASE_URL}favicon-alert-32.png`,
  };
  /** Waiting count the tab shows, read again once the badge's image has loaded. */
  private tabCount = 0;
  private badge: { image?: HTMLImageElement; count?: number; url?: string } = {};

  constructor(button: HTMLElement, focus: (sessionKey: string) => void) {
    this.button = button;
    this.focus = focus;
    this.icon = document.createElement('link');
    this.icon.rel = 'icon';
    this.icon.href = this.icons.calm;
    document.head.append(this.icon);

    button.addEventListener('click', () => this.toggle());
    // After a reload the bell is still on but the browser keeps sound locked until the page gets a
    // gesture: the first click or key press anywhere unlocks it.
    const unlock = () => {
      if (this.enabled) this.unlockAudio();
    };
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', unlock);
    this.render();
  }

  /** Must run from a click or key press: browsers only allow sound and notification requests then. */
  toggle(): void {
    this.enabled = !this.enabled;
    writeStore(STORAGE_KEY, this.enabled ? 'on' : 'off');
    if (this.enabled) {
      this.unlockAudio();
      // Phones reaching the server over plain http on the network have no notifications at all.
      if ('Notification' in window && Notification.permission === 'default') void Notification.requestPermission().then(() => this.render());
      this.chime([660, 880]);
    }
    this.render();
  }

  private unlockAudio(): void {
    this.audio ??= new AudioContext();
    if (this.audio.state === 'suspended') void this.audio.resume();
  }

  /** Looks at the current agents and reacts to what changed since the last call. */
  update(agents: Iterable<AgentState>, nameOf: (main: AgentState) => string): void {
    const mains = new Map<string, AgentState>();
    const waitingNow = new Set<string>();
    for (const agent of agents) {
      if (!agent.parentId) mains.set(agent.sessionKey, agent);
      if (agent.needsUser) waitingNow.add(agent.sessionKey);
    }

    for (const sessionKey of waitingNow) {
      const main = mains.get(sessionKey);
      if (!this.waiting.has(sessionKey) && main) this.announce(`${nameOf(main)} needs you`, sessionKey, [880, 660, 880]);
    }
    this.waiting = waitingNow;

    const now = Date.now();
    for (const [sessionKey, main] of mains) {
      const since = this.busySince.get(sessionKey);
      if (main.activity !== 'idle') {
        if (since === undefined) this.busySince.set(sessionKey, now);
      } else if (since !== undefined) {
        this.busySince.delete(sessionKey);
        if (now - since >= LONG_TURN_MS) this.announce(`${nameOf(main)} is done`, sessionKey, [523, 784]);
      }
    }
    for (const sessionKey of [...this.busySince.keys()]) if (!mains.has(sessionKey)) this.busySince.delete(sessionKey);

    document.title = waitingNow.size ? `(${waitingNow.size}) Modelopia` : 'Modelopia';
    this.tabCount = waitingNow.size;
    this.icon.href = waitingNow.size >= 2 ? (this.badged(waitingNow.size) ?? this.icons.alert) : waitingNow.size ? this.icons.alert : this.icons.calm;
  }

  /**
   * The amber icon with the waiting count drawn on, for when one glance at the tab should say how
   * many; undefined until its image has loaded. Cached, since this runs on every server message.
   */
  private badged(count: number): string | undefined {
    if (count === this.badge.count) return this.badge.url;
    if (!this.badge.image) {
      this.badge.image = new Image();
      this.badge.image.onload = () => {
        if (this.tabCount >= 2) this.icon.href = this.badged(this.tabCount) ?? this.icons.alert;
      };
      this.badge.image.src = this.icons.alert;
    }
    if (!this.badge.image.complete || !this.badge.image.naturalWidth) return undefined;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 32;
    const context = canvas.getContext('2d');
    if (!context) return undefined;
    context.drawImage(this.badge.image, 0, 0, 32, 32);
    context.fillStyle = '#c23b2e';
    context.beginPath();
    context.arc(23, 23, 9, 0, Math.PI * 2);
    context.fill();
    context.fillStyle = '#fff';
    context.font = '700 14px "Nunito Variable", sans-serif';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    // Squeezed rather than spilling out of the disc.
    context.fillText(count > 9 ? '9+' : String(count), 23, 24, 15);
    this.badge = { ...this.badge, count, url: canvas.toDataURL() };
    return this.badge.url;
  }

  /**
   * Calms the tab while the server is out of reach, where its count may no longer be true. The
   * waiting set is kept, so the snapshot on reconnect does not chime again for the same sessions.
   */
  resetTab(): void {
    this.tabCount = 0;
    document.title = 'Modelopia';
    this.icon.href = this.icons.calm;
  }

  private announce(message: string, sessionKey: string, notes: number[]): void {
    if (!this.enabled) return;
    this.chime(notes);
    // No point interrupting someone who is already looking at the page.
    if (document.visibilityState === 'visible' && document.hasFocus()) return;
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    // Android Chrome only shows notifications through a service worker: its constructor throws.
    try {
      const notification = new Notification('Modelopia', { body: message, icon: this.icons.alert, tag: sessionKey });
      notification.onclick = () => {
        window.focus();
        this.focus(sessionKey);
        notification.close();
      };
    } catch {
      // The chime has already played.
    }
  }

  /** A soft run of bell-like notes. */
  /** Chime loudness from the settings, 0 to 1. */
  volume = 1;

  private chime(notes: number[]): void {
    if (this.volume <= 0) return;
    const audio = this.audio;
    if (!audio) return;
    notes.forEach((frequency, i) => {
      const start = audio.currentTime + i * 0.16;
      const oscillator = audio.createOscillator();
      const gain = audio.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(0.12 * this.volume, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.5);
      oscillator.connect(gain).connect(audio.destination);
      oscillator.start(start);
      oscillator.stop(start + 0.55);
    });
  }

  private render(): void {
    this.button.innerHTML = this.enabled ? ICONS.bell : ICONS.bellOff;
    const notifies = 'Notification' in window && Notification.permission === 'granted';
    this.button.title = !this.enabled
      ? 'Alerts muted (M)'
      : notifies
        ? 'Alerts on: chime and notification when an agent needs you or finishes (M)'
        : 'Alerts on: chime only (notifications blocked by the browser) (M)';
    this.button.setAttribute('aria-label', 'Alerts');
    this.button.setAttribute('aria-pressed', String(this.enabled));
  }
}
