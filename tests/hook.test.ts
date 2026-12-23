import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const HOOK = fileURLToPath(new URL('../hooks/hook.mjs', import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), 'modelopia-hook-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

type Posted = { url: string; body: { event?: string; payload: Record<string, unknown> }; raw: string };

// A stand-in for the server, on a port of its own so the live instance never hears the test.
async function listen() {
  const posted: Posted[] = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      posted.push({ url: req.url ?? '', body: JSON.parse(raw), raw });
      res.writeHead(204).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return { posted, port, close: () => new Promise((resolve) => server.close(resolve)) };
}

async function freePort() {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

// The caller's own Claude Code variables would otherwise leak into what the hook reports.
function cleanEnv(port: number, extra: Record<string, string> = {}) {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !/^CLAUDE_|^MODELOPIA_/.test(key)) env[key] = value;
  }
  return { ...env, MODELOPIA_PORT: String(port), COPILOT_HOME: scratch, ...extra };
}

function runHook(args: string[], stdin: string, env: Record<string, string>) {
  return new Promise<{ code: number | null; stdout: string }>((resolve) => {
    const child = spawn(process.execPath, [HOOK, ...args], { env, stdio: ['pipe', 'pipe', 'ignore'] });
    let stdout = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.on('close', (code) => resolve({ code, stdout }));
    child.stdin.end(stdin);
  });
}

// The hook gives stdin and its POST 400 ms each, which a busy machine can overrun (it then posts
// an empty payload, or nothing): a test that expects a POST retries until the one it sent arrives.
async function relay(
  server: { posted: Posted[] },
  args: string[],
  input: Record<string, unknown>,
  env: Record<string, string>,
  sent: (payload: Record<string, unknown>) => boolean,
) {
  let run = { code: null as number | null, stdout: '' };
  for (let attempt = 0; attempt < 5; attempt++) {
    run = await runHook(args, JSON.stringify(input), env);
    const post = server.posted.find((p) => sent(p.body.payload));
    if (post) return { ...run, post };
  }
  return { ...run, post: undefined };
}

test('a claude event leaves with its project and program names only', async () => {
  const server = await listen();
  const transcript = join(scratch, 'transcript.jsonl');
  writeFileSync(transcript, '{"message":{"model":"claude-x"}}\n');
  const input = {
    hook_event_name: 'PreToolUse',
    session_id: 'session-1',
    cwd: '/home/me/secret-proj',
    transcript_path: transcript,
    prompt: 'please read the private notes',
    tool_name: 'Bash',
    tool_input: { command: 'API_KEY=x curl https://a.b/c?t=1' },
  };
  const { code, stdout, post } = await relay(server, ['claude'], input, cleanEnv(server.port), (p) => p.session_id === 'session-1');
  await server.close();

  assert.equal(code, 0);
  assert.equal(stdout, '');
  assert.equal(post?.url, '/api/events/claude');
  assert.deepEqual(post?.body.payload, {
    attended: false,
    hook_event_name: 'PreToolUse',
    session_id: 'session-1',
    project: 'secret-proj',
    tool_name: 'Bash',
    target: 'curl',
    is_interrupt: false,
    model: 'claude-x',
  });
  for (const secret of ['API_KEY', '/home/me', '?t=', 'private notes', 'transcript']) {
    assert.ok(!server.posted.some((p) => p.raw.includes(secret)), `posted body contains ${secret}`);
  }
});

test('a claude permission request gets no reply, so the CLI keeps its own prompt', async () => {
  const server = await listen();
  const input = { hook_event_name: 'PermissionRequest', session_id: 'session-1', tool_name: 'Bash', tool_input: { command: 'rm -rf build' } };
  const { code, stdout, post } = await relay(server, ['claude'], input, cleanEnv(server.port), (p) => p.session_id === 'session-1');
  await server.close();
  assert.equal(code, 0);
  assert.equal(stdout, '');
  assert.equal(post?.body.payload.target, 'rm');
});

test('antigravity gets its neutral reply even when nothing is listening', async () => {
  const input = { conversationId: 'c1', toolCall: { name: 'run_command', args: { CommandLine: 'npm test' } } };
  const { code, stdout } = await runHook(['antigravity', 'PreToolUse'], JSON.stringify(input), cleanEnv(await freePort()));
  assert.equal(code, 0);
  assert.equal(stdout, '{}');
});

test('ignored projects send nothing, whatever the CLI and however the list is spaced', async () => {
  const server = await listen();
  await runHook(['claude'], JSON.stringify({ hook_event_name: 'Stop', session_id: 's', cwd: '/tmp/observer-sessions' }), cleanEnv(server.port));
  const spaced = cleanEnv(server.port, { MODELOPIA_IGNORE: 'other, secret-proj' });
  await runHook(['codex'], JSON.stringify({ hook_event_name: 'Stop', session_id: 's', cwd: '/home/me/secret-proj' }), spaced);
  await runHook(['antigravity', 'Stop'], JSON.stringify({ conversationId: 'c1', workspacePaths: ['/home/me/secret-proj'] }), spaced);
  // The same setup still reports a project that is not on the list.
  const { post } = await relay(server, ['antigravity', 'Stop'], { conversationId: 'c2', workspacePaths: ['/home/me/other-proj'] }, spaced, (p) => p.conversationId === 'c2');
  await server.close();
  assert.equal(post?.body.payload.project, 'other-proj');
  assert.ok(!server.posted.some((p) => /observer-sessions|secret-proj/.test(p.raw)));
});

test('unreadable input exits quietly', async () => {
  const server = await listen();
  const { code, stdout } = await runHook(['claude'], 'not json', cleanEnv(server.port));
  await server.close();
  assert.equal(code, 0);
  assert.equal(stdout, '');
  assert.ok(!server.posted.some((p) => p.raw.includes('not json')));
});

test('copilot tool arguments sent as a JSON string still give a target', async () => {
  const server = await listen();
  const input = { sessionId: 's', cwd: '/home/me/secret-proj', toolName: 'bash', toolArgs: JSON.stringify({ command: 'git push origin main' }) };
  const { post } = await relay(server, ['copilot', 'preToolUse'], input, cleanEnv(server.port), (p) => p.session_id === 's');
  await server.close();
  assert.equal(post?.body.payload.target, 'git');
  assert.ok(!server.posted.some((p) => p.raw.includes('origin')));
});
