#!/usr/bin/env node
// Zero-dependency hook relay: node hook.mjs <claude|codex|antigravity|copilot> [eventName]
// It must never slow down or break the CLI that calls it: exit 0, short timeouts, and no stdout
// except the neutral reply Antigravity waits for.
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';

const PORT = Number(process.env.MODELOPIA_PORT) || 4517;
const STDIN_TIMEOUT_MS = 400;
const POST_TIMEOUT_MS = 400;

const [provider, eventArg] = process.argv.slice(2);

// Background sessions spawned by tooling (claude-mem runs its observers there) are not the user's agents.
const IGNORED_PROJECTS = (process.env.MODELOPIA_IGNORE ?? 'observer-sessions').split(',');

function readStdin() {
  return new Promise((resolve) => {
    let data = '';
    const done = () => resolve(data);
    const timer = setTimeout(done, STDIN_TIMEOUT_MS);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => (data += chunk));
    process.stdin.on('end', () => {
      clearTimeout(timer);
      done();
    });
    process.stdin.on('error', done);
  });
}

function projectName(dir) {
  return typeof dir === 'string' && dir ? basename(dir.replace(/[\\/]+$/, '')) : undefined;
}

const TRANSCRIPT_TAIL_BYTES = 64 * 1024;

// Claude Code hooks carry no model, but the session transcript names it on every assistant message.
function modelFromTranscript(path) {
  if (typeof path !== 'string' || !path) return undefined;
  try {
    const fd = openSync(path, 'r');
    try {
      const { size } = fstatSync(fd);
      const length = Math.min(size, TRANSCRIPT_TAIL_BYTES);
      const buffer = Buffer.alloc(length);
      readSync(fd, buffer, 0, length, size - length);
      const models = [...buffer.toString('utf8').matchAll(/"model":"([A-Za-z0-9._:-]+)"/g)];
      return models.at(-1)?.[1];
    } finally {
      closeSync(fd);
    }
  } catch {
    return undefined;
  }
}

const SESSION_ID = /^[0-9a-f-]{36}$/i;

// Copilot hooks carry no model either; its own session log records the one picked and the one answering.
function copilotModel(sessionId) {
  if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) return undefined;
  const home = process.env.COPILOT_HOME || join(homedir(), '.copilot');
  try {
    const fd = openSync(join(home, 'session-state', sessionId, 'events.jsonl'), 'r');
    try {
      const { size } = fstatSync(fd);
      const length = Math.min(size, TRANSCRIPT_TAIL_BYTES);
      const buffer = Buffer.alloc(length);
      readSync(fd, buffer, 0, length, size - length);
      const models = [...buffer.toString('utf8').matchAll(/"(?:model|selectedModel)":"([A-Za-z0-9._:-]+)"/g)]
        .map((match) => match[1])
        .filter((model) => model !== 'none' && model !== 'auto');
      return models.at(-1);
    } finally {
      closeSync(fd);
    }
  } catch {
    return undefined;
  }
}

function parseArgs(args) {
  if (typeof args !== 'string') return args;
  try {
    return JSON.parse(args);
  } catch {
    return undefined;
  }
}

const TARGET_MAX = 40;

/**
 * What a tool call acts on, cut down to something safe to show: a file's name without its folders,
 * a command's name without its arguments, a URL's host without its path.
 */
