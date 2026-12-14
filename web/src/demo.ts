// The hosted demo has no server: the simulator's fake sessions go through the server's own
// normalization and engine right in the page.
import { normalize } from '../../server/adapters.ts';
import { Engine } from '../../server/engine.ts';
import type { ServerMessage, UsageEntry } from '../../shared/protocol.ts';
import { simulateSessions } from '../../shared/simulation.ts';

const HOUR = 3_600_000;

function fakeUsage(now: number): UsageEntry[] {
  return [
    {
      id: 'claude',
      label: 'Claude Max',
      provider: 'claude',
      windows: [
        { label: '5h', usedPercent: 42, resetsAt: now + 2.4 * HOUR },
        { label: 'week', usedPercent: 18, resetsAt: now + 96 * HOUR },
      ],
      updatedAt: now,
    },
    {
      id: 'codex',
      label: 'ChatGPT Plus',
      provider: 'codex',
      windows: [
        { label: '5h', usedPercent: 67, resetsAt: now + 1.1 * HOUR },
        { label: 'week', usedPercent: 31, resetsAt: now + 120 * HOUR },
      ],
      updatedAt: now,
    },
    {
      id: 'antigravity:gemini',
      label: 'Antigravity',
      provider: 'antigravity',
      windows: [{ label: '5h', usedPercent: 12, resetsAt: now + 3.6 * HOUR }],
      updatedAt: now,
    },
  ];
}

export function startDemo(handle: (message: ServerMessage) => void): void {
  const engine = new Engine();
  handle({ type: 'snapshot', agents: [], usage: fakeUsage(Date.now()) });
  void simulateSessions((provider, event, payload) => {
    const now = Date.now();
    for (const e of normalize(provider, { event, payload })) for (const message of engine.apply(e, now)) handle(message);
  });
}
