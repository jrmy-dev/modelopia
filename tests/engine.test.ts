import assert from 'node:assert/strict';
import { test } from 'node:test';
import { categorize, normalize } from '../server/adapters.ts';
import { Engine, STALE_AFTER_MS, OPENCODE_IDLE_AFTER_MS } from '../server/engine.ts';
import type { ProviderId } from '../shared/protocol.ts';

function feed(engine: Engine, provider: ProviderId, event: string, payload: object, now = 0) {
  return normalize(provider, { event, payload }).flatMap((e) => engine.apply(e, now));
}

test('categorize maps tool names of every CLI to an activity', () => {
  assert.equal(categorize('Read'), 'read');
  assert.equal(categorize('grep_search'), 'read');
  assert.equal(categorize('apply_patch'), 'edit');
  assert.equal(categorize('replace_file_content'), 'edit');
  assert.equal(categorize('Bash'), 'shell');
  assert.equal(categorize('run_command'), 'shell');
  assert.equal(categorize('WebSearch'), 'web');
  assert.equal(categorize('search_web'), 'web');
  assert.equal(categorize('Agent'), 'delegate');
  assert.equal(categorize('SubagentHandback'), 'tool');
  assert.equal(categorize('mcp__thing__do'), 'tool');
});

test('normalize ignores malformed input instead of throwing', () => {
  assert.deepEqual(normalize('claude', null), []);
  assert.deepEqual(normalize('claude', { payload: [] }), []);
  assert.deepEqual(normalize('claude', { payload: { hook_event_name: 'PreToolUse' } }), []);
  assert.deepEqual(normalize('codex', { payload: { session_id: 's', hook_event_name: 'Unknown' } }), []);
  assert.deepEqual(normalize('antigravity', { payload: { conversationId: 'c' } }), []);
});

test('a claude session moves through activities and ends', () => {
  const engine = new Engine();
  feed(engine, 'claude', 'SessionStart', { session_id: 's1', model: 'claude-fable-5-2', project: 'demo' });
  feed(engine, 'claude', 'PreToolUse', { session_id: 's1', tool_name: 'Edit' });

  const [agent] = engine.snapshot();
  assert.equal(agent?.id, 'claude:s1');
  assert.equal(agent?.activity, 'edit');
  assert.equal(agent?.model, 'claude-fable-5-2');
  assert.equal(agent?.project, 'demo');

  feed(engine, 'claude', 'Notification', { session_id: 's1', notification_type: 'permission_prompt' });
  assert.equal(engine.snapshot()[0]?.needsUser, true);

  feed(engine, 'claude', 'Stop', { session_id: 's1' });
  assert.equal(engine.snapshot()[0]?.activity, 'idle');
  assert.equal(engine.snapshot()[0]?.needsUser, false);

  const removed = feed(engine, 'claude', 'SessionEnd', { session_id: 's1' });
  assert.deepEqual(removed, [{ type: 'remove', id: 'claude:s1' }]);
  assert.equal(engine.snapshot().length, 0);
});

test('copilot camelCase hooks drive a session without letting sub-agents end its turn', () => {
  const engine = new Engine();
  feed(engine, 'copilot', 'sessionStart', { session_id: 'c1', model: 'gpt-5.4-mini', project: 'demo' });
  feed(engine, 'copilot', 'userPromptSubmitted', { session_id: 'c1' });
  feed(engine, 'copilot', 'preToolUse', { session_id: 'c1', tool_name: 'bash' });
  assert.equal(engine.snapshot()[0]?.activity, 'shell');

  feed(engine, 'copilot', 'subagentStart', { session_id: 'c1', agent_id: 'a1', agent_type: 'explore' });
  feed(engine, 'copilot', 'agentStop', { session_id: 'c1', agent_id: 'a1' });
  assert.equal(engine.snapshot().find((a) => !a.parentId)?.activity, 'shell');

  feed(engine, 'copilot', 'postToolUse', { session_id: 'c1', tool_name: 'bash', failed: true }, 40);
  assert.equal(engine.snapshot().find((a) => !a.parentId)?.failedAt, 40);

  feed(engine, 'copilot', 'subagentStop', { session_id: 'c1', agent_id: 'a1' });
  feed(engine, 'copilot', 'agentStop', { session_id: 'c1' });
  assert.equal(engine.snapshot()[0]?.activity, 'idle');
  assert.deepEqual(feed(engine, 'copilot', 'sessionEnd', { session_id: 'c1' }), [{ type: 'remove', id: 'copilot:c1' }]);
});

