import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalize } from '../server/adapters.ts';
import { Engine } from '../server/engine.ts';

type Posted = { event: string; payload: Record<string, unknown> };
type Hook = (call: Record<string, unknown>) => void;

// Drives the real plugin with a stand-in for OpenCode's plugin context and captures what it posts.
async function harness() {
  const posted: Posted[] = [];
  globalThis.fetch = (async (_url: string, init: { body: string }) => {
    posted.push(JSON.parse(init.body));
    return new Response(null, { status: 204 });
  }) as typeof fetch;

  const hooks: Record<string, Hook> = {};
  const queue: unknown[] = [];
  let wake: (() => void) | undefined;
  const ctx = {
    tool: { hook: async (name: string, cb: Hook) => void (hooks[name] = cb) },
    event: {
      async *subscribe() {
        for (;;) {
          while (queue.length) yield queue.shift();
          await new Promise<void>((resolve) => (wake = resolve));
        }
      },
    },
  };
  const plugin = (await import('../hooks/' + 'opencode.js')).default;
  await plugin.setup(ctx);
  // A second instance in the same process hears the same bus, as OpenCode does with two directories.
  await plugin.setup(ctx);

  const settle = () => new Promise((resolve) => setTimeout(resolve, 10));
  return {
    posted,
    hooks,
    async emit(type: string, data: Record<string, unknown>, id = `${type}-${Math.random()}`) {
      queue.push({ id, type, data }, { id, type, data });
      wake?.();
      await settle();
    },
  };
}

test('opencode plugin relays sessions, sub-agents, tools and asks once each', async () => {
  const oc = await harness();
  await oc.emit('session.created', { sessionID: 'root', location: { directory: '/home/me/dotfiles' }, model: { id: 'deepseek-v4.1' } });
  await oc.emit('session.execution.started', { sessionID: 'root' });
  oc.hooks['execute.before']?.({ id: 't1', tool: 'bash', sessionID: 'root', input: { command: 'git status' } });
  await oc.emit('session.created', { sessionID: 'child', parentID: 'root', agent: 'general' });
  oc.hooks['execute.after']?.({ id: 't2', tool: 'read', sessionID: 'child', status: 'error', input: { filePath: '/x/secret/notes.md' } });
  await oc.emit('permission.asked', { id: 'p1', sessionID: 'root', permission: 'bash' });
  await oc.emit('session.execution.succeeded', { sessionID: 'child' });
  await oc.emit('session.execution.succeeded', { sessionID: 'root' });
  await oc.emit('session.deleted', { sessionID: 'root' });

  assert.deepEqual(
    oc.posted.map((p) => p.event),
    ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'SubagentStart', 'PostToolUse', 'PermissionRequest', 'SubagentStop', 'Stop', 'SessionEnd'],
  );
  const start = oc.posted[0]!.payload;
  assert.equal(start.project, 'dotfiles');
  assert.equal(start.model, 'deepseek-v4.1');
  const childTool = oc.posted[4]!.payload;
  assert.deepEqual([childTool.session_id, childTool.agent_id, childTool.failed, childTool.target], ['root', 'child', true, 'notes.md']);
  assert.equal(oc.posted[2]!.payload.target, 'git');

  const engine = new Engine();
  const states = oc.posted.slice(0, 6).flatMap((p) => normalize('opencode', p).flatMap((e) => engine.apply(e, 0)));
  assert.ok(states.length > 0);
  const agents = engine.snapshot();
  assert.equal(agents.length, 2);
  assert.equal(agents.find((a) => !a.parentId)?.needsUser, true);
  assert.equal(agents.find((a) => a.parentId)?.agentType, 'general');
});
