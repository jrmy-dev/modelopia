import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AgentState } from '../shared/protocol.ts';
import { lookOf } from '../web/src/look.ts';

function agent(model: string | undefined, parentId?: string, provider: AgentState['provider'] = 'claude'): AgentState {
  return { id: 'a', sessionKey: 's', provider, parentId, model, activity: 'idle', needsUser: false, updatedAt: 0 };
}

test('each model line gets its own character', () => {
  const variant = (model: string) => lookOf(agent(model), model).variant.id;
  assert.equal(variant('claude-fable-5-2'), 'fable');
  assert.equal(variant('claude-opus-5-5'), 'opus');
  assert.equal(variant('claude-sonnet-5-5'), 'sonnet');
  assert.equal(variant('claude-haiku-5-5'), 'haiku');
  assert.equal(variant('gpt-5.5-codex'), 'codex');
  assert.equal(variant('gpt-5.6-terra'), 'gpt');
  assert.equal(variant('gpt-5.5-mini'), 'gpt-mini');
  assert.equal(variant('gemini-3.5-pro'), 'gemini-pro', '"gemini" must not be read as a mini model');
  assert.equal(variant('gemini-3.5-flash'), 'flash');
  assert.equal(variant('gemini-4-neon-high'), 'neon');
  assert.equal(variant('some-local-llm'), 'other');
});

test('a helper is always smaller than the agent leading its session', () => {
  const models = ['claude-fable-5-2', 'claude-haiku-5-5', 'gpt-5.5-mini', 'gemini-4-neon-high', 'gemini-3.5-flash', undefined];
  for (const leader of models) {
    const main = lookOf(agent(leader), leader).scale;
    for (const own of models) {
      const helper = lookOf(agent(own, 'main'), leader).scale;
      assert.ok(helper < main, `helper ${own} (${helper}) under leader ${leader} (${main})`);
    }
  }
});
