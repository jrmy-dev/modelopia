import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, open, readdir, rename, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { UsageEntry, UsageWindow } from '../shared/protocol.ts';

const SLOW_REFRESH_MS = 5 * 60_000;
const CODEX_REFRESH_MS = 60_000;
const CODEX_TAIL_BYTES = 128 * 1024;
const CODEX_RECENT_FILES = 5;
const CODEX_FALLBACK_LABEL = 'Codex';
const CLAUDE_REFRESH_MS = 5 * 60_000;
const STORE_FILE = join(homedir(), '.modelopia', 'usage.json');
// Status lines report several times a second; the store only needs to survive a restart.
const SAVE_EVERY_MS = 5_000;
const LABEL_REFRESH_MS = 5 * 60_000;
// Reports of one window agree on its reset time; consecutive windows are hours apart.
const SAME_WINDOW_MS = 10 * 60_000;

function percent(value: unknown): number | undefined {
  return typeof value === 'number' && value >= 0 && value <= 100 ? Math.round(value) : undefined;
}

function window(label: string, usedPercent: number | undefined, resetsAt: number | undefined, now: number): UsageWindow[] {
  if (usedPercent === undefined) return [];
  // A window whose reset time has passed is full again, whatever the last report said.
  if (resetsAt !== undefined && resetsAt < now) return [{ label, usedPercent: 0 }];
  return [{ label, usedPercent, resetsAt }];
}

/** `agy usage --json`: one quota group per model family, each with a 5-hour and a weekly bucket. */
export function parseAgyUsage(json: unknown, now: number): UsageEntry[] {
  const groups = (json as { command?: { data?: { groups?: unknown[] } } })?.command?.data?.groups;
  if (!Array.isArray(groups)) return [];
  const entries: UsageEntry[] = [];
  for (const raw of groups) {
    const group = raw as { name?: unknown; buckets?: unknown[] };
    if (typeof group.name !== 'string' || !Array.isArray(group.buckets)) continue;
    const bucket = (name: string, label: string) => {
      const found = group.buckets!.find((b) => (b as { window?: unknown }).window === name) as
        | { remaining_fraction?: unknown; reset_time?: unknown }
        | undefined;
      const remaining = found?.remaining_fraction;
      if (typeof remaining !== 'number') return [];
      const resetsAt = typeof found?.reset_time === 'string' ? Date.parse(found.reset_time) : NaN;
      return window(label, percent((1 - remaining) * 100), Number.isNaN(resetsAt) ? undefined : resetsAt, now);
    };
    const windows = [...bucket('5h', '5h'), ...bucket('weekly', '7d')];
    if (windows.length === 0) continue;
    const gemini = /gemini/i.test(group.name);
    entries.push({
      id: `antigravity:${gemini ? 'gemini' : 'third-party'}`,
      // The subscription is Antigravity's; the second group is its separate quota for hosted models.
      label: gemini ? 'Antigravity' : 'Antigravity · other models (Claude, GPT)',
      provider: 'antigravity',
      windows,
      updatedAt: now,
    });
  }
  return entries;
}

/** "…or try again at Jan 6th, 2027 5:56 PM." → epoch ms in local time. */
function codexRetryTime(message: string): number | undefined {
  const text = message.match(/try again at (.+?)\.?$/)?.[1]?.replace(/(\d)(st|nd|rd|th)/, '$1');
  const time = text ? Date.parse(text) : NaN;
  return Number.isNaN(time) ? undefined : time;
}

/**
 * Codex writes plan limits into the `token_count` events of a session rollout. A plan without
 * rolling windows (the free one) only reveals its state when a turn fails on the limit.
 */
