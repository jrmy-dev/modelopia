#!/usr/bin/env node
// Feeds the running server with fake sessions shaped like real hook payloads, to try the world
// without launching any CLI. Usage: node scripts/simulate.mjs [--swarm 50]
const PORT = Number(process.env.MODELOPIA_PORT) || 4517;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const between = (min, max) => min + Math.random() * (max - min);

async function post(provider, event, payload) {
  await fetch(`http://127.0.0.1:${PORT}/api/events/${provider}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ event, payload }),
  });
}

const HOOK_STYLE_TOOLS = ['Read', 'Grep', 'Edit', 'Write', 'Bash', 'WebSearch', 'WebFetch', 'Glob'];
const AGY_TOOLS = ['view_file', 'grep_search', 'replace_file_content', 'run_command', 'search_web', 'list_dir'];

async function hookStyleSession(provider, id, project, model, withSubagents) {
  const base = { session_id: id, project };
  const send = (event, extra = {}) => post(provider, event, { ...base, hook_event_name: event, ...extra });

  await send('SessionStart', { model });
  for (;;) {
    await sleep(between(1500, 4000));
    await send('UserPromptSubmit');
    for (let i = 0; i < 6; i++) {
      await sleep(between(1200, 2500));
      const tool = pick(HOOK_STYLE_TOOLS);
      await send('PreToolUse', { tool_name: tool });
      if (Math.random() < 0.12) {
        await send(provider === 'codex' ? 'PermissionRequest' : 'Notification', {
          tool_name: tool,
          notification_type: 'permission_prompt',
        });
        await sleep(4000);
      }
      await sleep(between(2500, 6000));
      await send('PostToolUse', { tool_name: tool });
    }
    if (withSubagents) {
      await send('PreToolUse', { tool_name: 'Agent' });
      const subs = ['a1', 'a2', 'a3'].slice(0, 1 + Math.floor(Math.random() * 3));
      await Promise.all(
        subs.map(async (agent_id) => {
          await send('SubagentStart', { agent_id, agent_type: 'Explore' });
          for (let i = 0; i < 4; i++) {
            const tool = pick(['Read', 'Grep', 'Glob', 'WebFetch']);
            await send('PreToolUse', { agent_id, tool_name: tool });
            await sleep(between(2500, 5000));
            await send('PostToolUse', { agent_id, tool_name: tool });
          }
          await send('SubagentStop', { agent_id });
        }),
      );
      await send('PostToolUse', { tool_name: 'Agent' });
    }
    await send('Stop');
    await sleep(between(5000, 9000));
  }
}

async function antigravitySession(id, project, modelName) {
  const base = { conversationId: id, project, modelName };
  await post('antigravity', 'SessionStart', base);
  for (;;) {
    await sleep(between(1500, 4000));
    await post('antigravity', 'PreInvocation', base);
    for (let i = 0; i < 5; i++) {
      await sleep(between(1200, 2500));
      const tool = pick(AGY_TOOLS);
      await post('antigravity', 'PreToolUse', { ...base, tool });
      await sleep(between(2500, 6000));
      await post('antigravity', 'PostToolUse', { ...base, tool });
    }
    await post('antigravity', 'Stop', base);
    await sleep(between(5000, 9000));
  }
}

/** One session that fans out to `count` helpers in quick waves, like a big orchestrated workflow. */
async function swarmSession(count) {
  const base = { session_id: 'sim-swarm', project: 'big-workflow' };
  const send = (event, extra = {}) => post('claude', event, { ...base, hook_event_name: event, ...extra });
  await send('SessionStart', { model: 'claude-fable-5-2' });
  for (let round = 0; ; round++) {
    await send('UserPromptSubmit');
    await sleep(1500);
    await send('PreToolUse', { tool_name: 'Agent' });
    const helpers = [];
    for (let i = 0; i < count; i++) {
      const agent_id = `r${round}-h${i}`;
      helpers.push(
        (async () => {
          await sleep(i * 220);
          await send('SubagentStart', { agent_id, agent_type: pick(['Explore', 'reviewer', 'tester']) });
          for (let step = 0; step < 3 + Math.floor(Math.random() * 4); step++) {
            const tool = pick(HOOK_STYLE_TOOLS);
            await send('PreToolUse', { agent_id, tool_name: tool });
            await sleep(between(3000, 8000));
            await send('PostToolUse', { agent_id, tool_name: tool });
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

const swarmFlag = process.argv.indexOf('--swarm');
if (swarmFlag !== -1) {
  const count = Number(process.argv[swarmFlag + 1]) || 50;
  console.log(`Simulating a ${count}-helper workflow on http://127.0.0.1:${PORT} - Ctrl+C to stop`);
  await swarmSession(count).catch((error) => {
    console.error(`Could not reach the server: ${error.message}. Is "npm run dev" running?`);
    process.exit(1);
  });
}

console.log(`Simulating sessions on http://127.0.0.1:${PORT} — Ctrl+C to stop`);
await Promise.all([
  hookStyleSession('claude', 'sim-claude-1', 'modelopia', 'claude-fable-5-2', true),
  hookStyleSession('claude', 'sim-claude-2', 'website', 'claude-haiku-5-5', false),
  hookStyleSession('codex', 'sim-codex-1', 'api-server', 'gpt-5.5-codex', true),
  antigravitySession('sim-agy-1', 'game-jam', 'gemini-3.5-pro'),
  antigravitySession('sim-agy-2', 'docs', 'claude-sonnet-5-5'),
]).catch((error) => {
  console.error(`Could not reach the server: ${error.message}. Is "npm run dev" running?`);
  process.exit(1);
});
