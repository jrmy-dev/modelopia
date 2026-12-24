import type { AgentState, NormalizedEvent, ProviderId, ServerMessage } from '../shared/protocol.ts';
import { categorize } from './adapters.ts';

// Antigravity has no session-end hook and any CLI can crash, so silent agents are dropped.
export const STALE_AFTER_MS = 30 * 60 * 1000;
// OpenCode's plugin lives in a background service that outlives the closed TUI and reports no exit:
// its idle sessions go sooner, and come back with the next prompt.
export const OPENCODE_IDLE_AFTER_MS = 10 * 60 * 1000;
// Hook timestamps are taken by the server, a CLI's own records by the CLI: allow some drift.
const SETTLE_SLACK_MS = 2_000;

export interface CliStop {
  kind: 'turn.end' | 'session.end';
  /** When the CLI stopped, in epoch milliseconds. */
  at: number;
}

export class Engine {
  private agents = new Map<string, AgentState>();
  /** Group → the attended session that owns it. */
  private owners = new Map<string, NonNullable<NormalizedEvent['host']>>();

  snapshot(): AgentState[] {
    return [...this.agents.values()];
  }

  apply(e: NormalizedEvent, now: number): ServerMessage[] {
    const ownKey = `${e.provider}:${e.sessionId}`;
    if (e.group && e.attended) this.owners.set(e.group, { provider: e.provider, sessionId: e.sessionId });
    const owner = e.group && !e.attended ? this.owners.get(e.group) : undefined;
    const host = e.host ?? owner;
    const hostKey = host ? `${host.provider}:${host.sessionId}` : undefined;
    // A session launched by another agent is a guest: it lives on its host's island.
    const sessionKey = hostKey ?? ownKey;
    const ownAgents = (a: AgentState) => a.id === ownKey || a.id.startsWith(`${ownKey}:`);

    if (e.kind === 'session.end') {
      // Its agents may already be gone, but its group would still bring it back as a ghost host.
      this.disown(ownKey);
      return this.removeWhere((a) => ownAgents(a) || a.sessionKey === ownKey);
    }

    const subId = e.agentId ? `${ownKey}:${e.agentId}` : undefined;
    if (e.kind === 'subagent.stop') {
      return subId ? this.removeWhere((a) => a.id === subId) : [];
    }

    const out: ServerMessage[] = [];
    // Sessions started before the server was running still deserve an island.
    if (host && hostKey) this.ensure(hostKey, hostKey, host.provider, now, out);
    const main = this.ensure(ownKey, sessionKey, e.provider, now, out, hostKey);
    const agent = subId ? this.ensure(subId, sessionKey, e.provider, now, out, ownKey, e.agentType) : main;

    // A delegated run is a single turn, and not every CLI reports its session end.
    if (hostKey && e.kind === 'turn.end') {
      return [...out, ...this.removeWhere(ownAgents)];
    }

    // A guest inherits its host's environment, so the pid it reports is not its own.
    if (e.pid && !hostKey) main.pid = e.pid;
    if (!subId) {
      if (e.model) agent.model = e.model;
      if (e.project && !hostKey) agent.project = e.project;
    }

    switch (e.kind) {
      case 'session.start':
        agent.activity = hostKey ? 'thinking' : 'idle';
        break;
      case 'tool.error':
        agent.failedAt = now;
      // A failed call ends like any other: back to thinking.
      // falls through
      case 'prompt':
      case 'subagent.start':
      case 'tool.end':
        agent.activity = 'thinking';
        agent.tool = undefined;
        agent.target = undefined;
        agent.needsUser = false;
        break;
      case 'tool.start':
        agent.activity = categorize(e.tool);
        agent.tool = e.tool;
        agent.target = e.target;
        agent.needsUser = false;
        break;
      case 'needs-user':
        agent.needsUser = true;
        break;
      case 'turn.end':
        agent.activity = 'idle';
        agent.tool = undefined;
        agent.target = undefined;
        agent.needsUser = false;
        break;
    }

    agent.updatedAt = now;
    if (!out.some((m) => m.type === 'agent' && m.agent === agent)) {
      out.push({ type: 'agent', agent });
    }
    return out;
  }

