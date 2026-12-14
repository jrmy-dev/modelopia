import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { CliStop } from './engine.ts';

const SESSION_ID = /^[0-9a-f-]{36}$/i;
// Each turn ends with a usage checkpoint that can weigh tens of kilobytes; the stop sits just before it.
const TAIL_BYTES = 512 * 1024;

/**
 * How a Copilot session last stopped, read from its own log: no hook fires when a run is cancelled,
 * so the island would keep thinking. Undefined while the session is still working.
 */
export function copilotStop(sessionId: string): CliStop | undefined {
  if (!SESSION_ID.test(sessionId)) return undefined;
  const home = process.env.COPILOT_HOME || join(homedir(), '.copilot');
  let lines: string[];
  let first = 0;
  try {
    const fd = openSync(join(home, 'session-state', sessionId, 'events.jsonl'), 'r');
    try {
      const size = fstatSync(fd).size;
      const length = Math.min(size, TAIL_BYTES);
      const buffer = Buffer.alloc(length);
      readSync(fd, buffer, 0, length, size - length);
      lines = buffer.toString('utf8').split('\n');
      // The first line of a partial read is cut.
      if (length < size) first = 1;
    } finally {
      closeSync(fd);
    }
  } catch {
    return undefined;
  }
  for (let i = lines.length - 1; i >= first; i--) {
    let entry: { type?: unknown; timestamp?: unknown };
    try {
      entry = JSON.parse(lines[i] ?? '');
    } catch {
      continue;
    }
    const at = typeof entry.timestamp === 'string' ? Date.parse(entry.timestamp) : NaN;
    if (entry.type === 'session.shutdown') return { kind: 'session.end', at };
    if (entry.type === 'abort') return { kind: 'turn.end', at };
    if (entry.type === 'user.message' || entry.type === 'assistant.turn_start') return undefined;
  }
  return undefined;
}
