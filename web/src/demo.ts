// The hosted demo has no server: the simulator's fake sessions go through the server's own
// normalization and engine right in the page, and a small panel lets visitors drive them.
import { normalize } from '../../server/adapters.ts';
import { Engine } from '../../server/engine.ts';
import type { ProviderId, ServerMessage, UsageEntry } from '../../shared/protocol.ts';
import { DEFAULT_SESSIONS, type Nudge, type Post, type SimSession, simulateGuests, startSession } from '../../shared/simulation.ts';

const HOUR = 3_600_000;
const MAX_SESSIONS = 12;

function fakeUsage(now: number): UsageEntry[] {
  return [
    {
      id: 'claude',
      label: 'Claude Max',
      provider: 'claude',
      windows: [
        { label: '5h', usedPercent: 42, resetsAt: now + 2.4 * HOUR },
        { label: '7d', usedPercent: 18, resetsAt: now + 96 * HOUR },
      ],
      updatedAt: now,
    },
    {
      id: 'codex',
      label: 'ChatGPT Plus',
      provider: 'codex',
      windows: [
        { label: '5h', usedPercent: 67, resetsAt: now + 1.1 * HOUR },
        { label: '7d', usedPercent: 31, resetsAt: now + 120 * HOUR },
      ],
      updatedAt: now,
    },
    {
      id: 'antigravity:gemini',
      label: 'Antigravity',
      provider: 'antigravity',
      windows: [
        { label: '5h', usedPercent: 12, resetsAt: now + 3.6 * HOUR },
        { label: '7d', usedPercent: 9, resetsAt: now + 140 * HOUR },
      ],
      updatedAt: now,
    },
    {
      id: 'antigravity:third-party',
      label: 'Antigravity · other models (Claude, GPT)',
      provider: 'antigravity',
      windows: [
        { label: '5h', usedPercent: 35, resetsAt: now + 3.6 * HOUR },
        { label: '7d', usedPercent: 22, resetsAt: now + 140 * HOUR },
      ],
      updatedAt: now,
    },
    {
      id: 'copilot',
      label: 'GitHub Copilot',
      provider: 'copilot',
      windows: [{ label: 'month', usedPercent: 24, resetsAt: now + 17 * 24 * HOUR }],
      note: '228/300 premium requests',
      updatedAt: now,
    },
  ];
}

const CLIS: { provider: ProviderId; label: string; models: [label: string, id: string][] }[] = [
  {
    provider: 'claude',
    label: 'Claude Code',
    models: [
      ['Fable', 'claude-fable-5-2'],
      ['Opus', 'claude-opus-5-5'],
      ['Sonnet', 'claude-sonnet-5-5'],
      ['Haiku', 'claude-haiku-5-5'],
    ],
  },
  {
    provider: 'codex',
    label: 'Codex CLI',
    models: [
      ['GPT-5.5 Codex', 'gpt-5.5-codex'],
      ['GPT-5.5', 'gpt-5.5'],
      ['GPT-5.5 mini', 'gpt-5.5-mini'],
    ],
  },
  {
    provider: 'antigravity',
    label: 'Antigravity',
    models: [
      ['Gemini 3.5 Pro', 'gemini-3.5-pro'],
      ['Gemini 3.5 Flash', 'gemini-3.5-flash'],
      ['Gemini Neon', 'gemini-neon'],
      ['Claude Sonnet', 'claude-sonnet-5-5'],
    ],
  },
  {
    provider: 'copilot',
    label: 'Copilot CLI',
    models: [
      ['GPT-5.4 mini', 'gpt-5.4-mini'],
      ['Claude Sonnet', 'claude-sonnet-5-5'],
      ['MAI Code 2 Flash', 'mai-code-2-flash'],
    ],
  },
  {
    provider: 'opencode',
    label: 'OpenCode',
    models: [
      ['DeepSeek V4.1', 'deepseek-v4.1'],
      ['Kimi K3', 'kimi-k3'],
      ['Claude Sonnet', 'claude-sonnet-5-5'],
      ['GPT-5.5', 'gpt-5.5'],
    ],
  },
];