test('settle idles a cancelled run and ends a shut-down session, but not for an older stop', () => {
  const engine = new Engine();
  feed(engine, 'copilot', 'userPromptSubmitted', { session_id: 'c1' }, 10_000);
  feed(engine, 'copilot', 'subagentStart', { session_id: 'c1', agent_id: 'a1' }, 10_000);

  assert.deepEqual(engine.settle('copilot', () => ({ kind: 'turn.end', at: 1_000 }), 19_000), []);
  engine.settle('copilot', (id) => (id === 'c1' ? { kind: 'turn.end', at: 12_000 } : undefined), 19_000);
  assert.deepEqual(
    engine.snapshot().map((a) => [a.id, a.activity]),
    [['copilot:c1', 'idle']],
  );

  feed(engine, 'copilot', 'userPromptSubmitted', { session_id: 'c1' }, 20_000);
  const removed = engine.settle('copilot', () => ({ kind: 'session.end', at: 21_000 }), 22_000);
  assert.deepEqual(removed, [{ type: 'remove', id: 'copilot:c1' }]);
});

test('sub-agents share the session island and leave on stop', () => {
  const engine = new Engine();
  feed(engine, 'codex', 'SubagentStart', { session_id: 's1', agent_id: 'a1', agent_type: 'explorer' });
  feed(engine, 'codex', 'PreToolUse', { session_id: 's1', agent_id: 'a1', tool_name: 'shell' });

  const agents = engine.snapshot();
  assert.equal(agents.length, 2);
  const sub = agents.find((a) => a.parentId);
  assert.equal(sub?.sessionKey, 'codex:s1');
  assert.equal(sub?.activity, 'shell');
  assert.equal(agents.find((a) => !a.parentId)?.activity, 'idle');

  feed(engine, 'codex', 'SubagentStop', { session_id: 's1', agent_id: 'a1' });
  assert.equal(engine.snapshot().length, 1);
});

test('antigravity payloads are understood and question tools ask for the user', () => {
  const engine = new Engine();
  feed(engine, 'antigravity', 'PreInvocation', { conversationId: 'c1', modelName: 'gemini-3.5-pro' });
  assert.equal(engine.snapshot()[0]?.activity, 'thinking');
  assert.equal(engine.snapshot()[0]?.model, 'gemini-3.5-pro');

  feed(engine, 'antigravity', 'PreToolUse', { conversationId: 'c1', tool: 'ask_question' });
  assert.equal(engine.snapshot()[0]?.needsUser, true);
});

test('prune drops sessions that went silent', () => {
  const engine = new Engine();
  feed(engine, 'antigravity', 'SessionStart', { conversationId: 'old' }, 0);
  feed(engine, 'claude', 'SessionStart', { session_id: 'fresh' }, STALE_AFTER_MS);
  const removed = engine.prune(STALE_AFTER_MS + 1);
  assert.deepEqual(removed, [{ type: 'remove', id: 'antigravity:old' }]);
});

test('idle OpenCode sessions expire sooner than busy ones', () => {
  const engine = new Engine();
  feed(engine, 'opencode', 'Stop', { session_id: 'closed' }, 0);
  feed(engine, 'opencode', 'PreToolUse', { session_id: 'busy', tool_name: 'bash' }, 0);
  const removed = engine.prune(OPENCODE_IDLE_AFTER_MS);
  assert.deepEqual(removed, [{ type: 'remove', id: 'opencode:closed' }]);
});

test('a CLI launched by a Claude session joins that session island and leaves after its turn', () => {
  const engine = new Engine();
  feed(engine, 'claude', 'SessionStart', { session_id: 'host', host_session: 'host' });
  feed(engine, 'antigravity', 'PreToolUse', { conversationId: 'guest', host_session: 'host', tool: 'read_file', modelName: 'gemini-3.5-pro' });

  const guest = engine.snapshot().find((a) => a.id === 'antigravity:guest');
  assert.equal(guest?.sessionKey, 'claude:host');
  assert.equal(guest?.parentId, 'claude:host');
  assert.equal(guest?.model, 'gemini-3.5-pro');
  assert.equal(engine.snapshot().find((a) => a.id === 'claude:host')?.parentId, undefined);

  const messages = feed(engine, 'antigravity', 'Stop', { conversationId: 'guest', host_session: 'host' });
  assert.deepEqual(messages, [{ type: 'remove', id: 'antigravity:guest' }]);
  assert.deepEqual(engine.snapshot().map((a) => a.id), ['claude:host']);
});

