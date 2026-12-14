// What the relays may say about a session and a tool call, shared by hook.mjs and the OpenCode plugin.
import { basename } from 'node:path';

export function projectName(dir) {
  return typeof dir === 'string' && dir ? basename(dir.replace(/[\\/]+$/, '')) : undefined;
}

const TARGET_MAX = 40;

/**
 * What a tool call acts on, cut down to something safe to show: a file's name without its folders,
 * a command's name without its arguments, a URL's host without its path.
 */
export function shortTarget(input) {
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