const PROJECTS = ['side-quest', 'mobile-app', 'dotfiles', 'ml-lab', 'infra', 'portfolio', 'chatbot', 'game-mod', 'blog'];

const STYLE = `
#playground {
  position: fixed; top: 14px; right: 14px; z-index: 5; width: 230px;
  padding: 8px 10px; border-radius: 14px; font-size: 12px;
  background: rgb(255 255 255 / 0.82); backdrop-filter: blur(8px);
  box-shadow: 0 6px 20px rgb(40 70 110 / 0.15);
}
#playground.closed { width: auto; }
#playground.closed .pg-body { display: none; }
#playground .pg-toggle {
  width: 100%; border: 0; background: none; padding: 2px 0; font: inherit; font-weight: 700;
  font-size: 13px; color: inherit; cursor: pointer; text-align: left;
}
#playground:not(.closed) .pg-toggle::after { content: '✕'; float: right; opacity: 0.6; }
#playground h2 { margin: 8px 0 4px; font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; opacity: 0.65; }
#playground select, #playground button.pg-btn {
  font: inherit; color: inherit; border-radius: 7px; border: 1px solid rgb(0 0 0 / 0.12);
  background: rgb(255 255 255 / 0.7); padding: 3px 6px;
}
#playground select { width: 100%; margin-bottom: 4px; }
#playground button.pg-btn { cursor: pointer; }
#playground button.pg-btn:disabled { opacity: 0.4; cursor: default; }
#playground .pg-primary { width: 100%; background: #4f8cff; border-color: #4f8cff; color: #fff; font-weight: 700; }
#playground .pg-actions { display: grid; grid-template-columns: 1fr 1fr; gap: 4px; }
#playground p { margin: 6px 0 0; font-size: 11px; opacity: 0.7; }
/* The inspector opens below the folded Try it button, never under it. */
body.demo #inspector { top: 64px; max-height: calc(100vh - 170px); max-height: calc(100dvh - 170px); }
@media (max-width: 600px) { body.demo #inspector { max-height: 45vh; max-height: 45dvh; } }
body.night #playground { background: rgb(22 28 44 / 0.78); box-shadow: 0 6px 20px rgb(0 0 0 / 0.35); }
body.night #playground select, body.night #playground button.pg-btn:not(.pg-primary) {
  background: rgb(255 255 255 / 0.1); border-color: rgb(255 255 255 / 0.15);
}
`;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...children: (Node | string)[]) {
  const node: HTMLElementTagNameMap[K] = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

function createPlayground(sessions: Map<string, SimSession>, spawn: (provider: ProviderId, model: string) => string) {
  document.head.append(el('style', { textContent: STYLE }));

  const provider = el('select', { ariaLabel: 'CLI' });
  for (const cli of CLIS) provider.append(el('option', { value: cli.provider, textContent: cli.label }));
  const model = el('select', { ariaLabel: 'Model' });
  const fillModels = () => {
    const cli = CLIS.find((c) => c.provider === provider.value)!;
    model.replaceChildren(...cli.models.map(([label, id]) => el('option', { value: id, textContent: label })));
  };
  provider.addEventListener('change', fillModels);
  fillModels();
  const spawnButton = el('button', { className: 'pg-btn pg-primary', type: 'button', textContent: 'Spawn session' });

  const target = el('select', { ariaLabel: 'Session' });
  const action = (label: string, title: string) => el('button', { className: 'pg-btn', type: 'button', textContent: label, title });
  const helpers = action('Helpers', 'Spawn sub-agents on the next step');
  const ask = action('Ask me', 'Wait for your approval: the yellow !');
  const fail = action('Fail a tool', 'Make the next tool call fail: a puff of smoke');
  const end = action('End', 'Close the session');
  const hint = el('p');

  const refresh = () => {
    const kept = target.value;
    target.replaceChildren(
      ...[...sessions.values()].map(({ spec }) => el('option', { value: spec.id, textContent: `${spec.project} · ${spec.model}` })),
    );
    if (sessions.has(kept)) target.value = kept;
    const chosen = sessions.get(target.value);
    for (const button of [helpers, ask, fail, end]) button.disabled = !chosen;
    // Antigravity reports no sub-agents, Codex no failed calls, Copilot no permission prompts.
    if (chosen?.spec.provider === 'antigravity') helpers.disabled = true;
    if (chosen?.spec.provider === 'codex') fail.disabled = true;
    if (chosen?.spec.provider === 'copilot') ask.disabled = true;
    hint.textContent =
      chosen?.spec.provider === 'antigravity'
        ? "Antigravity reports no sub-agents, so it can't show helpers."
        : chosen?.spec.provider === 'codex'
          ? 'Codex has no hook for failed tool calls.'
          : chosen?.spec.provider === 'copilot'
            ? "Copilot has no hook for permission prompts, so it can't show the !."
            : '';
    spawnButton.disabled = sessions.size >= MAX_SESSIONS;
  };
  target.addEventListener('change', refresh);

  const poke = (what: Nudge) => () => sessions.get(target.value)?.nudge(what);
  helpers.addEventListener('click', poke('helpers'));
  ask.addEventListener('click', poke('ask'));
  fail.addEventListener('click', poke('fail'));
  end.addEventListener('click', () => {
    sessions.get(target.value)?.stop();
    sessions.delete(target.value);
    refresh();
  });
  spawnButton.addEventListener('click', () => {
    const id = spawn(provider.value as ProviderId, model.value);
    refresh();
    target.value = id;
    refresh();
  });

  const toggle = el('button', { className: 'pg-toggle', type: 'button', textContent: '✦ Try it' });
  const panel = el(
    'section',
    { id: 'playground', ariaLabel: 'Demo controls' },
    toggle,
    el(
      'div',
      { className: 'pg-body' },
      el('h2', { textContent: 'New session' }),
      provider,
      model,
      spawnButton,
      el('h2', { textContent: 'Poke a session' }),
      target,
      el('div', { className: 'pg-actions' }, helpers, ask, fail, end),
      hint,
    ),
  );
  const setOpen = (open: boolean) => {
    panel.classList.toggle('closed', !open);
    toggle.setAttribute('aria-expanded', String(open));
  };
  // One card at a time: opening the panel closes the inspector, and an agent's card folds the panel.
  const inspector = document.getElementById('inspector');
  toggle.addEventListener('click', () => {
    const opening = panel.classList.contains('closed');
    if (opening) inspector?.querySelector<HTMLButtonElement>('header button')?.click();
    setOpen(opening);
  });
  if (inspector) {
    new MutationObserver(() => {
      if (!inspector.hidden) setOpen(false);
    }).observe(inspector, { attributes: true, attributeFilter: ['hidden'] });
  }
  // A small frame, like the landing page's, starts folded so the islands stay visible.
  setOpen(innerWidth >= 900 && innerHeight >= 600);
  document.body.append(panel);
  refresh();
  return refresh;
}

export function startDemo(handle: (message: ServerMessage) => void): void {
  const engine = new Engine();
  handle({ type: 'snapshot', agents: [], usage: fakeUsage(Date.now()) });
  const post: Post = (provider, event, payload) => {
    // A guest outliving its ended host would bring the host's island back with no way to end it.
    if (typeof payload.host_session === 'string' && !sessions.has(payload.host_session)) return;
    const now = Date.now();
    // Antigravity has no end hook (the server drops it once silent), but the demo ends it at once.
    const events =
      provider === 'antigravity' && event === 'SessionEnd'
        ? [{ provider, sessionId: String(payload.conversationId), kind: 'session.end' as const }]
        : normalize(provider, { event, payload });
    for (const e of events) for (const message of engine.apply(e, now)) handle(message);
  };

  const sessions = new Map<string, SimSession>();
  for (const spec of DEFAULT_SESSIONS) sessions.set(spec.id, startSession(post, spec));
  void simulateGuests(post);

  let spawned = 0;
  createPlayground(sessions, (provider, model) => {
    const id = `demo-${++spawned}`;
    const project = PROJECTS[(spawned - 1) % PROJECTS.length]!;
    sessions.set(id, startSession(post, { provider, id, project, model, helpers: provider !== 'antigravity' }));
    return id;
  });
}
