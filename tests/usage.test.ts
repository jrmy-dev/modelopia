import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { UsageTracker } from '../server/usage.ts';

const dir = mkdtempSync(join(tmpdir(), 'modelopia-usage-'));
after(() => rmSync(dir, { recursive: true, force: true }));

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 1_000 && !check(); i++) await new Promise((resolve) => setImmediate(resolve));
  assert.ok(check(), 'condition never met');
}

test('status line reports are coalesced into one complete store write', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const store = join(dir, 'store', 'usage.json');
  const tracker = new UsageTracker(() => {}, () => false, store);
  const resetsAt = Date.now() / 1000 + 3_600;

  tracker.setClaude({ five_hour: { used_percentage: 10, resets_at: resetsAt } });
  tracker.setClaude({ five_hour: { used_percentage: 12, resets_at: resetsAt } });
  assert.equal(existsSync(store), false, 'nothing is written on every report');

  t.mock.timers.tick(5_000);
  await until(() => existsSync(store));
  const saved = JSON.parse(readFileSync(store, 'utf8')) as { id: string; windows: { usedPercent: number }[] }[];
  assert.deepEqual(saved.map((e) => [e.id, e.windows[0]?.usedPercent]), [['claude', 12]]);
  assert.equal(existsSync(`${store}.tmp`), false);

  const reloaded = new UsageTracker(() => {}, () => false, store);
  assert.equal(reloaded.list()[0]?.windows[0]?.usedPercent, 12);
});

test('codex usage is dated by its rollout, read from CODEX_HOME', async () => {
  const home = join(dir, 'codex');
  const day = join(home, 'sessions', '2026', '12', '01');
  mkdirSync(day, { recursive: true });
  const rollout = join(day, 'rollout-2026-12-01T10-00-00-test.jsonl');
  const line = { payload: { rate_limits: { primary: { used_percent: 30, window_minutes: 300 }, plan_type: 'plus' } } };
  writeFileSync(rollout, `${JSON.stringify(line)}\n`);
  const written = new Date('2026-12-01T10:05:00Z');
  utimesSync(rollout, written, written);

  const previous = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  try {
    const tracker = new UsageTracker(() => {}, () => false, join(dir, 'codex-usage.json'));
    await (tracker as unknown as { refreshCodex(): Promise<void> }).refreshCodex();
    const codex = tracker.list().find((e) => e.id === 'codex');
    assert.equal(codex?.windows[0]?.usedPercent, 30);
    assert.equal(codex?.updatedAt, written.getTime());
  } finally {
    if (previous === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previous;
  }
});