test('usage parsers read each CLI format', async () => {
  const { parseAgyUsage, parseClaudeRateLimits, parseCodexRollout, parseCopilotUser } = await import('../server/usage.ts');
  const now = Date.parse('2026-12-14T10:00:00Z');

  const agy = parseAgyUsage(
    {
      command: {
        data: {
          groups: [
            {
              name: 'Gemini Models',
              buckets: [
                { window: '5h', remaining_fraction: 0.75, reset_time: '2026-12-14T13:00:00Z' },
                { window: 'weekly', remaining_fraction: 0.9, reset_time: '2026-12-13T00:00:00Z' },
              ],
            },
            { name: 'Claude and GPT models', buckets: [{ window: '5h', remaining_fraction: 1 }] },
          ],
        },
      },
    },
    now,
  );
  assert.deepEqual(agy.map((e) => e.id), ['antigravity:gemini', 'antigravity:third-party']);
  assert.deepEqual(agy[0]?.windows[0], { label: '5h', usedPercent: 25, resetsAt: Date.parse('2026-12-14T13:00:00Z') });
  assert.deepEqual(agy[0]?.windows[1], { label: '7d', usedPercent: 0 }, 'a window past its reset time is full again');

  const claude = parseClaudeRateLimits({ seven_day: { used_percentage: 63.2, resets_at: now / 1000 + 60 } }, now);
  assert.deepEqual(claude?.windows.map((w) => [w.label, w.usedPercent]), [['7d', 63]]);
  assert.equal(parseClaudeRateLimits({}, now), undefined);

  const paid = JSON.stringify({ payload: { rate_limits: { primary: { used_percent: 40, window_minutes: 300, resets_at: now / 1000 + 60 }, secondary: { used_percent: 5, window_minutes: 10080 }, plan_type: 'plus' } } });
  assert.deepEqual(parseCodexRollout(`garbage\n${paid}\n`, now)?.windows.map((w) => w.usedPercent), [40, 5]);
  assert.equal(parseCodexRollout(paid, now)?.label, 'ChatGPT Plus');

  const empty = JSON.stringify({ payload: { rate_limits: { primary: null, secondary: null, plan_type: null } } });
  assert.equal(parseCodexRollout(empty, now)?.note, 'no limits reported');
  const blocked = JSON.stringify({ payload: { type: 'task_complete', error: { message: 'You hit your usage limit. Upgrade, or try again at Jan 6th, 2027 5:56 PM.', codex_error_info: 'usage_limit_exceeded' } } });
  const codex = parseCodexRollout(`${empty}\n${blocked}`, now);
  assert.equal(codex?.windows[0]?.usedPercent, 100);
  assert.equal(new Date(codex!.windows[0]!.resetsAt!).getFullYear(), 2027);
  assert.equal(parseCodexRollout(`${blocked}\n${empty}`, now)?.note, 'limit reached', 'an empty report does not hide a known limit');

  const copilot = parseCopilotUser(
    { quota_reset_date_utc: '2027-01-01T00:00:00.000Z', quota_snapshots: { premium_interactions: { percent_remaining: 95.3, remaining: 190, entitlement: 200, unlimited: false } } },
    now,
  );
  assert.deepEqual(copilot?.windows, [{ label: 'month', usedPercent: 5, resetsAt: Date.parse('2027-01-01T00:00:00.000Z') }]);
  assert.equal(copilot?.note, '190/200 premium requests');
});

test('a session whose CLI process died is reaped', () => {
  const engine = new Engine();
  feed(engine, 'claude', 'SessionStart', { session_id: 'gone', pid: 111 });
  feed(engine, 'claude', 'SessionStart', { session_id: 'alive', pid: 222 });
  feed(engine, 'antigravity', 'SessionStart', { conversationId: 'unknown-pid' });
  const removed = engine.reap((pid) => pid !== 111);
  assert.deepEqual(removed, [{ type: 'remove', id: 'claude:gone' }]);
  assert.equal(engine.snapshot().length, 2);
});

