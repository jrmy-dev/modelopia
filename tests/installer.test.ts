import assert from 'node:assert/strict';
import { test } from 'node:test';

type Config = Record<string, any>;
type Installer = {
  isOurs: (cmd: unknown) => boolean;
  isOurStatusLine: (cmd: unknown) => boolean;
  stripGroups: (config: Config) => void;
  addGroups: (config: Config, events: string[], provider: string, extra?: object) => void;
  wrapStatusLine: (config: Config) => Config | undefined;
  unwrapStatusLine: (config: Config, previous: Config | undefined) => void;
  claudeEvents: (version: number[] | undefined) => string[];
  parseVersion: (text: string | undefined) => number[] | undefined;
};
// Importing the installer runs nothing: only a direct run touches the real configs.
const installer = (await import('../scripts/' + 'hooks.mjs')) as Installer;
const { isOurs, isOurStatusLine, stripGroups, addGroups, wrapStatusLine, unwrapStatusLine, claudeEvents, parseVersion } = installer;

const clone = (value: Config): Config => structuredClone(value);
const userConfig = (): Config => ({
  model: 'opus',
  statusLine: { type: 'command', command: 'bash ~/.claude/statusline.sh', refreshInterval: 30 },
  hooks: {
    PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node ~/.claude/hooks/audit.mjs' }] }],
    Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }],
  },
});

// What "install" and "uninstall" do to the Claude config, with the saved status line kept in memory.
function claude() {
  let saved: Config | undefined;
  const strip = (config: Config) => {
    stripGroups(config);
    unwrapStatusLine(config, saved);
  };
  return {
    install(config: Config) {
      strip(config);
      addGroups(config, claudeEvents([2, 1, 345]), 'claude');
      saved = wrapStatusLine(config) ?? saved;
    },
    uninstall: strip,
  };
}

test('our hook commands are recognised whatever the checkout folder is called', () => {
  assert.ok(isOurs('node "/home/me/modelopia/hooks/hook.mjs" claude'));
  assert.ok(isOurs('node "C:/code/agent-world/hooks/hook.mjs" codex'));
  assert.ok(isOurs('node "/srv/islands/hooks/hook.mjs" antigravity PreToolUse'));
  assert.ok(!isOurs('node ~/.claude/hooks/hook.mjs lint'));
  assert.ok(!isOurs('node ~/.claude/hooks/audit.mjs'));
  assert.ok(!isOurs(undefined));
});

test('a user status line that looks like ours is left alone', () => {
  assert.ok(isOurStatusLine('node "/home/me/modelopia/hooks/statusline.mjs"'));
  assert.ok(!isOurStatusLine('node "/home/me/.claude/hooks/statusline.mjs"'));
  const config = { statusLine: { type: 'command', command: 'node "/home/me/.claude/hooks/statusline.mjs"' } };
  unwrapStatusLine(config, undefined);
  assert.equal(config.statusLine?.command, 'node "/home/me/.claude/hooks/statusline.mjs"');
});

test('stripping removes the groups a checkout in another folder installed', () => {
  const config = userConfig();
  config.hooks.Stop.push({ hooks: [{ type: 'command', command: 'node "/tmp/world/hooks/hook.mjs" claude', timeout: 2 }] });
  config.hooks.SessionStart = [{ hooks: [{ type: 'command', command: 'node "/tmp/world/hooks/hook.mjs" claude', timeout: 2 }] }];
  stripGroups(config);
  assert.deepEqual(config.hooks, userConfig().hooks);
});

test('a user handler sharing a group with ours survives', () => {
  const config = userConfig();
  config.hooks.PreToolUse[0].hooks.push({ type: 'command', command: 'node "/tmp/world/hooks/hook.mjs" claude' });
  stripGroups(config);
  assert.deepEqual(config.hooks, userConfig().hooks);
});

test('installing twice gives the same config as once, and uninstalling restores the original', () => {
  const cli = claude();
  const once = userConfig();
  cli.install(once);
  const twice = clone(once);
  cli.install(twice);
  assert.deepEqual(twice, once);
  assert.match(once.statusLine.command, /hooks\/statusline\.mjs"$/);
  assert.equal(once.statusLine.refreshInterval, 30);

  cli.uninstall(twice);
  assert.deepEqual(twice, userConfig());
});

test('a config without a status line gets ours, and loses it again on uninstall', () => {
  const cli = claude();
  const config: Config = {};
  cli.install(config);
  assert.ok(isOurStatusLine(config.statusLine.command));
  cli.uninstall(config);
  assert.deepEqual(config, {});
});

test('wrapping an already wrapped status line never saves our wrapper as the one to hand over to', () => {
  const config: Config = { statusLine: { type: 'command', command: 'bash ~/.claude/statusline.sh' } };
  assert.deepEqual(wrapStatusLine(config), { type: 'command', command: 'bash ~/.claude/statusline.sh' });
  assert.equal(wrapStatusLine(config), undefined);
});

test('odd hook values are skipped instead of crashing the install', () => {
  const config: Config = { hooks: { Stop: {} } };
  addGroups(config, ['Stop', 'SessionStart'], 'claude');
  assert.deepEqual(config.hooks.Stop, {});
  assert.equal(config.hooks.SessionStart.length, 1);
  assert.throws(() => addGroups({ hooks: [] }, ['Stop'], 'claude'));
  stripGroups({ hooks: [] });
});

test('claude registers Interrupt only from the version that knows it', () => {
  assert.deepEqual(parseVersion('2.1.345 (Claude Code)'), [2, 1, 345]);
  assert.equal(parseVersion(''), undefined);
  assert.ok(claudeEvents([2, 1, 335]).includes('Interrupt'));
  assert.ok(claudeEvents([2, 2, 0]).includes('Interrupt'));
  assert.ok(claudeEvents([3, 0, 0]).includes('Interrupt'));
  assert.ok(!claudeEvents([2, 1, 334]).includes('Interrupt'));
  assert.ok(!claudeEvents([1, 9, 999]).includes('Interrupt'));
  assert.ok(!claudeEvents(undefined).includes('Interrupt'));
  for (const event of ['PermissionRequest', 'StopFailure', 'Stop']) assert.ok(claudeEvents(undefined).includes(event));
});
