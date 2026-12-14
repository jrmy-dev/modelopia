import antigravity from '@lobehub/icons-static-svg/icons/antigravity-color.svg';
import claude from '@lobehub/icons-static-svg/icons/claude-color.svg';
import claudeCode from '@lobehub/icons-static-svg/icons/claudecode-color.svg';
// Codex is shown under its maker's mark, the one people recognise from ChatGPT.
import codex from '@lobehub/icons-static-svg/icons/openai.svg';
import copilot from '@lobehub/icons-static-svg/icons/githubcopilot.svg';
import type { ProviderId, UsageProvider } from '../../shared/protocol.ts';

// The providers' own marks, from the MIT-licensed lobe-icons set; they remain their owners' trademarks.
const CLI_LOGOS: Record<ProviderId, string> = { claude: claudeCode, codex, antigravity, copilot };
const PLAN_LOGOS: Record<UsageProvider, string> = { claude, codex, antigravity, copilot };

function logo(url: string, name: string): HTMLImageElement {
  const image = document.createElement('img');
  image.className = 'logo';
  image.src = url;
  image.alt = name;
  image.title = name;
  return image;
}

/** Mark of the CLI running a session. */
export function cliLogo(provider: ProviderId, name: string): HTMLImageElement {
  return logo(CLI_LOGOS[provider], name);
}

/** Mark of the subscription a quota belongs to. */
export function planLogo(provider: UsageProvider, name: string): HTMLImageElement {
  return logo(PLAN_LOGOS[provider], name);
}
