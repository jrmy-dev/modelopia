// OpenCode (2.x) plugin: relays session, sub-agent and tool events to Modelopia in the same
// hook-style shape the other CLIs send. It must never slow OpenCode down: nothing here awaits the
// network, and failures are dropped.
import { projectName, shortTarget } from './target.mjs';

const PORT = Number(process.env.MODELOPIA_PORT) || 4517;
const POST_TIMEOUT_MS = 400;
const IGNORED_PROJECTS = (process.env.MODELOPIA_IGNORE ?? 'observer-sessions').split(',').map((name) => name.trim()).filter(Boolean);
const SEEN_MAX = 500;

// OpenCode loads one copy of the plugin per directory it serves, and every copy hears every event,
// so what tells them apart lives on the process.
const state = (globalThis.__modelopia ??= { seen: new Set(), parents: new Map(), sessions: new Map(), asks: new Map() });

function once(id) {
  if (!id) return true;
  if (state.seen.has(id)) return false;
  state.seen.add(id);
  if (state.seen.size > SEEN_MAX) state.seen.delete(state.seen.values().next().value);
  return true;
}

function rootOf(sessionId) {
  let id = sessionId;
  for (let hops = 0; state.parents.has(id) && hops < 10; hops++) id = state.parents.get(id);
  return id;
}

function send(event, sessionId, extra = {}) {
  if (typeof sessionId !== 'string' || !sessionId) return;
  const root = rootOf(sessionId);
  const session = state.sessions.get(root) ?? {};
  if (IGNORED_PROJECTS.includes(session.project)) return;
  const payload = {
    session_id: root,
    agent_id: root === sessionId ? undefined : sessionId,
    project: session.project,
    model: session.model,
    // Lets the server notice an OpenCode that quit without closing its sessions. No host_session:
    // plugins run in OpenCode's shared background service, whose environment is the one of whoever
    // started it, not of the terminal that sent the prompt.
    pid: process.pid,
    ...extra,
  };
  fetch(`http://127.0.0.1:${PORT}/api/events/opencode`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ event, payload }),
    signal: AbortSignal.timeout(POST_TIMEOUT_MS),
  }).catch(() => {});
}

function onEvent(event) {
  const type = event?.type ?? '';
  const data = event?.data ?? event?.properties ?? {};
  const id = data.sessionID ?? data.info?.id;
  if (!/^(session|permission|question)\./.test(type)) return;
  if (!once(event.id)) return;
  const isChild = state.parents.has(id);

  if (type === 'session.created') {
    const parent = data.parentID ?? data.info?.parentID;
    if (parent) {
      state.parents.set(id, parent);
      send('SubagentStart', id, { agent_type: data.agent });
    } else {
      const directory = data.location?.directory ?? data.info?.directory;
      state.sessions.set(id, { project: projectName(directory), model: data.model?.id });
      send('SessionStart', id);
    }
  } else if (type === 'session.step.started' && !isChild && data.model?.id) {
    const session = state.sessions.get(id);
    if (session) session.model = data.model.id;
  } else if (type === 'session.execution.started') {
    if (!isChild) send('UserPromptSubmit', id);
  } else if (/^session\.execution\.(succeeded|failed|cancel|abort|interrupt)/.test(type)) {
    send(isChild ? 'SubagentStop' : 'Stop', id);
  } else if (type === 'session.deleted') {
    send(isChild ? 'SubagentStop' : 'SessionEnd', id);
    state.parents.delete(id);
    state.sessions.delete(id);
  } else if (type === 'permission.asked') {
    state.asks.set(data.id, data.permission);
    send('PermissionRequest', id, { tool_name: data.permission });
  } else if (type === 'question.asked') {
    send('PermissionRequest', id, { tool_name: 'question' });
  } else if (type === 'permission.replied') {
    const tool = state.asks.get(data.requestID);
    state.asks.delete(data.requestID);
    // The tool runs once allowed; saying so clears the question mark before it finishes.
    if (data.reply !== 'reject') send('PreToolUse', id, { tool_name: tool });
  }
}

const setup = async (ctx) => {
  await ctx.tool.hook('execute.before', (call) => {
    if (call?.id && !once(`${call.id}:before`)) return;
    send('PreToolUse', call?.sessionID, { tool_name: call?.tool, target: shortTarget(call?.input) });
  });
  await ctx.tool.hook('execute.after', (call) => {
    if (call?.id && !once(`${call.id}:after`)) return;
    send('PostToolUse', call?.sessionID, {
      tool_name: call?.tool,
      target: shortTarget(call?.input),
      failed: call?.status === 'error',
    });
  });

  const controller = new AbortController();
  (async () => {
    try {
      for await (const event of ctx.event.subscribe({ signal: controller.signal })) {
        try {
          onEvent(event);
        } catch {}
      }
    } catch {}
  })();
  return () => controller.abort();
};

export default { id: 'modelopia', setup };
