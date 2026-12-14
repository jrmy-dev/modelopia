import type { AgentState } from '../../shared/protocol.ts';
import { ICONS } from './icons.ts';

const STORAGE_KEY = 'modelopia.alerts';
/** A turn shorter than this ends without a word: you were probably still watching. */
const LONG_TURN_MS = 60_000;

function favicon(alert: boolean): string {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 32;
  const ctx = canvas.getContext('2d')!;
  // A tiny floating island; it turns amber and grows a mark when someone is waiting.
  ctx.fillStyle = alert ? '#f2b84b' : '#8fd16a';
  ctx.beginPath();
  ctx.ellipse(16, 13, 13, 6, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#8c8794';
  ctx.beginPath();
  ctx.moveTo(4, 15);
  ctx.lineTo(28, 15);
  ctx.lineTo(16, 30);
  ctx.closePath();
  ctx.fill();
  if (alert) {
    ctx.fillStyle = '#2b3440';
    ctx.fillRect(14.5, 5, 3, 8);
    ctx.fillRect(14.5, 15, 3, 3);
  }
  return canvas.toDataURL('image/png');
}

/**
 * Calls for attention when the page is not being watched: a count in the tab title and an amber
 * favicon always; a chime and a system notification when the bell is on.
 */
export class Alerts {
  private button: HTMLElement;
  private focus: (sessionKey: string) => void;
  private enabled = localStorage.getItem(STORAGE_KEY) === 'on';
  private audio: AudioContext | undefined;
  private icon: HTMLLinkElement;
  private waiting = new Set<string>();
  private busySince = new Map<string, number>();
  private icons = { calm: favicon(false), alert: favicon(true) };

  constructor(button: HTMLElement, focus: (sessionKey: string) => void) {
    this.button = button;
    this.focus = focus;
    this.icon = document.createElement('link');
    this.icon.rel = 'icon';
    this.icon.href = this.icons.calm;
    document.head.append(this.icon);

    button.addEventListener('click', () => {
      this.enabled = !this.enabled;
      localStorage.setItem(STORAGE_KEY, this.enabled ? 'on' : 'off');
      if (this.enabled) {
        // Browsers only allow sound and notification requests from a click like this one.
        this.audio ??= new AudioContext();
        if (Notification.permission === 'default') void Notification.requestPermission();
        this.chime([660, 880]);
      }
      this.render();
    });
    this.render();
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
    this.icon.href = waitingNow.size ? this.icons.alert : this.icons.calm;
  }

  private announce(message: string, sessionKey: string, notes: number[]): void {
    if (!this.enabled) return;
    this.chime(notes);
    // No point interrupting someone who is already looking at the page.
    if (document.visibilityState === 'visible' && document.hasFocus()) return;
    if (Notification.permission !== 'granted') return;
    const notification = new Notification('Modelopia', { body: message, icon: this.icons.alert, tag: sessionKey });
    notification.onclick = () => {
      window.focus();
      this.focus(sessionKey);
      notification.close();
    };
  }

  /** A soft run of bell-like notes. */
  private chime(notes: number[]): void {
    const audio = this.audio;
    if (!audio) return;
    notes.forEach((frequency, i) => {
      const start = audio.currentTime + i * 0.16;
      const oscillator = audio.createOscillator();
      const gain = audio.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(0.12, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.5);
      oscillator.connect(gain).connect(audio.destination);
      oscillator.start(start);
      oscillator.stop(start + 0.55);
    });
  }

  private render(): void {
    this.button.innerHTML = this.enabled ? ICONS.bell : ICONS.bellOff;
    this.button.title = this.enabled ? 'Alerts on: chime and notification when an agent needs you or finishes' : 'Alerts muted';
  }
}
