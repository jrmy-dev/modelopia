import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalize } from '../server/adapters.ts';
import { Engine } from '../server/engine.ts';

function feed(engine: Engine, event: string, payload: object) {
  return normalize('claude', { event, payload: { session_id: 's1', ...payload } }).flatMap((e) => engine.apply(e, 0));
}

for (const event of ['Interrupt', 'StopFailure']) {
  test(`a claude ${event} ends the turn and clears the question mark`, () => {
    const engine = new Engine();
    feed(engine, 'UserPromptSubmit', {});
    feed(engine, 'PreToolUse', { tool_name: 'Bash', target: 'npm' });
    feed(engine, 'PermissionRequest', { tool_name: 'Bash' });
    assert.equal(engine.snapshot()[0]?.needsUser, true);

    feed(engine, event, {});
    const [agent] = engine.snapshot();
    assert.equal(agent?.activity, 'idle');
    assert.equal(agent?.needsUser, false);
    assert.equal(agent?.tool, undefined);
  });
}

test('the late permission notification after a PermissionRequest changes nothing', () => {
  const engine = new Engine();
  feed(engine, 'PreToolUse', { tool_name: 'Bash' });
  feed(engine, 'PermissionRequest', { tool_name: 'Bash' });
  const before = structuredClone(engine.snapshot());
  feed(engine, 'Notification', { notification_type: 'permission_prompt' });
  assert.deepEqual(engine.snapshot(), before);
});
