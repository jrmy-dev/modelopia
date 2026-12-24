import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { copilotStop } from '../server/copilot.ts';
import { Engine } from '../server/engine.ts';
import { normalize } from '../server/adapters.ts';

const home = mkdtempSync(join(tmpdir(), 'modelopia-copilot-'));
const previous = process.env.COPILOT_HOME;
process.env.COPILOT_HOME = home;
after(() => {
  if (previous === undefined) delete process.env.COPILOT_HOME;
  else process.env.COPILOT_HOME = previous;
  rmSync(home, { recursive: true, force: true });
});

let next = 0;
/** Writes a synthetic session log and returns its id. */
function session(events: object[]): string {
  const id = `00000000-0000-4000-8000-${String(++next).padStart(12, '0')}`;
  mkdirSync(join(home, 'session-state', id), { recursive: true });
  writeFileSync(join(home, 'session-state', id, 'events.jsonl'), events.map((e) => JSON.stringify(e)).join('\n') + '\n');
  return id;
}

test('an abort after the last prompt ends the turn at its time', () => {
  const id = session([
    { type: 'user.message', timestamp: '2026-12-20T10:00:00Z' },
    { type: 'abort', timestamp: '2026-12-20T10:01:00Z' },
  ]);
  assert.deepEqual(copilotStop(id), { kind: 'turn.end', at: Date.parse('2026-12-20T10:01:00Z') });
});

test('a shutdown ends the session', () => {
  const id = session([
    { type: 'abort', timestamp: '2026-12-20T10:01:00Z' },
    { type: 'session.shutdown', timestamp: '2026-12-20T10:02:00Z' },
  ]);
  assert.deepEqual(copilotStop(id), { kind: 'session.end', at: Date.parse('2026-12-20T10:02:00Z') });
});

test('a session working again after an abort has not stopped', () => {
  const id = session([
    { type: 'abort', timestamp: '2026-12-20T10:01:00Z' },
    { type: 'assistant.turn_start', timestamp: '2026-12-20T10:02:00Z' },
  ]);
  assert.equal(copilotStop(id), undefined);
});

test('an id that is not a session id is not looked up', () => {
  assert.equal(copilotStop('../../etc'), undefined);
  assert.equal(copilotStop('00000000-0000-4000-8000-999999999999'), undefined, 'no log yet');
});

test('a stop without a timestamp is ignored by settle', () => {
  const id = session([{ type: 'abort' }]);
  const stop = copilotStop(id);
  assert.equal(stop?.kind, 'turn.end');
  assert.ok(Number.isNaN(stop?.at));

  const engine = new Engine();
  for (const e of normalize('copilot', { event: 'userPromptSubmitted', payload: { session_id: id } })) engine.apply(e, 0);
  assert.deepEqual(engine.settle('copilot', copilotStop, 1_000), []);
});