function shortTarget(input) {
  if (!input || typeof input !== 'object') return undefined;
  const pick = (...keys) => keys.map((key) => input[key]).find((value) => typeof value === 'string' && value);

  const file = pick('file_path', 'path', 'filePath', 'notebook_path', 'TargetFile', 'targetFile', 'AbsolutePath', 'absolutePath', 'Path');
  if (file) return basename(file.replace(/[\\/]+$/, '')).slice(0, TARGET_MAX);

  const url = pick('url', 'Url', 'URL');
  if (url) {
    try {
      return new URL(url).hostname.slice(0, TARGET_MAX);
    } catch {
      return undefined;
    }
  }

  let command = input.command ?? input.cmd ?? input.CommandLine ?? input.commandLine;
  if (Array.isArray(command)) command = command.at(-1);
  if (typeof command !== 'string') return undefined;
  // Skip a leading "cd somewhere &&" and "NAME=value" prefixes: the program that runs is what matters,
  // and assignments are where secrets live.
  const words = command.replace(/^\s*cd\s+[^&;]+(&&|;)/, '').trim().split(/\s+/);
  // Wrappers say nothing about what is being run.
  const wrappers = new Set(['rtk', 'sudo', 'time', 'npx', 'command']);
  const program = words.find((word) => !word.includes('=') && !wrappers.has(word));
  return program ? basename(program.replace(/^["']|["']$/g, '')).slice(0, 24) : undefined;
}

// Only what the world needs to draw leaves this process: no prompts, commands, paths or file contents.
function sanitize(raw) {
  // Claude Code exports its session id to every command it runs, which reveals who launched this CLI.
  const hostSession = process.env.CLAUDE_CODE_SESSION_ID;
  if (provider === 'antigravity') {
    return {
      host_session: hostSession,
      conversationId: raw.conversationId,
      project: projectName(Array.isArray(raw.workspacePaths) ? raw.workspacePaths[0] : undefined),
      tool: raw.toolCall?.name,
      target: shortTarget(raw.toolCall?.args),
      failed: Boolean(raw.error),
      modelName: raw.modelName,
    };
  }
  if (provider === 'copilot') {
    // The CLI sends camelCase fields, the VS Code agent snake_case ones; both leave here as snake_case.
    const sessionId = raw.sessionId ?? raw.session_id;
    const call = Array.isArray(raw.toolCalls) ? raw.toolCalls[0] : undefined;
    const resultType = raw.toolResult?.resultType;
    return {
      host_session: hostSession,
      session_id: sessionId,
      project: projectName(raw.cwd),
      tool_name: raw.toolName ?? raw.tool_name ?? call?.name,
      target: shortTarget(parseArgs(raw.toolArgs ?? raw.tool_input ?? call?.args)),
      failed: typeof resultType === 'string' && /fail|error/i.test(resultType),
      agent_id: raw.agentId ?? raw.agent_id,
      agent_type: raw.agentName ?? raw.agentType ?? raw.agent_type,
      model: copilotModel(sessionId),
    };
  }
  return {
    host_session: hostSession,
    // A Claude started by Claude overwrites the id above with its own, but keeps these two.
    host_group: process.env.CLAUDE_CODE_HOST_SESSION_ID,
    attended: process.env.CLAUDE_CODE_SESSION_ATTENDED === '1',
    // Lets the server notice a session whose terminal was closed without a goodbye.
    pid: provider === 'claude' ? Number(process.env.CLAUDE_PID) || undefined : undefined,
    hook_event_name: raw.hook_event_name,
    session_id: raw.session_id,
    project: projectName(raw.cwd),
    tool_name: raw.tool_name,
    target: shortTarget(raw.tool_input),
    is_interrupt: raw.is_interrupt === true,
    agent_id: raw.agent_id,
    agent_type: raw.agent_type,
    model: (typeof raw.model === 'object' && raw.model ? raw.model.id : raw.model) ?? modelFromTranscript(raw.transcript_path),
    notification_type: raw.notification_type,
  };
}

// Antigravity reads a JSON decision from these hooks; an empty object leaves its own permission flow untouched.
const AGY_REPLY_EVENTS = ['PreToolUse', 'PostToolUse', 'Stop'];

async function main() {
  if (!provider) return;
  if (provider === 'antigravity' && AGY_REPLY_EVENTS.includes(eventArg)) process.stdout.write('{}');
  const raw = JSON.parse((await readStdin()) || '{}');
  if (IGNORED_PROJECTS.includes(projectName(raw.cwd))) return;
  await fetch(`http://127.0.0.1:${PORT}/api/events/${provider}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ event: eventArg, payload: sanitize(raw) }),
    signal: AbortSignal.timeout(POST_TIMEOUT_MS),
  });
}

main()
  .catch(() => {})
  .finally(() => process.exit(0));
