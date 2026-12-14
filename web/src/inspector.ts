import type { AgentState } from '../../shared/protocol.ts';
import { PROVIDER_NAMES, shortModel } from './look.ts';

/** Steps kept per agent: enough to see what it went through lately, without growing all day. */
const HISTORY_LENGTH = 40;

interface Step {
  at: number;
  text: string;
}

function describe(agent: AgentState): string {
  if (agent.needsUser) return 'Waiting for you';
  const doing = agent.tool ?? agent.activity;
  return [doing.charAt(0).toUpperCase() + doing.slice(1), agent.target].filter(Boolean).join(' ');
}

function clock(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function ago(at: number): string {
  const seconds = Math.max(0, Math.round((Date.now() - at) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `${minutes} min ago` : `${Math.round(minutes / 60)} h ago`;
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * Card about one agent, opened by clicking its character. The server only keeps the present, so
 * the history is gathered by this page from the updates it receives.
 */
export class Inspector {
  private root: HTMLElement;
  private history = new Map<string, Step[]>();
  private latest = new Map<string, AgentState>();
  private shown: string | undefined;
  private left = false;

  constructor(root: HTMLElement) {
    this.root = root;
    setInterval(() => {
      if (this.shown) this.render();
    }, 5000);
  }

  get open(): boolean {
    return this.shown !== undefined;
  }

  record(agent: AgentState): void {
    this.latest.set(agent.id, agent);
    const steps = this.history.get(agent.id) ?? [];
    const text = describe(agent);
    if (steps.at(-1)?.text !== text) {
      steps.push({ at: agent.updatedAt, text });
      if (steps.length > HISTORY_LENGTH) steps.shift();
      this.history.set(agent.id, steps);
    }
    if (agent.id === this.shown) {
      this.left = false;
      this.render();
    }
  }

  /** An agent that left stays readable while its card is open. */
  forget(id: string): void {
    if (id === this.shown) {
      this.left = true;
      this.render();
      return;
    }
    this.history.delete(id);
    this.latest.delete(id);
  }

  show(id: string): void {
    if (!this.latest.has(id)) return;
    if (this.shown && this.shown !== id) this.drop(this.shown);
    this.shown = id;
    this.render();
  }

  close(): void {
    if (this.shown) this.drop(this.shown);
    this.shown = undefined;
    this.root.hidden = true;
  }

  /** Forgets a closed card's agent if it left while the card was open. */
  private drop(id: string): void {
    if (this.left) {
      this.history.delete(id);
      this.latest.delete(id);
    }
    this.left = false;
  }

  private render(): void {
    const agent = this.shown ? this.latest.get(this.shown) : undefined;
    if (!agent) return;
    this.root.hidden = false;

    const header = element('header', '');
    const title = element('b', '', agent.parentId ? (agent.agentType ?? 'Helper') : (shortModel(agent.model) ?? PROVIDER_NAMES[agent.provider]));
    const close = element('button', 'icon', '×');
    close.type = 'button';
    close.title = 'Close (Esc)';
    close.setAttribute('aria-label', 'Close');
    close.addEventListener('click', () => this.close());
    header.append(title, close);

    const about = element(
      'p',
      'about',
      [PROVIDER_NAMES[agent.provider], agent.parentId ? shortModel(agent.model) : undefined, agent.project].filter(Boolean).join(' · '),
    );
    const now = element('p', 'now', this.left ? 'Left the island' : describe(agent));
    now.classList.toggle('waiting', agent.needsUser && !this.left);
    const seen = element('p', 'about', `Updated ${ago(agent.updatedAt)}`);

    const list = element('ol', 'steps');
    const steps = this.history.get(agent.id) ?? [];
    for (const step of [...steps].reverse()) {
      const row = element('li', '');
      row.append(element('time', '', clock(step.at)), element('span', '', step.text));
      list.append(row);
    }
    const note = element('p', 'about', 'History starts when this page was opened.');

    this.root.replaceChildren(header, about, now, seen, list, note);
  }
}