export function parseCodexRollout(text: string, now: number): UsageEntry | undefined {
  let entry: UsageEntry | undefined;
  for (const line of text.split('\n')) {
    if (!line.includes('"rate_limits"') && !line.includes('usage_limit_exceeded')) continue;
    let payload: Record<string, unknown> | undefined;
    try {
      payload = (JSON.parse(line) as { payload?: Record<string, unknown> }).payload;
    } catch {
      continue;
    }

    const error = payload?.error as { message?: unknown; codex_error_info?: unknown } | undefined;
    if (error?.codex_error_info === 'usage_limit_exceeded') {
      const resetsAt = typeof error.message === 'string' ? codexRetryTime(error.message) : undefined;
      const windows = window('limit', 100, resetsAt, now);
      const reached = windows[0]?.usedPercent === 100;
      // A blocked turn does not say the plan: keep the name an earlier line gave.
      const label = entry?.label ?? CODEX_FALLBACK_LABEL;
      entry = { id: 'codex', label, provider: 'codex', windows, note: reached ? 'limit reached' : undefined, updatedAt: now };
      continue;
    }

    const limits = payload?.rate_limits as Record<string, unknown> | undefined;
    if (!limits) continue;
    const windows: UsageWindow[] = [];
    for (const key of ['primary', 'secondary']) {
      const w = limits[key] as { used_percent?: unknown; window_minutes?: unknown; resets_at?: unknown } | null;
      if (!w) continue;
      const label = w.window_minutes === 300 ? '5h' : w.window_minutes === 10080 ? '7d' : undefined;
      const resetsAt = typeof w.resets_at === 'number' ? w.resets_at * 1000 : undefined;
      if (label) windows.push(...window(label, percent(w.used_percent), resetsAt, now));
    }
    // A report without windows says nothing new: keep what an earlier line established.
    if (windows.length === 0 && entry) continue;
    const plan = typeof limits.plan_type === 'string' && limits.plan_type ? limits.plan_type : undefined;
    entry = {
      id: 'codex',
      // Codex runs on a ChatGPT subscription, named after its plan: "plus" → ChatGPT Plus.
      label: plan ? `ChatGPT ${plan[0]!.toUpperCase()}${plan.slice(1)}` : CODEX_FALLBACK_LABEL,
      provider: 'codex',
      windows,
      note: windows.length ? undefined : 'no limits reported',
      updatedAt: now,
    };
  }
  return entry;
}

/** Claude Code only reveals plan limits in the JSON it pipes to a status line command. */
export function parseClaudeRateLimits(body: unknown, now: number): UsageEntry | undefined {
  const limits = body as Record<string, { used_percentage?: unknown; resets_at?: unknown } | undefined> | null;
  if (!limits || typeof limits !== 'object') return undefined;
  const read = (key: string, label: string) => {
    const w = limits[key];
    const resetsAt = typeof w?.resets_at === 'number' ? w.resets_at * 1000 : undefined;
    return window(label, percent(w?.used_percentage), resetsAt, now);
  };
  const windows = [...read('five_hour', '5h'), ...read('seven_day', '7d')];
  if (windows.length === 0) return undefined;
  return { id: 'claude', label: 'Claude', provider: 'claude', windows, updatedAt: now };
}

/**
 * Every running Claude Code session reports the shared plan limits, but an idle one keeps
 * repeating the numbers it last saw. Usage never drops within a window, so a lower figure for the
 * same window, or any figure for an older one, is stale and the live window is kept.
 */
export function mergeClaudeWindows(previous: UsageWindow[], next: UsageWindow[], now: number): UsageWindow[] {
  return next.map((incoming) => {
    const known = previous.find((w) => w.label === incoming.label);
    if (known?.resetsAt === undefined || known.resetsAt < now) return incoming;
    // No reset time on a report means its window is over, while the known one is still running.
    if (incoming.resetsAt === undefined) return known;
    const shift = incoming.resetsAt - known.resetsAt;
    if (shift > SAME_WINDOW_MS) return incoming;
    if (shift < -SAME_WINDOW_MS) return known;
    return incoming.usedPercent >= known.usedPercent ? incoming : known;
  });
}

/**
 * Output of `claude -p --output-format stream-json`: one JSON event per line, among them a
 * `rate_limit_event` carrying the plan windows as a 0..1 utilisation.
 */
export function parseClaudeStream(output: string, now: number): UsageEntry | undefined {
  let entry: UsageEntry | undefined;
  for (const line of output.split('\n')) {
    if (!line.includes('"rate_limit_event"')) continue;
    try {
      const windows = (JSON.parse(line) as { rate_limit_info?: { unifiedWindows?: Record<string, { utilization?: unknown; resetsAt?: unknown }> } })
        .rate_limit_info?.unifiedWindows;
      if (!windows) continue;
      const limits: Record<string, { used_percentage?: number; resets_at?: unknown }> = {};
      for (const [name, w] of Object.entries(windows)) {
        limits[name] = { used_percentage: typeof w.utilization === 'number' ? w.utilization * 100 : undefined, resets_at: w.resetsAt };
      }
      entry = parseClaudeRateLimits(limits, now) ?? entry;
    } catch {
      // Not the line we are after.
    }
  }
  return entry;
}

