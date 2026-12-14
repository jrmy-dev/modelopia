#!/usr/bin/env node
// Feeds the running server with fake sessions shaped like real hook payloads, to try the world
// without launching any CLI. Usage: node scripts/simulate.mjs [--swarm 50]
import { simulateSessions, simulateSwarm } from '../shared/simulation.ts';

const PORT = Number(process.env.MODELOPIA_PORT) || 4517;

async function post(provider, event, payload) {
  await fetch(`http://127.0.0.1:${PORT}/api/events/${provider}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ event, payload }),
  });
}

const fail = (error) => {
  console.error(`Could not reach the server: ${error.message}. Is "npm run dev" running?`);
  process.exit(1);
};

const swarmFlag = process.argv.indexOf('--swarm');
if (swarmFlag !== -1) {
  const count = Number(process.argv[swarmFlag + 1]) || 50;
  console.log(`Simulating a ${count}-helper workflow on http://127.0.0.1:${PORT} - Ctrl+C to stop`);
  await simulateSwarm(post, count).catch(fail);
}

console.log(`Simulating sessions on http://127.0.0.1:${PORT} — Ctrl+C to stop`);
await simulateSessions(post).catch(fail);
