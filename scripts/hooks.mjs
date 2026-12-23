#!/usr/bin/env node
// Registers or removes the Modelopia hook in each CLI's user config.
// Usage: node scripts/hooks.mjs <install|uninstall|status> [--dry-run]
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HOOK_SCRIPT = resolve(import.meta.dirname, '..', 'hooks', 'hook.mjs').replaceAll('\\', '/');
const OPENCODE_PLUGIN = pathToFileURL(resolve(import.meta.dirname, '..', 'hooks', 'opencode.js')).href;
const STATUSLINE_SCRIPT = resolve(import.meta.dirname, '..', 'hooks', 'statusline.mjs').replaceAll('\\', '/');
const PREVIOUS_STATUSLINE = join(homedir(), '.modelopia', 'statusline-previous.json');
const BACKUP_SUFFIX = '.modelopia.bak';
const AGY_ENTRY = 'modelopia';

const command = (provider, event) => `node "${HOOK_SCRIPT}" ${provider}${event ? ` ${event}` : ''}`;
// Recognised by shape too, so entries written from a checkout in any folder, or since moved, still go.
export const isOurs = (cmd) =>
  typeof cmd === 'string' &&
  (/modelopia.*[\\/]hooks[\\/]hook\.mjs/i.test(cmd) || /[\\/]hooks[\\/]hook\.mjs"?\s+(claude|codex|antigravity|copilot)\b/.test(cmd));

// No match by shape here: a user's own hooks/statusline.mjs looks the same, and unwrapping it would drop it.
export const isOurStatusLine = (cmd) =>
  typeof cmd === 'string' && (cmd.includes(STATUSLINE_SCRIPT) || /modelopia.*[\\/]hooks[\\/]statusline\.mjs/i.test(cmd));

// Claude Code only exposes plan limits to its status line command, so ours stands in front of the
// user's own and hands the input over to it.
export function unwrapStatusLine(config, previous) {
  if (!isOurStatusLine(config.statusLine?.command)) return;
  if (previous?.command) config.statusLine = previous;
  else delete config.statusLine;
}

/** Returns the status line to hand the input over to, or undefined when the saved one must stay. */
export function wrapStatusLine(config) {
  const previous = config.statusLine;
  config.statusLine = { type: 'command', ...previous, command: `node "${STATUSLINE_SCRIPT}"` };
  // Handing over to our own wrapper would make it run itself.
  return isOurStatusLine(previous?.command) ? undefined : (previous ?? {});
}

function readPreviousStatusLine() {
  try {
    return JSON.parse(readFileSync(PREVIOUS_STATUSLINE, 'utf8'));
  } catch {
    return undefined;
  }
}

export const CLAUDE_EVENTS = [
  'SessionStart',
  'SessionEnd',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  // Fires as soon as Claude asks; the permission_prompt notification only comes after about six seconds.
  'PermissionRequest',
  'Notification',
  'Stop',
  // Stop does not fire after an API error.
  'StopFailure',
  'SubagentStart',
  'SubagentStop',
];
// Stop does not fire after Esc either, but older Claude Code versions warn about an unknown hook event
// on every start, so Interrupt waits for a version that knows it.
const INTERRUPT_SINCE = [2, 1, 335];

export function parseVersion(text) {
  const match = /(\d+)\.(\d+)\.(\d+)/.exec(text ?? '');
  return match ? match.slice(1).map(Number) : undefined;
}

function atLeast(version, minimum) {
  for (let i = 0; i < minimum.length; i++) if (version[i] !== minimum[i]) return version[i] > minimum[i];
  return true;
}

export const claudeEvents = (version) => (version && atLeast(version, INTERRUPT_SINCE) ? [...CLAUDE_EVENTS, 'Interrupt'] : CLAUDE_EVENTS);

function claudeVersion() {
  // Through a shell, so the .cmd shim an npm install leaves on Windows resolves too.
  const result = spawnSync('claude --version', { shell: true, encoding: 'utf8', timeout: 10_000, windowsHide: true });
  return parseVersion(result.stdout);
}

const CODEX_EVENTS = [
  'SessionStart',
  'SessionEnd',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'PermissionRequest',
  'SubagentStart',
  'SubagentStop',
  'Stop',
  'Interrupt',
];
// The Copilot CLI, the VS Code agent and JetBrains' Copilot all read ~/.copilot/hooks; only the CLI's
// camelCase names are sure to fire everywhere, and the payload does not always name the event.
const COPILOT_EVENTS = [
  'sessionStart',
  'sessionEnd',
  'userPromptSubmitted',
  'preToolUse',
  'postToolUse',
  'errorOccurred',
  'agentStop',
  'subagentStart',
  'subagentStop',
];
// Copilot denies a tool when its preToolUse hook fails, so a moved checkout must still exit cleanly.
const copilotHandler = (event) => ({
  type: 'command',
  bash: `${command('copilot', event)} || true`,
  powershell: `${command('copilot', event)}; exit 0`,
  timeoutSec: 2,
});
// Antigravity wraps tool events in matcher groups and does not put the event name in the payload.
const AGY_EVENTS = [
  { name: 'SessionStart', grouped: false },
  { name: 'PreInvocation', grouped: false },
  { name: 'PreToolUse', grouped: true },
  { name: 'PostToolUse', grouped: true },
  { name: 'Stop', grouped: false },
];

export function stripGroups(config) {
  const hooks = config.hooks;
  if (!hooks || typeof hooks !== 'object' || Array.isArray(hooks)) return;
  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) continue;
    // Only our handlers go: one the user put in the same group stays.
    const kept = groups.filter((g) => {
      if (!Array.isArray(g?.hooks)) return true;
      const before = g.hooks.length;
      g.hooks = g.hooks.filter((h) => !isOurs(h?.command));
      return g.hooks.length > 0 || g.hooks.length === before;
    });
    if (kept.length) hooks[event] = kept;
    else delete hooks[event];
  }
  if (!Object.keys(hooks).length) delete config.hooks;
}