/** `gh api copilot_internal/user`: Copilot counts premium requests per calendar month. */
export function parseCopilotUser(json: unknown, now: number): UsageEntry | undefined {
  const user = json as {
    quota_reset_date_utc?: unknown;
    quota_snapshots?: { premium_interactions?: Record<string, unknown> };
  } | null;
  const premium = user?.quota_snapshots?.premium_interactions;
  if (!premium) return undefined;
  if (premium.unlimited === true) {
    return { id: 'copilot', label: 'GitHub Copilot', provider: 'copilot', windows: [], note: 'unlimited', updatedAt: now };
  }
  const left = percent(premium.percent_remaining);
  if (left === undefined) return undefined;
  const resetsAt = typeof user?.quota_reset_date_utc === 'string' ? Date.parse(user.quota_reset_date_utc) : NaN;
  const count =
    typeof premium.remaining === 'number' && typeof premium.entitlement === 'number'
      ? `${premium.remaining}/${premium.entitlement} premium requests`
      : undefined;
  return {
    id: 'copilot',
    label: 'GitHub Copilot',
    provider: 'copilot',
    windows: window('month', 100 - left, Number.isNaN(resetsAt) ? undefined : resetsAt, now),
    note: count,
    updatedAt: now,
  };
}

/**
 * "Claude Max", from the plan name Claude Code caches in ~/.claude.json. Only that one field is
 * read; the file also holds account details that never leave it.
 */
function claudeLabel(): string {
  try {
    const plan = (JSON.parse(readFileSync(join(homedir(), '.claude.json'), 'utf8')) as { oauthAccount?: { planDisplayName?: unknown } })
      .oauthAccount?.planDisplayName;
    return typeof plan === 'string' && plan ? `Claude ${plan}` : 'Claude';
  } catch {
    return 'Claude';
  }
}

function findAgy(): string {
  const local = process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe');
  return [process.env.AGY_BIN, local].find((p) => p && existsSync(p)) ?? 'agy';
}

function runJson(command: string, args: string[]): Promise<unknown> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { timeout: 30_000, windowsHide: true }, (error, stdout) => {
      if (error) reject(error);
      else {
        try {
          resolve(JSON.parse(stdout));
        } catch (parseError) {
          reject(parseError);
        }
      }
    });
  });
}

async function newestRollouts(dir: string, depth: number): Promise<string[]> {
  // Sessions are filed as sessions/YYYY/MM/DD/rollout-*.jsonl; names sort chronologically.
  const names = (await readdir(dir)).sort().reverse();
  if (depth === 0) return names.filter((n) => n.endsWith('.jsonl')).map((n) => join(dir, n));
  const files: string[] = [];
  for (const name of names) {
    if (files.length >= CODEX_RECENT_FILES) break;
    files.push(...(await newestRollouts(join(dir, name), depth - 1).catch(() => [])));
  }
  return files.slice(0, CODEX_RECENT_FILES);
}

async function tail(path: string): Promise<{ text: string; mtimeMs: number }> {
  const { size, mtimeMs } = await stat(path);
  const length = Math.min(size, CODEX_TAIL_BYTES);
  const file = await open(path, 'r');
  try {
    const { buffer } = await file.read(Buffer.alloc(length), 0, length, size - length);
    return { text: buffer.toString('utf8'), mtimeMs };
  } finally {
    await file.close();
  }
}

export class UsageTracker {
  private entries = new Map<string, UsageEntry>();
  private onChange: (entries: UsageEntry[]) => void;
  private isWatched: () => boolean;
  private storeFile: string;
  private saved = '';
  private saving: Promise<void> = Promise.resolve();
  private saveTimer: NodeJS.Timeout | undefined;
  private label: { value: string; at: number } | undefined;
  private claudeProbeAt = 0;
  private claudeProbing = false;

  constructor(onChange: (entries: UsageEntry[]) => void, isWatched: () => boolean, storeFile = STORE_FILE) {
    this.onChange = onChange;
    this.isWatched = isWatched;
    this.storeFile = storeFile;
    // Claude's limits only arrive while a terminal session is talking, so the last known
    // numbers are kept across restarts rather than shown as missing.
    try {
      for (const entry of JSON.parse(readFileSync(storeFile, 'utf8')) as UsageEntry[]) {
        if (typeof entry?.id !== 'string' || !Array.isArray(entry.windows)) continue;
        // The plan may have been named after these numbers were stored.
        this.entries.set(entry.id, entry.id === 'claude' ? { ...entry, label: claudeLabel() } : entry);
      }
    } catch {
      // First run, or an unreadable file: start empty.
    }
  }

  list(): UsageEntry[] {
    const now = Date.now();
    return [...this.entries.values()].map((entry) => ({
      ...entry,
      // A stored window whose reset time has since passed is full again.
      windows: entry.windows.map((w) => (w.resetsAt !== undefined && w.resetsAt < now ? { label: w.label, usedPercent: 0 } : w)),
    }));
  }

