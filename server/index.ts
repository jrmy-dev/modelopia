import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { hostname, networkInterfaces } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import { WebSocketServer } from 'ws';
import type { WebSocket } from 'ws';
import { DEFAULT_PORT } from '../shared/protocol.ts';
import type { ServerMessage } from '../shared/protocol.ts';
import { isProvider, normalize } from './adapters.ts';
import { copilotStop } from './copilot.ts';
import { Engine } from './engine.ts';
import { UsageTracker } from './usage.ts';

const PORT = Number(process.env.MODELOPIA_PORT) || DEFAULT_PORT;
const DEV = process.argv.includes('--dev');
// Opt-in: other devices on the network (a phone, a TV) can then watch, but only this machine reports.
const LAN = process.argv.includes('--lan') || process.env.MODELOPIA_LAN === 'on';
const HOST = LAN ? '0.0.0.0' : '127.0.0.1';
const ROOT = resolve(import.meta.dirname, '..');
const DIST = join(ROOT, 'dist');
const MAX_BODY_BYTES = 16 * 1024;

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.glb': 'model/gltf-binary',
  '.woff2': 'font/woff2',
};

/** Addresses other devices can open, empty unless the server listens on the network. */
function lanUrls(): string[] {
  if (!LAN) return [];
  return Object.values(networkInterfaces())
    .flat()
    .filter((net) => net && net.family === 'IPv4' && !net.internal)
    .map((net) => `http://${net!.address}:${PORT}`);
}

function isLoopback(address: string | undefined): boolean {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

/**
 * DNS rebinding needs a name the attacker controls: a page served under it would pass the Origin
 * check, since that compares Origin with Host. Loopback names, IP literals and, in LAN mode, this
 * machine's own name cannot be such a name.
 */
function isOwnHost(host: string | undefined): boolean {
  const name = host ? URL.parse(`http://${host}`)?.hostname.toLowerCase() : undefined;
  if (!name) return false;
  if (name === 'localhost' || name === '127.0.0.1' || name === '[::1]') return true;
  if (!LAN) return false;
  const machine = hostname().toLowerCase();
  // Routers and Tailscale name this machine under their own suffix: desktop.lan, desktop.fritz.box.
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(name) || name.startsWith('[') || name.split('.')[0] === machine;
}

const engine = new Engine();
const sockets = new Set<WebSocket>();

function broadcast(messages: ServerMessage[]): void {
  for (const message of messages) {
    const data = JSON.stringify(message);
    for (const socket of sockets) socket.send(data);
  }
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolveBody, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const usage = new UsageTracker(
  (entries) => broadcast([{ type: 'usage', usage: entries }]),
  () => sockets.size > 0,
);

/** Accepts a JSON POST from a local script and hands its body to `handler`. */
async function receive(req: IncomingMessage, res: ServerResponse, handler: (body: unknown) => void): Promise<void> {
  // Hook scripts never send an Origin header; a browser page posting here always does.
  const fromBrowser = req.headers.origin !== undefined;
  const isJson = (req.headers['content-type'] ?? '').startsWith('application/json');
  // Hooks run on this machine; on the network, other devices only watch.
  if (req.method !== 'POST' || fromBrowser || !isJson || !isLoopback(req.socket.remoteAddress)) {
    res.writeHead(400).end();
    return;
  }
  try {
    handler(JSON.parse(await readBody(req)));
    res.writeHead(204).end();
  } catch {
    res.writeHead(400).end();
  }
}

function ingest(provider: string, body: unknown): void {
  if (!isProvider(provider)) throw new Error('unknown provider');
  const now = Date.now();
  for (const event of normalize(provider, body)) broadcast(engine.apply(event, now));
}

async function serveStatic(pathname: string, res: ServerResponse): Promise<void> {
  const file = resolve(DIST, `.${pathname === '/' ? '/index.html' : pathname}`);
  if (file !== DIST && !file.startsWith(DIST + sep)) {
    res.writeHead(403).end();
    return;
  }
  try {
    const data = await readFile(file);
    res
      .writeHead(200, {
        'content-type': MIME[extname(file)] ?? 'application/octet-stream',
        'x-content-type-options': 'nosniff',
        // Vite names what it emits under /assets/ after its content; the rest keeps its name across builds.
        'cache-control': pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
      })
      .end(data);
  } catch {
    res.writeHead(404).end('Not found. Run "npm run build" first, or use "npm run dev".');
  }
}

const server = createServer((req, res) => {
  // A target such as "//" is not a valid URL, and an uncaught throw here would stop the server.
  const url = URL.parse(req.url ?? '/', 'http://modelopia');
  if (!url) {
    res.writeHead(400).end();
    return;
  }
  const { pathname } = url;
  const events = pathname.match(/^\/api\/events\/([a-z]+)$/);
  if (events) {
    void receive(req, res, (body) => ingest(events[1]!, body));
  } else if (pathname === '/api/usage/claude') {
    void receive(req, res, (body) => usage.setClaude(body));
  } else if (vite) {
    vite.middlewares(req, res);
  } else {
    void serveStatic(pathname, res);
  }
});

const vite = DEV
  ? await (await import('vite')).createServer({
      root: join(ROOT, 'web'),
      configFile: false,
      appType: 'spa',
      server: { middlewareMode: true, hmr: { server }, fs: { allow: [ROOT] } },
    })
  : undefined;

// The page never sends anything: a small cap keeps LAN devices from pushing large frames.
const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });

server.on('upgrade', (req, socket, head) => {
  const url = URL.parse(req.url ?? '/', 'http://modelopia');
  if (!url) {
    socket.destroy();
    return;
  }
  if (url.pathname !== '/ws') {
    // In dev the remaining upgrades belong to Vite's HMR socket.
    if (!vite) socket.destroy();
    return;
  }
  const origin = req.headers.origin;
  if (!isOwnHost(req.headers.host) || origin && !URL.canParse(origin) || (origin && new URL(origin).host !== req.headers.host)) {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    sockets.add(ws);
    ws.on('message', () => ws.terminate());
    ws.on('close', () => sockets.delete(ws));
    ws.on('error', () => sockets.delete(ws));
    ws.send(JSON.stringify({ type: 'snapshot', agents: engine.snapshot(), usage: usage.list(), lan: lanUrls() } satisfies ServerMessage));
  });
});

setInterval(() => broadcast(engine.prune(Date.now())), 60_000);

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // Not being allowed to signal a process still proves it exists.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}
setInterval(() => broadcast([...engine.reap(isAlive), ...engine.settle('copilot', copilotStop, Date.now())]), 5_000);
usage.start();
// Regular resends keep each entry's age current on screen, and roll windows over at their reset time.
setInterval(() => broadcast([{ type: 'usage', usage: usage.list() }]), 60_000);

server.on('error', (error) => {
  console.error(
    (error as NodeJS.ErrnoException).code === 'EADDRINUSE'
      ? `Port ${PORT} is already in use: is Modelopia already running? Set MODELOPIA_PORT to use another.`
      : error,
  );
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log(`Modelopia is live at http://127.0.0.1:${PORT}${DEV ? ' (dev)' : ''}`);
  for (const url of lanUrls()) console.log(`  on your network: ${url}`);
});
