export const PROVIDERS = ['claude', 'codex', 'antigravity'] as const;
export type ProviderId = (typeof PROVIDERS)[number];

export type Activity =
  | 'idle'
  | 'thinking'
  | 'read'
  | 'edit'
  | 'shell'
  | 'web'
  | 'delegate'
  | 'tool';

export type EventKind =
  | 'session.start'
  | 'session.end'
  | 'prompt'
  | 'tool.start'
  | 'tool.end'
  | 'tool.error'
  | 'needs-user'
  | 'turn.end'
  | 'subagent.start'
  | 'subagent.stop';

export interface NormalizedEvent {
  provider: ProviderId;
  sessionId: string;
  kind: EventKind;
  /** Set when the event belongs to a sub-agent of the session. */
  agentId?: string;
  agentType?: string;
  tool?: string;
  model?: string;
  project?: string;
  /** What the tool acts on, reduced to a file name, a command name or a host. */
  target?: string;
  /** Process id of the CLI, when it is known, so a killed session does not linger. */
  pid?: number;
  /**
   * Sessions started under the same desktop conversation share a group; the one a person is
   * attending owns it, and the unattended ones it launched are its guests.
   */
  group?: string;
  attended?: boolean;
  /** The session that launched this one (an agent delegating to another CLI); its agents join that island. */
  host?: { provider: ProviderId; sessionId: string };
}

export interface AgentState {
  id: string;
  /** `${provider}:${sessionId}` — every agent of one session shares an island. */
  sessionKey: string;
  provider: ProviderId;
  parentId?: string;
  agentType?: string;
  model?: string;
  project?: string;
  activity: Activity;
  tool?: string;
  target?: string;
  needsUser: boolean;
  /** When its last tool call failed, so the world can react once. */
  failedAt?: number;
  updatedAt: number;
  pid?: number;
}

export interface UsageWindow {
  /** Short name of the period the limit covers: "5h", "7d", "month"… */
  label: string;
  usedPercent: number;
  /** Epoch milliseconds. */
  resetsAt?: number;
}

/** Subscriptions whose limits are shown; not all of them run agents in the world. */
export type UsageProvider = ProviderId | 'copilot';

/** Plan limits of one subscription (or one quota group inside it), shortest window first. */
export interface UsageEntry {
  id: string;
  label: string;
  provider: UsageProvider;
  windows: UsageWindow[];
  note?: string;
  updatedAt: number;
}

export type ServerMessage =
  | { type: 'snapshot'; agents: AgentState[]; usage: UsageEntry[]; /** Network addresses, when the server shares itself there. */ lan?: string[] }
  | { type: 'agent'; agent: AgentState }
  | { type: 'remove'; id: string }
  | { type: 'usage'; usage: UsageEntry[] };

/** What a hook integration POSTs to /api/events/:provider. */
export interface IngestBody {
  event?: string;
  payload: Record<string, unknown>;
}

export const DEFAULT_PORT = 4517;