  start(): void {
    // A source that is missing or signed out simply contributes nothing.
    const poll = (task: () => Promise<void>, everyMs: number) => {
      const run = () => void task().catch(() => {});
      run();
      setInterval(run, everyMs);
    };
    poll(async () => this.merge(parseAgyUsage(await runJson(findAgy(), ['usage', '--json']), Date.now())), SLOW_REFRESH_MS);
    poll(async () => {
      const entry = parseCopilotUser(await runJson('gh', ['api', 'copilot_internal/user']), Date.now());
      if (entry) this.merge([entry]);
    }, SLOW_REFRESH_MS);
    poll(() => this.refreshCodex(), CODEX_REFRESH_MS);
    // Opt-in: the probe spends a little of the plan, and the status line already reports for free.
    if (process.env.MODELOPIA_CLAUDE_POLL === 'on') poll(() => this.refreshClaude(), 60_000);
  }

  setClaude(body: unknown): void {
    this.mergeClaude(parseClaudeRateLimits(body, Date.now()));
  }

  private mergeClaude(entry: UsageEntry | undefined): void {
    if (!entry) return;
    const windows = mergeClaudeWindows(this.entries.get('claude')?.windows ?? [], entry.windows, entry.updatedAt);
    this.merge([{ ...entry, windows, label: this.claudeLabel() }]);
  }

  /** ~/.claude.json is large and the plan name rarely changes: it is not parsed on every report. */
  private claudeLabel(): string {
    if (!this.label || Date.now() - this.label.at >= LABEL_REFRESH_MS) this.label = { value: claudeLabel(), at: Date.now() };
    return this.label.value;
  }

  private merge(entries: UsageEntry[]): void {
    let changed = false;
    for (const entry of entries) {
      const previous = this.entries.get(entry.id);
      const same =
        previous &&
        JSON.stringify({ ...previous, updatedAt: 0 }) === JSON.stringify({ ...entry, updatedAt: 0 });
      this.entries.set(entry.id, entry);
      changed ||= !same;
    }
    if (changed) this.onChange(this.list());
    this.scheduleSave();
  }

  /**
   * Writes the store at most every few seconds, one write at a time, through a temporary file:
   * overlapping or interrupted writes would leave broken JSON, and the stored numbers would be lost.
   */
  private scheduleSave(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined;
      this.saving = this.saving.then(() => this.save()).catch(() => {});
    }, SAVE_EVERY_MS);
    this.saveTimer.unref();
  }

  private async save(): Promise<void> {
    const json = JSON.stringify([...this.entries.values()], null, 2);
    if (json === this.saved) return;
    const temp = `${this.storeFile}.tmp`;
    await mkdir(dirname(this.storeFile), { recursive: true });
    await writeFile(temp, json);
    await rename(temp, this.storeFile);
    this.saved = json;
  }

  /**
   * Claude Code reveals its limits to a terminal status line, which the desktop app never runs.
   * So when nobody else has reported lately, a one-word request to the smallest model is made
   * just to read the limits that come back with it: about a thousand tokens, no hooks, no history.
   * It only happens while a Modelopia page is open.
   */
  private async refreshClaude(): Promise<void> {
    const known = this.entries.get('claude');
    // Throttled on the last attempt too: a probe that fails or reads nothing must not respawn every minute.
    if (
      !this.isWatched() ||
      this.claudeProbing ||
      Date.now() - this.claudeProbeAt < CLAUDE_REFRESH_MS ||
      (known && Date.now() - known.updatedAt < CLAUDE_REFRESH_MS)
    ) {
      return;
    }
    this.claudeProbeAt = Date.now();
    this.claudeProbing = true;
    try {
      const output = await new Promise<string>((resolve, reject) => {
        const child = execFile(
          'claude',
          ['-p', 'ok', '--model', 'haiku', '--output-format', 'stream-json', '--verbose', '--no-session-persistence',
            '--setting-sources', '', '--strict-mcp-config', '--disable-slash-commands', '--tools', '',
            '--system-prompt', 'Reply with the single word ok.'],
          { timeout: 60_000, windowsHide: true, cwd: tmpdir(), maxBuffer: 4 * 1024 * 1024 },
          (error, stdout) => (error ? reject(error) : resolve(stdout)),
        );
        child.stdin?.end();
      });
      this.mergeClaude(parseClaudeStream(output, Date.now()));
    } finally {
      this.claudeProbing = false;
    }
  }

  private async refreshCodex(): Promise<void> {
    let entry: UsageEntry | undefined;
    const home = process.env.CODEX_HOME || join(homedir(), '.codex');
    for (const file of await newestRollouts(join(home, 'sessions'), 3)) {
      const { text, mtimeMs } = await tail(file);
      // Dated by the rollout's last write, so numbers from an old session do not pass for fresh ones.
      const found = parseCodexRollout(text, mtimeMs);
      if (!found) continue;
      entry ??= found;
      // Sessions blocked on the limit do not name the plan: an older session still does.
      if (found.label !== CODEX_FALLBACK_LABEL) {
        entry = { ...entry, label: found.label };
        break;
      }
    }
    if (entry) this.merge([entry]);
  }
}
