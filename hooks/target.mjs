// What the relays may say about a session and a tool call, shared by hook.mjs and the OpenCode plugin.
import { basename } from 'node:path';

export function projectName(dir) {
  return typeof dir === 'string' && dir ? basename(dir.replace(/[\\/]+$/, '')) : undefined;
}

const TARGET_MAX = 40;

// Split on both separators whatever the OS: a Windows path can reach a hook running elsewhere.
const lastSegment = (path) => path.replace(/[\\/]+$/, '').split(/[\\/]/).at(-1) ?? '';

// Wrappers say nothing about what is being run.
const WRAPPERS = new Set(['rtk', 'sudo', 'time', 'npx', 'command', 'env', 'exec', 'nohup']);
const SHELLS = new Set(['bash', 'sh', 'zsh', 'pwsh', 'powershell', 'cmd']);
// Only these hand the shell a command line; any other flag may take a value or name a script.
const SCRIPT_FLAGS = new Set(['-c', '-lc', '/c', '/k', '-command']);
// Quotes keep their spaces, and an unterminated one runs to the end, so no piece of a quoted value
// can pass for the program.
const TOKEN = /(?:[^\s"']+|"[^"]*(?:"|$)|'[^']*(?:'|$))+/g;

function program(tokens) {
  let wrapper;
  for (const raw of tokens) {
    if (typeof raw !== 'string') return undefined;
    const token = raw.replace(/^[&({]+|[)};]+$/g, '');
    // Assignments are where secrets live.
    if (!token || token.includes('=')) continue;
    // An option may take a value, and that value is an argument: the wrapper is all that is safe to say.
    if (token.startsWith('-')) return wrapper;
    // An unterminated quote swallowed the rest of the line, arguments included.
    if (/^["']/.test(token) && !(token.length > 1 && token.endsWith(token[0]))) return undefined;
    const name = lastSegment(token.replace(/^["']|["']$/g, ''));
    if (/["']/.test(name)) return undefined;
    if (!WRAPPERS.has(name)) return name ? name.slice(0, 24) : undefined;
    wrapper = name;
  }
  return wrapper;
}

const words = (command) =>
  // The program that runs is what matters, not a leading "cd somewhere &&".
  command.replace(/^[\s&({]+/, '').replace(/^cd\s+[^&;]+(&&|;)/, '').match(TOKEN) ?? [];

/**
 * What a tool call acts on, cut down to something safe to show: a file's name without its folders,
 * a command's name without its arguments, a URL's host without its path.
 */
export function shortTarget(input) {
  if (!input || typeof input !== 'object') return undefined;
  const pick = (...keys) => keys.map((key) => input[key]).find((value) => typeof value === 'string' && value);

  const file = pick('file_path', 'path', 'filePath', 'notebook_path', 'TargetFile', 'targetFile', 'AbsolutePath', 'absolutePath', 'Path');
  if (file) return lastSegment(file).slice(0, TARGET_MAX);

  const url = pick('url', 'Url', 'URL');
  if (url) {
    try {
      return new URL(url).hostname.slice(0, TARGET_MAX);
    } catch {
      return undefined;
    }
  }

  const command = input.command ?? input.cmd ?? input.CommandLine ?? input.commandLine;
  if (typeof command === 'string') return program(words(command));
  if (!Array.isArray(command)) return undefined;
  // An argv array: only what follows a shell's command flag is a command line, anything else is an argument.
  const first = typeof command[0] === 'string' ? lastSegment(command[0]).toLowerCase().replace(/\.exe$/, '') : '';
  if (!SHELLS.has(first)) return program(command);
  const isFlag = (arg) => typeof arg === 'string' && /^(-|\/\w$)/.test(arg);
  let at = 1;
  while (isFlag(command[at]) && !SCRIPT_FLAGS.has(command[at].toLowerCase())) at++;
  // No command flag before the first operand: that operand is a script, and the rest its arguments.
  if (!isFlag(command[at])) return program(command.slice(0, 1));
  const script = command[at + 1];
  return typeof script === 'string' ? program(words(script)) : undefined;
}