export function addGroups(config, events, provider, extra) {
  config.hooks ??= {};
  if (typeof config.hooks !== 'object' || Array.isArray(config.hooks)) throw new Error('"hooks" is not an object');
  for (const event of events) {
    if (config.hooks[event] !== undefined && !Array.isArray(config.hooks[event])) {
      console.log(`  ${event}: skipped, its hooks are not a list`);
      continue;
    }
    // A permission hook that runs async could race the CLI's own prompt, and Codex runs SessionEnd
    // synchronously anyway (it warns otherwise), so both stay synchronous.
    const sync = event === 'PermissionRequest' || event === 'SessionEnd';
    const handler = { type: 'command', command: command(provider), timeout: 2, ...(sync ? {} : extra) };
    (config.hooks[event] ??= []).push({ hooks: [handler] });
  }
}

const TARGETS = [
  {
    name: 'Claude Code',
    file: join(homedir(), '.claude', 'settings.json'),
    strip: (config) => {
      stripGroups(config);
      unwrapStatusLine(config, readPreviousStatusLine());
    },
    add: (config, dryRun) => {
      const version = claudeVersion();
      const events = claudeEvents(version);
      if (!events.includes('Interrupt')) {
        const found = version ? `found ${version.join('.')}` : 'version not found';
        console.log(`Claude Code: Interrupt not registered, it needs ${INTERRUPT_SINCE.join('.')} or later (${found}); install again after updating`);
      }
      addGroups(config, events, 'claude');
      const previous = wrapStatusLine(config);
      if (previous && !dryRun) {
        mkdirSync(dirname(PREVIOUS_STATUSLINE), { recursive: true });
        writeFileSync(PREVIOUS_STATUSLINE, JSON.stringify(previous, null, 2));
      }
    },
  },
  {
    name: 'Codex CLI',
    file: join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'hooks.json'),
    strip: stripGroups,
    add: (config) => addGroups(config, CODEX_EVENTS, 'codex', { async: true }),
  },
  {
    name: 'Antigravity',
    file: join(homedir(), '.gemini', 'config', 'hooks.json'),
    strip: (config) => delete config[AGY_ENTRY],
    add: (config) => {
      const entry = {};
      for (const { name, grouped } of AGY_EVENTS) {
        const handler = { type: 'command', command: command('antigravity', name), timeout: 2 };
        entry[name] = grouped ? [{ matcher: '', hooks: [handler] }] : [handler];
      }
      config[AGY_ENTRY] = entry;
    },
  },
  {
    name: 'GitHub Copilot',
    file: join(process.env.COPILOT_HOME || join(homedir(), '.copilot'), 'hooks', 'modelopia.json'),
    // The whole file is ours: uninstalling deletes it.
    ownFile: true,
    strip: (config) => {
      for (const key of Object.keys(config)) delete config[key];
    },
    add: (config) => {
      config.version = 1;
      config.hooks = Object.fromEntries(COPILOT_EVENTS.map((event) => [event, [copilotHandler(event)]]));
    },
  },
  {
    name: 'OpenCode',
    file: join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'opencode', 'plugins', 'modelopia.js'),
    ownFile: true,
    // OpenCode loads every script in this folder; this one only points at the plugin in the checkout.
    script: `// Written by "npm run hooks install" in Modelopia; "npm run hooks uninstall" deletes it.\nexport { default } from ${JSON.stringify(OPENCODE_PLUGIN)};\n`,
  },
];

