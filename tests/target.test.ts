import assert from 'node:assert/strict';
import { test } from 'node:test';

type ShortTarget = (input: unknown) => string | undefined;
const { shortTarget } = (await import('../hooks/' + 'target.mjs')) as { shortTarget: ShortTarget };

const command = (value: unknown) => shortTarget({ command: value });

test('shortTarget names the program of an argv array, never one of its arguments', () => {
  assert.equal(command(['git', 'commit', '-m', 'fix leak']), 'git');
  assert.equal(command(['rg', 'needle', 'src']), 'rg');
  assert.equal(command(['rg', '-n', 'hunter2']), 'rg');
  assert.equal(command(['C:\\Program Files\\nodejs\\node.exe', 'x.js']), 'node.exe');
  assert.equal(command(['sudo', 'npm', 'test']), 'npm');
});

test('shortTarget reads the command line a shell is handed', () => {
  assert.equal(command(['bash', '-lc', 'git status']), 'git');
  assert.equal(command(['/bin/zsh', '-c', 'cd app && make build']), 'make');
  assert.equal(command(['powershell.exe', '-Command', 'git status']), 'git');
  assert.equal(command(['cmd.exe', '/c', 'dir']), 'dir');
  assert.equal(command(['powershell.exe', '-NoProfile', '-Command', 'git status']), 'git');
  assert.equal(command(['bash', '-c', 'echo "$1"', '_', 'hunter2']), 'echo');
});

test('shortTarget names only the shell when it runs a script or takes an unknown option', () => {
  assert.equal(command(['bash', 'deploy.sh', 'hunter2']), 'bash');
  assert.equal(command(['bash', '/opt/deploy.sh', '-c', 'hunter2']), 'bash');
  assert.equal(command(['pwsh', '-File', 'run.ps1', '-Token', 'abc']), 'pwsh');
  assert.equal(command(['pwsh', '-ExecutionPolicy', 'Bypass', '-Command', 'git status']), 'pwsh');
});

test('shortTarget keeps quoted values whole so no piece of them passes for the program', () => {
  assert.equal(command('PASSWORD="two words" psql'), 'psql');
  assert.equal(command('TOKEN="abc def" curl https://x'), 'curl');
  assert.equal(command("SECRET='a b c' node a.js"), 'node');
  assert.equal(command('PASSWORD="two words psql'), undefined);
  assert.equal(command('"C:\\Users\\Jane Doe\\tool --flag hunter2'), undefined);
  assert.equal(command('cd x && FOO=1 sudo npm test'), 'npm');
  assert.equal(command('env FOO=bar node a.js'), 'node');
});

test('shortTarget names a quoted program path by its file name', () => {
  assert.equal(command('"C:\\Users\\Jane Doe\\bin\\tool.exe" --x'), 'tool.exe');
  assert.equal(command('"C:\\Program Files\\nodejs\\node.exe" x.js'), 'node.exe');
  assert.equal(command('& "C:\\Users\\Jane Doe\\bin\\tool.exe" --x'), 'tool.exe');
  assert.equal(command('(cd sub && make)'), 'make');
  assert.equal(command('{ make; }'), 'make');
});

test('shortTarget falls back to the wrapper when an option could hide a value', () => {
  assert.equal(command('sudo -u bob cmd'), 'sudo');
  assert.equal(command('npx --yes create-thing'), 'npx');
  assert.equal(command('npx vitest run'), 'vitest');
  assert.equal(command('rtk git status'), 'git');
  assert.equal(command('--flag value'), undefined);
});

test('shortTarget cuts files to their name and URLs to their host', () => {
  assert.equal(shortTarget({ file_path: '/home/me/project/src/' }), 'src');
  assert.equal(shortTarget({ file_path: 'C:\\work\\project\\.env' }), '.env');
  assert.equal(shortTarget({ url: 'https://example.com/a/b?token=1' }), 'example.com');
  assert.equal(shortTarget({ url: 'not a url' }), undefined);
});

test('shortTarget never throws on odd input', () => {
  assert.equal(shortTarget(null), undefined);
  assert.equal(shortTarget('git status'), undefined);
  assert.equal(command([]), undefined);
  assert.equal(command([1, {}]), undefined);
  assert.equal(command(['bash', '-c', 42]), undefined);
  assert.equal(command({}), undefined);
  assert.equal(command(''), undefined);
  assert.equal(command('""'), undefined);
});