  prune(now: number): ServerMessage[] {
    const fresh = (a: AgentState) =>
      now - a.updatedAt < (a.provider === 'opencode' && a.activity === 'idle' ? OPENCODE_IDLE_AFTER_MS : STALE_AFTER_MS);
    const all = [...this.agents.values()];
    const live = new Set(all.filter(fresh).map((a) => a.sessionKey));
    // A child and what it launched: its sub-agents, or a guest's own sub-agents.
    const family = (a: AgentState, id: string) => a.id === id || a.id.startsWith(`${id}:`) || a.parentId === id;
    // A sub-agent or guest whose stop was lost would otherwise live as long as its host keeps working.
    const lost = all.filter((c) => c.parentId !== undefined && !all.some((a) => family(a, c.id) && fresh(a)));
    return this.removeWhere((a) => !live.has(a.sessionKey) || lost.some((c) => family(a, c.id)));
  }

  /** Drops the sessions whose CLI process is gone (a closed terminal sends no session end). */
  reap(isAlive: (pid: number) => boolean): ServerMessage[] {
    const dead = new Set<string>();
    for (const a of this.agents.values()) {
      if (a.pid !== undefined && !isAlive(a.pid)) dead.add(a.sessionKey);
    }
    return dead.size ? this.removeWhere((a) => dead.has(a.sessionKey)) : [];
  }

  /**
   * Ends the turns and sessions a CLI stopped without telling: `stopOf` reads, from the CLI's own
   * records, how and when a session last stopped.
   */
  settle(provider: ProviderId, stopOf: (sessionId: string) => CliStop | undefined, now: number): ServerMessage[] {
    const out: ServerMessage[] = [];
    for (const a of [...this.agents.values()]) {
      // A guest also has a parent, but it is a session of its own whose run can be cancelled.
      const isSub = a.parentId !== undefined && a.id.startsWith(`${a.parentId}:`);
      if (a.provider !== provider || isSub || a.activity === 'idle') continue;
      const sessionId = a.id.slice(provider.length + 1);
      const stop = stopOf(sessionId);
      // A stop older than the last hook belongs to an earlier turn.
      if (!stop || !(stop.at >= a.updatedAt - SETTLE_SLACK_MS)) continue;
      if (stop.kind === 'turn.end' && a.sessionKey !== a.id) {
        // The synthetic event has no host, so apply() would idle the guest instead of sending it home.
        out.push(...this.removeWhere((s) => s.id === a.id || s.id.startsWith(`${a.id}:`)));
        continue;
      }
      if (stop.kind === 'turn.end') {
        // A cancelled run takes its sub-agents down with it.
        out.push(...this.removeWhere((s) => s.parentId === a.id));
      }
      out.push(...this.apply({ provider, sessionId, kind: stop.kind }, now));
    }
    return out;
  }

  private ensure(
    id: string,
    sessionKey: string,
    provider: ProviderId,
    now: number,
    out: ServerMessage[],
    parentId?: string,
    agentType?: string,
  ): AgentState {
    let agent = this.agents.get(id);
    if (!agent) {
      agent = {
        id,
        sessionKey,
        provider,
        parentId,
        agentType,
        activity: parentId ? 'thinking' : 'idle',
        needsUser: false,
        updatedAt: now,
      };
      this.agents.set(id, agent);
      out.push({ type: 'agent', agent });
    }
    return agent;
  }

  private removeWhere(match: (a: AgentState) => boolean): ServerMessage[] {
    const out: ServerMessage[] = [];
    for (const a of [...this.agents.values()]) {
      if (match(a)) {
        this.agents.delete(a.id);
        this.disown(a.id);
        out.push({ type: 'remove', id: a.id });
      }
    }
    return out;
  }

  /** Forgets the groups a session owned, so a later guest does not revive it. */
  private disown(id: string): void {
    for (const [group, owner] of this.owners) {
      if (`${owner.provider}:${owner.sessionId}` === id) this.owners.delete(group);
    }
  }
}