function runTarget(target, action, dryRun) {
  const existed = existsSync(target.file);
  const original = existed ? readFileSync(target.file, 'utf8') : '';
  let config;
  try {
    config = target.script || !original.trim() ? {} : JSON.parse(original);
  } catch {
    console.log(`${target.name}: skipped, ${target.file} is not valid JSON`);
    return;
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    console.log(`${target.name}: skipped, ${target.file} is not a JSON object`);
    return;
  }

  if (action === 'status') {
    const installed = original.includes(target.script ? OPENCODE_PLUGIN : HOOK_SCRIPT);
    console.log(`${target.name}: ${installed ? 'installed' : 'not installed'}`);
    return;
  }

  if (target.ownFile && action === 'uninstall') {
    console.log(`${target.name}: ${existed ? `${dryRun ? 'would remove' : 'removed'} ${target.file}` : 'nothing to change'}`);
    if (existed && !dryRun) rmSync(target.file);
    return;
  }

  let next = target.script;
  if (!next) {
    target.strip(config);
    if (action === 'install') target.add(config, dryRun);
    next = `${JSON.stringify(config, null, 2)}\n`;
  }
  if (next === original || (!existed && action === 'uninstall')) {
    console.log(`${target.name}: nothing to change`);
    return;
  }
  console.log(`${target.name}: ${dryRun ? 'would update' : 'updated'} ${target.file}`);
  if (dryRun) return;

  mkdirSync(dirname(target.file), { recursive: true });
  if (existed && !target.ownFile && !existsSync(target.file + BACKUP_SUFFIX)) {
    copyFileSync(target.file, target.file + BACKUP_SUFFIX);
  }
  writeFileSync(target.file, next);
}

function run(action, dryRun) {
  for (const target of TARGETS) {
    // One odd config must not leave the CLIs after it untouched.
    try {
      runTarget(target, action, dryRun);
    } catch (error) {
      console.log(`${target.name}: skipped (${error.message})`);
    }
  }
}

// Tests import this file for its config logic: only a direct run touches the real configs.
function isMain() {
  try {
    const entry = realpathSync(process.argv[1]);
    const self = fileURLToPath(import.meta.url);
    return process.platform === 'win32' ? entry.toLowerCase() === self.toLowerCase() : entry === self;
  } catch {
    return false;
  }
}

if (isMain()) {
  const [action, ...flags] = process.argv.slice(2);
  if (!['install', 'uninstall', 'status'].includes(action)) {
    console.log('Usage: node scripts/hooks.mjs <install|uninstall|status> [--dry-run]');
    process.exit(1);
  }
  run(action, flags.includes('--dry-run'));
}
