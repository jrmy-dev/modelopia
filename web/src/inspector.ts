import type { AgentState, ProviderId } from '../../shared/protocol.ts';
import { ICONS } from './icons.ts';
import { cliLogo } from './logos.ts';
import { PROVIDER_COLORS, PROVIDER_NAMES, shortModel } from './look.ts';

/** Steps kept per agent: enough to see what it went through lately, without growing all day. */
const HISTORY_LENGTH = 40;

/** How a step's dot is drawn on the timeline: pauses are hollow, waiting is amber. */
type StepKind = 'tool' | 'think' | 'idle' | 'wait';

interface Step {
  at: number;
  text: string;
  kind: StepKind;
}

function describe(agent: AgentState): string {
  if (agent.needsUser) return 'Waiting for you';
  const doing = agent.tool ?? agent.activity;
  return [doing.charAt(0).toUpperCase() + doing.slice(1), agent.target].filter(Boolean).join(' ');
}

function kindOf(agent: AgentState): StepKind {
  if (agent.needsUser) return 'wait';
  if (agent.tool) return 'tool';
  return agent.activity === 'idle' ? 'idle' : agent.activity === 'thinking' ? 'think' : 'tool';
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

/** Writing the same text again would make a live region announce it again. */
function setText(node: HTMLElement, text: string): void {
  if (node.textContent !== text) node.textContent = text;
}

/**
 * Card about one agent, opened by clicking its character (or, from the keyboard, its session's row
 * for the leader). The server only keeps the present, so the history is gathered by this page from
 * the updates it receives.
 */
export class Inspector {
  private root: HTMLElement;
  private onClose: (sessionKey: string) => void;
  private history = new Map<string, Step[]>();
  private latest = new Map<string, AgentState>();
  private shown: string | undefined;
  private left = false;
  // Built once and only updated: rebuilt nodes would drop the keyboard focus on the close button.
  private mark = element('span', 'mark');
  private markProvider: ProviderId | undefined;
  private title = element('b', '');
  private closeButton = element('button', 'icon');
  private about = element('p', 'about');
  private now = element('p', 'now');
  private seen = element('p', 'about');
  private steps = element('ol', 'steps');

  /** `onClose` gets the session of a card closed from within, to hand the keyboard focus back. */
  constructor(root: HTMLElement, onClose: (sessionKey: string) => void) {
    this.root = root;
    this.onClose = onClose;
    this.closeButton.innerHTML = ICONS.close;
    this.closeButton.type = 'button';
    this.closeButton.title = 'Close (Esc)';
    this.closeButton.setAttribute('aria-label', 'Close');
    this.closeButton.addEventListener('click', () => this.close());
    // Only what the agent is doing is announced, not the whole card or its ticking "Updated" line.
    this.now.setAttribute('aria-live', 'polite');
    const header = element('header', '');
    header.append(this.mark, this.title, this.closeButton);
    root.replaceChildren(header, this.about, this.now, this.seen, this.steps, element('p', 'about', 'History starts when this page was opened.'));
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
      steps.push({ at: agent.updatedAt, text, kind: kindOf(agent) });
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

  /** `focus` moves the keyboard focus into the card, for a card opened from the keyboard. */
  show(id: string, focus = false): void {
    if (!this.latest.has(id)) return;
    if (this.shown && this.shown !== id) this.drop(this.shown);
    this.shown = id;
    this.render();
    if (focus) this.closeButton.focus();
  }

  close(): void {
    const sessionKey = this.shown ? this.latest.get(this.shown)?.sessionKey : undefined;
    const focused = this.root.contains(document.activeElement);
    if (this.shown) this.drop(this.shown);
    this.shown = undefined;
    this.root.hidden = true;
    // A mouse user's focus stays where it was; a keyboard user's would fall to the page body.
    if (focused && sessionKey) this.onClose(sessionKey);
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

    if (agent.provider !== this.markProvider) {
      this.markProvider = agent.provider;
      const logo = cliLogo(agent.provider, PROVIDER_NAMES[agent.provider]);
      // The line below the title already names the CLI for a screen reader.
      logo.alt = '';
      this.mark.replaceChildren(logo);
      this.root.style.setProperty('--accent', PROVIDER_COLORS[agent.provider]);
    }
    setText(this.title, agent.parentId ? (agent.agentType ?? 'Helper') : (shortModel(agent.model) ?? PROVIDER_NAMES[agent.provider]));
    setText(
      this.about,
      [PROVIDER_NAMES[agent.provider], agent.parentId ? shortModel(agent.model) : undefined, agent.project].filter(Boolean).join(' · '),
    );
    setText(this.now, this.left ? 'Left the island' : describe(agent));
    this.now.classList.toggle('waiting', agent.needsUser && !this.left);
    setText(this.seen, `Updated ${ago(agent.updatedAt)}`);

    const steps = this.history.get(agent.id) ?? [];
    this.steps.replaceChildren(
      ...[...steps].reverse().map((step) => {
        const row = element('li', step.kind);
        row.append(element('time', '', clock(step.at)), element('span', '', step.text));
        return row;
      }),
    );
  }
}
