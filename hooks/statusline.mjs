#!/usr/bin/env node
// Claude Code status line relay: forwards the plan limits to Modelopia, and leaves the status line
// itself to whatever command was configured before (its output is printed unchanged).
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const PORT = Number(process.env.MODELOPIA_PORT) || 4517;
const PREVIOUS_FILE = join(homedir(), '.modelopia', 'statusline-previous.json');

// Claude Code runs status lines through Git Bash on Windows, or PowerShell without it; the previous
// command was written for that shell, not for cmd.exe.
function shell() {
  if (process.platform !== 'win32') return true;
  const candidates = [process.env.CLAUDE_CODE_GIT_BASH_PATH, 'C:/Program Files/Git/bin/bash.exe', 'C:/Program Files (x86)/Git/bin/bash.exe'];
  return candidates.find((path) => path && existsSync(path)) ?? 'powershell.exe';
}

let input = '';
for await (const chunk of process.stdin) input += chunk;

// The user's own status line comes first: it must not wait on the relay. A saved command that leads
// back here would spawn this script without end, so a nested run skips it.
if (!process.env.MODELOPIA_STATUSLINE) {
  try {
    const previous = JSON.parse(readFileSync(PREVIOUS_FILE, 'utf8'));
    if (typeof previous?.command === 'string') {
      const result = spawnSync(previous.command, {
        input,
        shell: shell(),
        env: { ...process.env, MODELOPIA_STATUSLINE: '1' },
        encoding: 'utf8',
        timeout: 5000,
        windowsHide: true,
      });
      if (result.stdout) process.stdout.write(result.stdout);
    }
  } catch {
    // No previous status line: Modelopia shows nothing in the terminal.
  }
}

try {
  const limits = JSON.parse(input || '{}').rate_limits;
  if (limits) {
    await fetch(`http://127.0.0.1:${PORT}/api/usage/claude`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(limits),
      signal: AbortSignal.timeout(400),
    });
  }
} catch {
  // Modelopia is not running: nothing to report to.
}
process.exit(0);
