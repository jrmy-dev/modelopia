import antigravity from '@lobehub/icons-static-svg/icons/antigravity-color.svg';
import claude from '@lobehub/icons-static-svg/icons/claude-color.svg';
import claudeCode from '@lobehub/icons-static-svg/icons/claudecode-color.svg';
import codexCli from '@lobehub/icons-static-svg/icons/codex-color.svg';
import copilotMark from '@lobehub/icons-static-svg/icons/githubcopilot.svg?raw';
import openaiMark from '@lobehub/icons-static-svg/icons/openai.svg?raw';
import opencodeMark from '@lobehub/icons-static-svg/icons/opencode.svg?raw';
import type { ProviderId, UsageProvider } from '../../shared/protocol.ts';
import { PROVIDER_COLORS } from './look.ts';

// These marks only come in black, which vanishes on the night sky: they wear their provider's colour.
const tinted = (svg: string, color: string) =>
  `data:image/svg+xml,${encodeURIComponent(svg.replace('fill="currentColor"', `fill="${color}"`))}`;
// A ChatGPT plan is shown under OpenAI's mark, the one people recognise.
const codex = tinted(openaiMark, PROVIDER_COLORS.codex);
const copilot = tinted(copilotMark, PROVIDER_COLORS.copilot);
// OpenCode's mark is a hollow frame that reads as an empty box at chip size: its inside is shaded.
const opencode = tinted(
  opencodeMark.replace('</svg>', '<path d="M8 6h8v12H8z" fill-opacity="0.45"/></svg>'),
  PROVIDER_COLORS.opencode,
);

// The providers' own marks, from the MIT-licensed lobe-icons set; they remain their owners' trademarks.
const CLI_LOGOS: Record<ProviderId, string> = { claude: claudeCode, codex: codexCli, antigravity, copilot, opencode };
const PLAN_LOGOS: Record<UsageProvider, string> = { claude, codex, antigravity, copilot, opencode };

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
