// Fake sessions shaped like real hook payloads, shared by the CLI simulator and the web demo.
import type { ProviderId } from './protocol.ts';

export type Post = (provider: ProviderId, event: string, payload: Record<string, unknown>) => Promise<void> | void;

/** Something the demo asks a running session to do on its next step. */
export type Nudge = 'helpers' | 'ask' | 'fail';

export interface SessionSpec {
  provider: ProviderId;
  id: string;
  project: string;
  model: string;
  /** Spawns helpers every other turn (every CLI except Antigravity, which reports none). */
  helpers?: boolean;
  /** A Claude Code session that launched this one: it then runs a single turn on that island. */
  host?: string;
}

export interface SimSession {
  readonly spec: SessionSpec;
  nudge(what: Nudge): void;
  /** Ends the session the way a closed CLI would. */
  stop(): void;
  readonly done: Promise<void>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pick = <T>(list: readonly T[]): T => list[Math.floor(Math.random() * list.length)]!;
const between = (min: number, max: number) => min + Math.random() * (max - min);

const FILES = ['engine.ts', 'README.md', 'main.ts', 'routes.py', 'schema.sql', 'App.tsx', 'style.css', 'Cargo.toml'];
const COMMANDS = ['npm', 'git', 'pytest', 'cargo', 'tsc', 'docker'];
const HOSTS = ['developer.mozilla.org', 'github.com', 'docs.python.org', 'stackoverflow.com'];

type Tool = readonly [name: string, targets: readonly string[]];

// Each tool comes with what it acts on, shortened as the hook relay would.
const BASH: Tool = ['Bash', COMMANDS];
const HOOK_STYLE_TOOLS: Tool[] = [
  ['Read', FILES],
  ['Grep', FILES],
  ['Glob', FILES],
  ['Edit', FILES],
  ['Write', FILES],
  BASH,
  ['WebSearch', HOSTS],
  ['WebFetch', HOSTS],
];
const HELPER_TOOLS = HOOK_STYLE_TOOLS.filter(([name]) => ['Read', 'Grep', 'Glob', 'Bash', 'WebFetch'].includes(name));
const AGY_COMMAND: Tool = ['run_command', COMMANDS];
const AGY_TOOLS: Tool[] = [
  ['view_file', FILES],
  ['grep_search', FILES],
  ['list_dir', FILES],
  ['replace_file_content', FILES],
  AGY_COMMAND,
  ['search_web', HOSTS],
];
const HELPER_TYPES: Partial<Record<ProviderId, readonly string[]>> = {
  claude: ['Explore', 'general-purpose', 'code-reviewer', 'test-runner'],
  codex: ['explorer', 'worker', 'reviewer'],
  copilot: ['explore', 'task', 'code-review'],
  opencode: ['general', 'explore'],
};

class Stopped extends Error {}

type Wait = (ms: number) => Promise<void>;
type Take = (what: Nudge) => boolean;

export function startSession(post: Post, spec: SessionSpec): SimSession {
  let stopped = false;
  // Helpers wait in parallel, so a stop must wake every one of them or a straggler posts after SessionEnd.
  const wakers = new Set<() => void>();
  const wakeAll = () => {
    for (const w of [...wakers]) w();
  };
  const nudges: Nudge[] = [];
  // A stop or a nudge must not sit out a long pause, so every wait can be cut short.
  const wait: Wait = (ms) =>
    new Promise<void>((resolve, reject) => {
      if (stopped) return reject(new Stopped());
      const timer = setTimeout(() => {
        wakers.delete(w);
        resolve();
      }, ms);
      const w = () => {
        clearTimeout(timer);
        wakers.delete(w);
        if (stopped) reject(new Stopped());
        else resolve();
      };
      wakers.add(w);
    });
  const take: Take = (what) => {
    const i = nudges.indexOf(what);
    if (i < 0) return false;
    nudges.splice(i, 1);
    return true;
  };

  const run = spec.provider === 'antigravity' ? antigravity : hookStyle;
  const done = run(post, spec, wait, take).catch((error: unknown) => {
    if (!(error instanceof Stopped)) throw error;
  });

  return {
    spec,
    done,
    nudge(what) {
      nudges.push(what);
      wakeAll();
    },
    stop() {
      if (stopped) return;
      stopped = true;
      wakeAll();
      void done.then(() =>
        spec.provider === 'antigravity'
          ? post('antigravity', 'SessionEnd', { conversationId: spec.id })
          : post(spec.provider, 'SessionEnd', { session_id: spec.id, hook_event_name: 'SessionEnd' }),
      );
    },
  };
}

async function hookStyle(post: Post, spec: SessionSpec, wait: Wait, take: Take): Promise<void> {
  const provider = spec.provider;
  const base = { session_id: spec.id, project: spec.project, host_session: spec.host };
  const send = (event: string, extra: Record<string, unknown> = {}) =>
    post(provider, event, { ...base, hook_event_name: event, ...extra });
  const askEvent = provider === 'codex' || provider === 'opencode' ? 'PermissionRequest' : 'Notification';

  await send('SessionStart', { model: spec.model });
  for (let turn = 0; ; turn++) {
    await wait(between(1200, 3000));
    await send('UserPromptSubmit');
    for (let i = 0; i < (spec.host ? 3 : 5); i++) {
      await wait(between(1000, 2200));
      if (!spec.host && take('helpers')) {
        await helpers(send, provider, `${turn}-${i}`, wait);
        continue;
      }
      const forceFail = take('fail');
      const [tool, targets] = forceFail ? BASH : pick(HOOK_STYLE_TOOLS);
      const call = { tool_name: tool, target: pick(targets) };
      await send('PreToolUse', call);
      // Copilot has no hook for a permission prompt, so it never asks on screen.
      const ask = take('ask') || Math.random() < 0.04;
      if (ask && provider !== 'copilot') {
        await send(askEvent, { ...call, notification_type: 'permission_prompt' });
        await wait(5000);
      }
      await wait(between(2200, 5000));
      // Codex has no failure hook; Copilot and OpenCode report one in the tool result, which the relay turns into a flag.
      const failed = provider !== 'codex' && (forceFail || (tool === 'Bash' && Math.random() < 0.25));
      if (provider === 'copilot' || provider === 'opencode') await send('PostToolUse', { ...call, failed });
      else await send(failed ? 'PostToolUseFailure' : 'PostToolUse', call);
    }
    if (!spec.host && spec.helpers && turn % 2 === 0) await helpers(send, provider, String(turn), wait);
    await send('Stop');
    // A delegated run is one turn: the guest leaves its host's island once it answers.
    if (spec.host) return;
    await wait(between(5000, 9000));
  }
}

async function helpers(
  send: (event: string, extra?: Record<string, unknown>) => Promise<void> | void,
  provider: ProviderId,
  turn: string,
  wait: Wait,
): Promise<void> {
  const delegate = { codex: 'spawn_agent', copilot: 'task', opencode: 'subagent' }[provider as string] ?? 'Agent';
  await send('PreToolUse', { tool_name: delegate });
  const count = 2 + Math.floor(Math.random() * 2);
  await Promise.all(
    Array.from({ length: count }, async (_, n) => {
      const agent_id = `t${turn}-h${n}`;
      await wait(n * 400);
      await send('SubagentStart', { agent_id, agent_type: pick(HELPER_TYPES[provider] ?? ['helper']) });
      for (let i = 0; i < 3; i++) {
        const [tool, targets] = pick(HELPER_TOOLS);
        const call = { agent_id, tool_name: tool, target: pick(targets) };
        await send('PreToolUse', call);
        await wait(between(2500, 5000));
        await send('PostToolUse', call);
      }
      await send('SubagentStop', { agent_id });
    }),
  );
  await send('PostToolUse', { tool_name: delegate });
}

async function antigravity(post: Post, spec: SessionSpec, wait: Wait, take: Take): Promise<void> {
  const base = { conversationId: spec.id, project: spec.project, modelName: spec.model, host_session: spec.host };
  const send = (event: string, extra: Record<string, unknown> = {}) => post('antigravity', event, { ...base, ...extra });
  await send('SessionStart');
  for (;;) {
    await wait(between(1200, 3000));
    await send('PreInvocation');
    for (let i = 0; i < 5; i++) {
      await wait(between(1000, 2200));
      // Antigravity asks through a tool of its own instead of a permission event.
      if (take('ask') || Math.random() < 0.05) {
        await send('PreToolUse', { tool: 'ask_question' });
        await wait(5000);
        await send('PostToolUse', { tool: 'ask_question' });
        continue;
      }
      const forceFail = take('fail');
      const [tool, targets] = forceFail ? AGY_COMMAND : pick(AGY_TOOLS);
      const call = { tool, target: pick(targets) };
      await send('PreToolUse', call);
      await wait(between(2200, 5000));
      await send('PostToolUse', { ...call, failed: forceFail || (tool === 'run_command' && Math.random() < 0.25) });
    }
    // Antigravity reports no helpers, so a request for some is dropped.
    take('helpers');
    await send('Stop');
    if (spec.host) return;
    await wait(between(5000, 9000));
  }
}

/** One session that fans out to `count` helpers in quick waves, like a big orchestrated workflow. */
export async function simulateSwarm(post: Post, count: number): Promise<never> {
  const base = { session_id: 'sim-swarm', project: 'big-workflow' };
  const send = (event: string, extra: Record<string, unknown> = {}) =>
    post('claude', event, { ...base, hook_event_name: event, ...extra });
  await send('SessionStart', { model: 'claude-fable-5-2' });
  for (let round = 0; ; round++) {
    await send('UserPromptSubmit');
    await sleep(1500);
    await send('PreToolUse', { tool_name: 'Agent' });
    const helpers: Promise<void>[] = [];
    for (let i = 0; i < count; i++) {
      const agent_id = `r${round}-h${i}`;
      helpers.push(
        (async () => {
          await sleep(i * 220);
          await send('SubagentStart', { agent_id, agent_type: pick(['Explore', 'reviewer', 'tester']) });
          for (let step = 0; step < 3 + Math.floor(Math.random() * 4); step++) {
            const [tool, targets] = pick(HOOK_STYLE_TOOLS);
            const call = { agent_id, tool_name: tool, target: pick(targets) };
            await send('PreToolUse', call);
            await sleep(between(3000, 8000));
            await send('PostToolUse', call);
            await sleep(between(300, 1500));
          }
          await send('SubagentStop', { agent_id });
        })(),
      );
    }
    await Promise.all(helpers);
    await send('PostToolUse', { tool_name: 'Agent' });
    await send('Stop');
    await sleep(6000);
  }
}

export const DEFAULT_SESSIONS: readonly SessionSpec[] = [
  { provider: 'claude', id: 'sim-claude-1', project: 'modelopia', model: 'claude-fable-5-2', helpers: true },
  { provider: 'claude', id: 'sim-claude-2', project: 'website', model: 'claude-haiku-5-5' },
  { provider: 'claude', id: 'sim-claude-3', project: 'payments', model: 'claude-opus-5-5' },
  { provider: 'codex', id: 'sim-codex-1', project: 'api-server', model: 'gpt-5.5-codex', helpers: true },
  { provider: 'codex', id: 'sim-codex-2', project: 'scripts', model: 'gpt-5.5-mini' },
  { provider: 'antigravity', id: 'sim-agy-1', project: 'game-jam', model: 'gemini-3.5-pro' },
  { provider: 'antigravity', id: 'sim-agy-2', project: 'docs', model: 'gemini-3.5-flash' },
  { provider: 'copilot', id: 'sim-copilot-1', project: 'design-system', model: 'gpt-5.4-mini', helpers: true },
  { provider: 'opencode', id: 'sim-opencode-1', project: 'dotfiles', model: 'deepseek-v4.1', helpers: true },
];

/** Every so often the first Claude session hands a task to Codex, which visits its island. */
export async function simulateGuests(post: Post): Promise<never> {
  for (let run = 0; ; run++) {
    await sleep(between(20_000, 35_000));
    const spec: SessionSpec = { provider: 'codex', id: `sim-guest-${run}`, project: 'modelopia', model: 'gpt-5.5', host: 'sim-claude-1' };
    await startSession(post, spec).done;
  }
}

/** Everyday sessions across the supported CLIs; runs until the process or page goes away. */
export async function simulateSessions(post: Post): Promise<void> {
  const sessions = DEFAULT_SESSIONS.map((spec) => startSession(post, spec).done);
  await Promise.all([...sessions, simulateGuests(post)]);
}