test('a tool call carries its target, and a failure is recorded once', () => {
  const engine = new Engine();
  feed(engine, 'claude', 'PreToolUse', { session_id: 's', tool_name: 'Edit', target: 'island.ts' }, 10);
  assert.equal(engine.snapshot()[0]?.target, 'island.ts');

  feed(engine, 'claude', 'PostToolUseFailure', { session_id: 's', tool_name: 'Edit' }, 20);
  assert.equal(engine.snapshot()[0]?.failedAt, 20);
  assert.equal(engine.snapshot()[0]?.target, undefined);
  assert.equal(engine.snapshot()[0]?.activity, 'thinking');

  feed(engine, 'claude', 'PostToolUseFailure', { session_id: 's', tool_name: 'Bash', is_interrupt: true }, 30);
  assert.equal(engine.snapshot()[0]?.failedAt, 20, 'an interrupted tool is not a failure');

  feed(engine, 'antigravity', 'PostToolUse', { conversationId: 'c', tool: 'run_command', failed: true }, 40);
  assert.equal(engine.snapshot().find((a) => a.provider === 'antigravity')?.failedAt, 40);
});

test('claude limits are read from a headless stream', async () => {
  const { parseClaudeStream } = await import('../server/usage.ts');
  const now = 1_797_000_000_000;
  const stream = [
    '{"type":"system","subtype":"init"}',
    '{"type":"rate_limit_event","rate_limit_info":{"status":"allowed","unifiedWindows":{"five_hour":{"utilization":0.12,"resetsAt":1797010000},"seven_day":{"utilization":0.66,"resetsAt":1797397200}}}}',
    '{"type":"result","subtype":"success"}',
  ].join('\n');
  assert.deepEqual(parseClaudeStream(stream, now)?.windows, [
    { label: '5h', usedPercent: 12, resetsAt: 1797010000000 },
    { label: '7d', usedPercent: 66, resetsAt: 1797397200000 },
  ]);
  assert.equal(parseClaudeStream('{"type":"result"}', now), undefined);
});

test('an idle Claude session cannot roll the shared limits back', async () => {
  const { mergeClaudeWindows } = await import('../server/usage.ts');
  const now = 1_797_000_000_000;
  const reset = 1_797_010_000_000;
  const live = [{ label: '5h', usedPercent: 2, resetsAt: reset }];

  assert.deepEqual(mergeClaudeWindows(live, [{ label: '5h', usedPercent: 1, resetsAt: reset }], now), live, 'same window, lower figure: stale');
  assert.deepEqual(mergeClaudeWindows(live, [{ label: '5h', usedPercent: 3, resetsAt: reset }], now), [{ label: '5h', usedPercent: 3, resetsAt: reset }]);
  assert.deepEqual(mergeClaudeWindows(live, [{ label: '5h', usedPercent: 40, resetsAt: reset - 5 * 3_600_000 }], now), live, 'older window: stale');
  assert.deepEqual(mergeClaudeWindows(live, [{ label: '5h', usedPercent: 0 }], now), live, 'ended window: stale');

  const next = [{ label: '5h', usedPercent: 1, resetsAt: reset + 5 * 3_600_000 }];
  assert.deepEqual(mergeClaudeWindows(live, next, now), next, 'a newer window starts over');
  assert.deepEqual(mergeClaudeWindows(live, [{ label: '5h', usedPercent: 0 }], reset + 1), [{ label: '5h', usedPercent: 0 }], 'known window has ended');
  assert.deepEqual(mergeClaudeWindows([], live, now), live);
});

