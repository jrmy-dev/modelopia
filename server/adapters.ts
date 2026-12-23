import type { Activity, EventKind, NormalizedEvent, ProviderId } from '../shared/protocol.ts';
import { PROVIDERS } from '../shared/protocol.ts';

export function isProvider(value: string): value is ProviderId {
  return (PROVIDERS as readonly string[]).includes(value);
}

function str(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  // Control characters would break labels drawn in the world.
  const clean = value.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return clean ? clean.slice(0, max) : undefined;
}

function modelName(value: unknown): string | undefined {
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    return str(obj.id, 80) ?? str(obj.display_name, 80);
  }
  return str(value, 80);
}

export function categorize(tool: string | undefined): Activity {
  if (!tool) return 'tool';
  if (/^(task|agent|subagent)$|spawn/i.test(tool)) return 'delegate';
  if (/web|fetch|browser|url|http/i.test(tool)) return 'web';
  if (/bash|shell|command|exec|terminal|powershell/i.test(tool)) return 'shell';
  if (/edit|write|patch|replace|create|notebook/i.test(tool)) return 'edit';
  if (/read|view|grep|glob|search|list|find|^ls$/i.test(tool)) return 'read';
  return 'tool';
}

function hostOf(p: Record<string, unknown>, provider: ProviderId, sessionId: string): NormalizedEvent['host'] {
  const hostSession = str(p.host_session, 200);
  // A Claude Code session sees its own id there: that is not a host.
  if (!hostSession || (provider === 'claude' && hostSession === sessionId)) return undefined;
  return { provider: 'claude', sessionId: hostSession };
}

const HOOK_STYLE_KINDS: Record<string, EventKind> = {
  SessionStart: 'session.start',
  SessionEnd: 'session.end',
  UserPromptSubmit: 'prompt',
  PreToolUse: 'tool.start',
  PostToolUse: 'tool.end',
  PostToolUseFailure: 'tool.error',
  PermissionRequest: 'needs-user',
  Stop: 'turn.end',
  // Claude Code sends these instead of Stop after an API error or an Esc.
  StopFailure: 'turn.end',
  Interrupt: 'turn.end',
  SubagentStart: 'subagent.start',
  SubagentStop: 'subagent.stop',
};

const NEEDS_USER_NOTIFICATIONS = new Set(['permission_prompt', 'elicitation_dialog']);

// The Copilot CLI names its hooks in camelCase; the VS Code agent already uses the names above.
const COPILOT_EVENTS: Record<string, string> = {
  sessionStart: 'SessionStart',
  sessionEnd: 'SessionEnd',
  userPromptSubmitted: 'UserPromptSubmit',
  preToolUse: 'PreToolUse',
  postToolUse: 'PostToolUse',
  errorOccurred: 'PostToolUseFailure',
  agentStop: 'Stop',
  subagentStart: 'SubagentStart',
  subagentStop: 'SubagentStop',
};

/** Claude Code and Codex CLI share the same snake_case hook payload shape; the relay brings Copilot's to it. */
function normalizeHookStyle(
  provider: ProviderId,
  event: string | undefined,
  p: Record<string, unknown>,
): NormalizedEvent[] {
  const sessionId = str(p.session_id, 200);
  let name = event ?? str(p.hook_event_name, 80);
  if (!sessionId || !name) return [];
  if (provider === 'copilot') name = COPILOT_EVENTS[name] ?? name;

  let kind = HOOK_STYLE_KINDS[name];
  if (name === 'Notification' && NEEDS_USER_NOTIFICATIONS.has(str(p.notification_type, 40) ?? '')) {
    kind = 'needs-user';
  }
  if (!kind) return [];
  // A tool the user interrupted did not fail.
  if (kind === 'tool.error' && p.is_interrupt === true) kind = 'tool.end';
  if (kind === 'tool.end' && p.failed === true) kind = 'tool.error';

  const agentId = str(p.agent_id, 100);
  if ((kind === 'subagent.start' || kind === 'subagent.stop') && !agentId) return [];
  // Copilot also fires these for its sub-agents; they say nothing about the session's own turn.
  if (provider === 'copilot' && agentId && (kind === 'prompt' || kind === 'turn.end')) return [];

  return [
    {
      provider,
      sessionId,
      kind,
      agentId,
      agentType: str(p.agent_type, 60),
      tool: str(p.tool_name, 80),
      target: str(p.target, 40),
      model: modelName(p.model),
      project: str(p.project, 80),
      host: hostOf(p, provider, sessionId),
      group: str(p.host_group, 200),
      attended: p.attended === true,
      pid: typeof p.pid === 'number' && Number.isInteger(p.pid) && p.pid > 0 ? p.pid : undefined,
    },
  ];
}

const AGY_KINDS: Record<string, EventKind> = {
  SessionStart: 'session.start',
  PreInvocation: 'prompt',
  PreToolUse: 'tool.start',
  PostToolUse: 'tool.end',
  Stop: 'turn.end',
};

const AGY_QUESTION_TOOLS = new Set(['ask_question', 'ask_for_user_feedback']);

function normalizeAntigravity(event: string | undefined, p: Record<string, unknown>): NormalizedEvent[] {
  const sessionId = str(p.conversationId, 200);
  let kind = event ? AGY_KINDS[event] : undefined;
  if (!sessionId || !kind) return [];
  if (kind === 'tool.end' && p.failed === true) kind = 'tool.error';

  const base: NormalizedEvent = {
    provider: 'antigravity',
    sessionId,
    kind,
    tool: str(p.tool, 80),
    target: str(p.target, 40),
    model: str(p.modelName, 80),
    project: str(p.project, 80),
    host: hostOf(p, 'antigravity', sessionId),
  };
  if (kind === 'tool.start' && base.tool && AGY_QUESTION_TOOLS.has(base.tool)) {
    return [base, { ...base, kind: 'needs-user' }];
  }
  return [base];
}

/** Never throws: anything it does not understand yields no event. */
export function normalize(provider: ProviderId, body: unknown): NormalizedEvent[] {
  if (!body || typeof body !== 'object') return [];
  const { event, payload } = body as Record<string, unknown>;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return [];
  const p = payload as Record<string, unknown>;
  const name = str(event, 80);
  return provider === 'antigravity' ? normalizeAntigravity(name, p) : normalizeHookStyle(provider, name, p);
}
