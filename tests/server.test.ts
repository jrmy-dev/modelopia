import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';

let port = 0;
let server: ChildProcess | undefined;
const home = mkdtempSync(join(tmpdir(), 'modelopia-server-'));

function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const address = probe.address();
      probe.close(() => (typeof address === 'object' && address ? done(address.port) : fail(new Error('no port'))));
    });
  });
}

/** Sends raw bytes and resolves with the status line, or '' when the server drops the connection. */
function raw(request: string): Promise<string> {
  return new Promise((done) => {
    const socket = connect(port, '127.0.0.1', () => socket.write(request));
    let data = '';
    socket.on('data', (chunk) => {
      data += chunk.toString('latin1');
      if (data.includes('\r\n')) socket.destroy();
    });
    socket.on('close', () => done(data.split('\r\n')[0] ?? ''));
    socket.on('error', () => {});
  });
}

function upgrade(host: string, origin?: string): Promise<string> {
  return raw(
    `GET /ws HTTP/1.1\r\nHost: ${host}\r\n${origin ? `Origin: ${origin}\r\n` : ''}` +
      'Connection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n',
  );
}

before(async () => {
  port = await freePort();
  // A throwaway home with no PATH: the server must not read real usage files or run agy and gh.
  server = spawn(process.execPath, [resolve(import.meta.dirname, '..', 'server', 'index.ts')], {
    env: {
      SystemRoot: process.env.SystemRoot,
      PATH: '',
      HOME: home,
      USERPROFILE: home,
      CODEX_HOME: join(home, '.codex'),
      COPILOT_HOME: join(home, '.copilot'),
      MODELOPIA_PORT: String(port),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise<void>((done, fail) => {
    server!.stdout!.on('data', (chunk: Buffer) => {
      if (chunk.toString().includes('is live')) done();
    });
    server!.on('exit', (code) => fail(new Error(`server exited with ${code}`)));
  });
});

after(() => {
  server?.kill();
  rmSync(home, { recursive: true, force: true });
});

test('a request target that is not a URL is refused without stopping the server', async () => {
  assert.equal(await raw('GET // HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n'), 'HTTP/1.1 400 Bad Request');
  assert.equal(await raw('GET http://[ HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n'), 'HTTP/1.1 400 Bad Request');
  assert.equal(server?.exitCode, null);
  assert.equal(await upgrade(`127.0.0.1:${port}`), 'HTTP/1.1 101 Switching Protocols');
});

test('the live feed only opens under a loopback host', async () => {
  assert.equal(await upgrade(`localhost:${port}`, `http://localhost:${port}`), 'HTTP/1.1 101 Switching Protocols');
  assert.equal(await upgrade(`evil.test:${port}`, `http://evil.test:${port}`), '', 'a rebound name is dropped');
  assert.equal(await upgrade(`127.0.0.1:${port}`, 'http://evil.test'), '', 'another origin is dropped');
});

test('events from a browser page are refused', async () => {
  const body = '{}';
  const status = await raw(
    `POST /api/events/claude HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: http://evil.test\r\n` +
      `Content-Type: application/json\r\nContent-Length: ${body.length}\r\n\r\n${body}`,
  );
  assert.equal(status, 'HTTP/1.1 400 Bad Request');
});
