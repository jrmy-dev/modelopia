import type { AgentState, ProviderId, UsageProvider } from '../../shared/protocol.ts';

export type Family = 'claude' | 'gpt' | 'gemini' | 'other';

/** One recognisable character per model line: its accessory, its size and a tint of its head. */
export interface Variant {
  id: string;
  family: Family;
  /** Name of the model that sits on top of the head. */
  accessory?: string;
  /** Size of the character when it leads a session. */
  scale: number;
  /** Head material name → colour, for a shade of its own within the family. */
  tint?: Record<string, string>;
}

export interface Look {
  /** Head shape: who made the model. */
  family: Family;
  /** Body: which CLI runs it. */
  provider: ProviderId;
  variant: Variant;
  scale: number;
  isSubagent: boolean;
}

/** A helper is always visibly smaller than the agent leading its session, whatever its model. */
const SUBAGENT_RATIO = 0.62;

const DEFAULT_FAMILY: Record<ProviderId, Family> = {
  claude: 'claude',
  codex: 'gpt',
  antigravity: 'gemini',
  copilot: 'other',
  opencode: 'other',
};

export const PROVIDER_NAMES: Record<ProviderId, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  antigravity: 'Antigravity',
  copilot: 'Copilot',
  opencode: 'OpenCode',
};

export const PROVIDER_COLORS: Record<ProviderId, string> = {
  claude: '#e0805a',
  codex: '#4fa58c',
  antigravity: '#7d9bff',
  copilot: '#8b6fd6',
  opencode: '#c4c8d0',
};

export const USAGE_COLORS: Record<UsageProvider, string> = PROVIDER_COLORS;

export const FAMILY_COLORS: Record<Family, string> = {
  claude: '#e0805a',
  gpt: '#7fd6ba',
  gemini: '#7d9bff',
  other: '#b9b3d6',
};

// First match wins, so the specific lines come before the catch-all of their family.
const VARIANTS: [RegExp, Variant][] = [
  [/fable|mythos/i, { id: 'fable', family: 'claude', accessory: 'wizard_hat', scale: 1.12, tint: { coral: '#e58a8f', coral_dark: '#c96a72' } }],
  [/opus/i, { id: 'opus', family: 'claude', accessory: 'wreath', scale: 1.1, tint: { coral: '#d2683f', coral_dark: '#b0502c' } }],
  [/sonnet/i, { id: 'sonnet', family: 'claude', accessory: 'beret', scale: 1 }],
  [/haiku/i, { id: 'haiku', family: 'claude', accessory: 'sprout', scale: 0.86, tint: { coral: '#f2a887', coral_dark: '#dc8a66' } }],
  [/claude/i, { id: 'claude', family: 'claude', scale: 1 }],
  [/codex/i, { id: 'codex', family: 'gpt', accessory: 'headphones', scale: 1 }],
  // Anchored on a separator: "gemini" itself contains "mini".
  [/(^|[-_. ])(mini|nano)\b/i, { id: 'gpt-mini', family: 'gpt', accessory: 'propeller', scale: 0.86, tint: { mint: '#a5e6d2', mint_dark: '#6fbfa6' } }],
  // Microsoft's own models, served through Copilot; their "flash" is not Gemini's.
  [/^mai[-_]/i, { id: 'mai', family: 'other', scale: 1 }],
  [/gpt|openai|^o\d/i, { id: 'gpt', family: 'gpt', accessory: 'crown', scale: 1.08, tint: { mint: '#63c9a8', mint_dark: '#3f9a7e' } }],
  [/flash|lite/i, { id: 'flash', family: 'gemini', accessory: 'bolt', scale: 0.88, tint: { gem: '#93b6ff' } }],
  [/neon/i, { id: 'neon', family: 'gemini', accessory: 'neon_rings', scale: 1.08, tint: { gem: '#6d7dff' } }],
  [/gemini.*(pro|ultra)/i, { id: 'gemini-pro', family: 'gemini', accessory: 'saturn_ring', scale: 1.08 }],
  [/gemini/i, { id: 'gemini', family: 'gemini', scale: 1 }],
];

function variantOf(model: string | undefined, provider: ProviderId): Variant {
  if (!model) return { id: `plain-${provider}`, family: DEFAULT_FAMILY[provider], scale: 1 };
  return VARIANTS.find(([pattern]) => pattern.test(model))?.[1] ?? { id: 'other', family: 'other', scale: 1 };
}

export function lookOf(agent: AgentState, sessionModel: string | undefined): Look {
  // Hooks rarely report a sub-agent's own model, so it inherits its session's.
  const variant = variantOf(agent.model ?? sessionModel, agent.provider);
  const isSubagent = agent.parentId !== undefined;
  const leader = variantOf(sessionModel, agent.provider).scale;
  return {
    family: variant.family,
    provider: agent.provider,
    variant,
    scale: isSubagent ? Math.min(variant.scale, leader) * SUBAGENT_RATIO : variant.scale,
    isSubagent,
  };
}

export function lookKey(look: Look): string {
  return `${look.variant.id}|${look.provider}|${look.scale}|${look.isSubagent}`;
}

export function shortModel(model: string | undefined): string | undefined {
  return model?.replace(/^(claude|models\/)[-/]?/i, '').slice(0, 24);
}
