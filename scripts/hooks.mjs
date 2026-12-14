#!/usr/bin/env node
// Registers or removes the Modelopia hook in each CLI's user config.
// Usage: node scripts/hooks.mjs <install|uninstall|status> [--dry-run]
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const HOOK_SCRIPT = resolve(import.meta.dirname, '..', 'hooks', 'hook.mjs').replaceAll('\\', '/');
const OPENCODE_PLUGIN = pathToFileURL(resolve(import.meta.dirname, '..', 'hooks', 'opencode.js')).href;
const STATUSLINE_SCRIPT = resolve(import.meta.dirname, '..', 'hooks', 'statusline.mjs').replaceAll('\\', '/');
const PREVIOUS_STATUSLINE = join(homedir(), '.modelopia', 'statusline-previous.json');
const BACKUP_SUFFIX = '.modelopia.bak';
const AGY_ENTRY = 'modelopia';

const command = (provider, event) => `node "${HOOK_SCRIPT}" ${provider}${event ? ` ${event}` : ''}`;
const isOurs = (cmd) => typeof cmd === 'string' && /modelopia.*[\\/]hooks[\\/]hook\.mjs/i.test(cmd);

const isOurStatusLine = (cmd) => typeof cmd === 'string' && /modelopia.*[\\/]hooks[\\/]statusline\.mjs/i.test(cmd);

// Claude Code only exposes plan limits to its status line command, so ours stands in front of the
// user's own and hands the input over to it.
function unwrapStatusLine(config) {
  if (!isOurStatusLine(config.statusLine?.command)) return;
  let previous;
  try {
    previous = JSON.parse(readFileSync(PREVIOUS_STATUSLINE, 'utf8'));
  } catch {}
  if (previous?.command) config.statusLine = previous;
  else delete config.statusLine;
}

function wrapStatusLine(config, dryRun) {
  const previous = config.statusLine;
  if (!dryRun) {
    mkdirSync(dirname(PREVIOUS_STATUSLINE), { recursive: true });
    writeFileSync(PREVIOUS_STATUSLINE, JSON.stringify(previous ?? {}, null, 2));
  }
  config.statusLine = { type: 'command', ...previous, command: `node "${STATUSLINE_SCRIPT}"` };
}

const CLAUDE_EVENTS = [
  'SessionStart',
  'SessionEnd',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'Notification',
  'Stop',
  'SubagentStart',
  'SubagentStop',
];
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

function stripGroups(config) {
  const hooks = config.hooks;
  if (!hooks || typeof hooks !== 'object') return;
  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) continue;
    const kept = groups.filter((g) => !(Array.isArray(g?.hooks) && g.hooks.some((h) => isOurs(h?.command))));
    if (kept.length) hooks[event] = kept;
    else delete hooks[event];
  }
  if (!Object.keys(hooks).length) delete config.hooks;
}

function addGroups(config, events, provider, extra) {
  config.hooks ??= {};
  for (const event of events) {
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
      unwrapStatusLine(config);
    },
    add: (config, dryRun) => {
      addGroups(config, CLAUDE_EVENTS, 'claude');
      wrapStatusLine(config, dryRun);
    },
  },
  {
    name: 'Codex CLI',
    file: join(homedir(), '.codex', 'hooks.json'),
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

function run(action, dryRun) {
  for (const target of TARGETS) {
    const existed = existsSync(target.file);
    const original = existed ? readFileSync(target.file, 'utf8') : '';
    let config;
    try {
      config = target.script || !original.trim() ? {} : JSON.parse(original);
    } catch {
      console.log(`${target.name}: skipped, ${target.file} is not valid JSON`);
      continue;
    }

    if (action === 'status') {
      const installed = original.includes(target.script ? OPENCODE_PLUGIN : HOOK_SCRIPT);
      console.log(`${target.name}: ${installed ? 'installed' : 'not installed'}`);
      continue;
    }

    if (target.ownFile && action === 'uninstall') {
      console.log(`${target.name}: ${existed ? `${dryRun ? 'would remove' : 'removed'} ${target.file}` : 'nothing to change'}`);
      if (existed && !dryRun) rmSync(target.file);
      continue;
    }

    let next = target.script;
    if (!next) {
      target.strip(config);
      if (action === 'install') target.add(config, dryRun);
      next = `${JSON.stringify(config, null, 2)}\n`;
    }
    if (next === original || (!existed && action === 'uninstall')) {
      console.log(`${target.name}: nothing to change`);
      continue;
    }
    console.log(`${target.name}: ${dryRun ? 'would update' : 'updated'} ${target.file}`);
    if (dryRun) continue;

    mkdirSync(dirname(target.file), { recursive: true });
    if (existed && !target.ownFile && !existsSync(target.file + BACKUP_SUFFIX)) {
      copyFileSync(target.file, target.file + BACKUP_SUFFIX);
    }
    writeFileSync(target.file, next);
  }
}

const [action, ...flags] = process.argv.slice(2);
if (!['install', 'uninstall', 'status'].includes(action)) {
  console.log('Usage: node scripts/hooks.mjs <install|uninstall|status> [--dry-run]');
  process.exit(1);
}
run(action, flags.includes('--dry-run'));