test('a Claude launched by a Claude desktop session joins its island', () => {
  const engine = new Engine();
  feed(engine, 'claude', 'SessionStart', { session_id: 'parent', host_session: 'parent', host_group: 'local_1', attended: true });
  feed(engine, 'claude', 'PreToolUse', { session_id: 'child', host_session: 'child', host_group: 'local_1', attended: false, tool_name: 'Read' });

  const child = engine.snapshot().find((a) => a.id === 'claude:child');
  assert.equal(child?.sessionKey, 'claude:parent');
  assert.equal(child?.parentId, 'claude:parent');

  feed(engine, 'claude', 'Stop', { session_id: 'child', host_session: 'child', host_group: 'local_1', attended: false });
  assert.deepEqual(engine.snapshot().map((a) => a.id), ['claude:parent']);

  feed(engine, 'claude', 'SessionStart', { session_id: 'alone', host_session: 'alone', host_group: 'local_2', attended: false });
  assert.equal(engine.snapshot().find((a) => a.id === 'claude:alone')?.sessionKey, 'claude:alone', 'no known owner: it keeps its own island');
});

test('settle sends a cancelled Copilot guest home with its sub-agents', () => {
  const engine = new Engine();
  feed(engine, 'claude', 'SessionStart', { session_id: 'host' }, 10_000);
  feed(engine, 'copilot', 'preToolUse', { session_id: 'g1', host_session: 'host', tool_name: 'bash' }, 10_000);
  feed(engine, 'copilot', 'subagentStart', { session_id: 'g1', host_session: 'host', agent_id: 'a1' }, 10_000);

  const removed = engine.settle('copilot', (id) => (id === 'g1' ? { kind: 'turn.end', at: 12_000 } : undefined), 19_000);
  assert.deepEqual(removed, [{ type: 'remove', id: 'copilot:g1' }, { type: 'remove', id: 'copilot:g1:a1' }]);
  assert.deepEqual(engine.snapshot().map((a) => a.id), ['claude:host']);
});

test('prune drops a silent sub-agent while its host keeps working', () => {
  const engine = new Engine();
  feed(engine, 'codex', 'SubagentStart', { session_id: 's', agent_id: 'lost' }, 0);
  feed(engine, 'codex', 'SubagentStart', { session_id: 's', agent_id: 'busy' }, 0);
  feed(engine, 'codex', 'PreToolUse', { session_id: 's', agent_id: 'busy', tool_name: 'shell' }, STALE_AFTER_MS);
  feed(engine, 'codex', 'UserPromptSubmit', { session_id: 's' }, 2 * STALE_AFTER_MS - 1);

  assert.deepEqual(engine.prune(STALE_AFTER_MS + 1), [{ type: 'remove', id: 'codex:s:lost' }]);
  assert.deepEqual(engine.snapshot().map((a) => a.id), ['codex:s', 'codex:s:busy']);
});

test('a guest stays while its own sub-agent works', () => {
  const engine = new Engine();
  feed(engine, 'claude', 'SessionStart', { session_id: 'host' }, 0);
  feed(engine, 'copilot', 'subagentStart', { session_id: 'g1', host_session: 'host', agent_id: 'a1' }, 0);
  feed(engine, 'copilot', 'preToolUse', { session_id: 'g1', host_session: 'host', agent_id: 'a1', tool_name: 'bash' }, STALE_AFTER_MS);
  feed(engine, 'claude', 'UserPromptSubmit', { session_id: 'host' }, STALE_AFTER_MS);

  assert.deepEqual(engine.prune(STALE_AFTER_MS + 1), []);
});

test('an ended owner does not come back with a later guest of its group', () => {
  const engine = new Engine();
  feed(engine, 'claude', 'SessionStart', { session_id: 'parent', host_group: 'g', attended: true });
  feed(engine, 'claude', 'SessionEnd', { session_id: 'parent', host_group: 'g', attended: true });
  assert.deepEqual(engine.snapshot(), []);

  feed(engine, 'claude', 'PreToolUse', { session_id: 'child', host_group: 'g', attended: false, tool_name: 'Read' });
  assert.deepEqual(engine.snapshot().map((a) => a.id), ['claude:child']);
});

test('a host that ends takes its guests along', () => {
  const engine = new Engine();
  feed(engine, 'claude', 'SessionStart', { session_id: 'h' });
  feed(engine, 'antigravity', 'PreToolUse', { conversationId: 'guest', host_session: 'h', tool: 'read_file' });
  const removed = feed(engine, 'claude', 'SessionEnd', { session_id: 'h' });
  assert.deepEqual(removed.map((m) => m.type === 'remove' && m.id).sort(), ['antigravity:guest', 'claude:h']);
  assert.deepEqual(engine.snapshot(), []);
});
