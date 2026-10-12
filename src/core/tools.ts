// What the person has on this computer (local models, keys, other AI tools) and how capable each model is.
// Saved once per computer in ~/.verity/tools.json, shared by every project. Key VALUES are never saved here.
import { DEFAULT_RULES } from './config';
import { RequestType, TierConfig, LadderConfig } from './types';

/** What a model has shown it can do, from the rating tasks: small fixes < functions < whole features. */
export type Level = 'none' | 'fix' | 'function' | 'feature';
export const LEVEL_RANK: Record<Level, number> = { none: 0, fix: 1, function: 2, feature: 3 };
export const LEVEL_TEXT: Record<Level, string> = {
  none: 'not good enough for any task',
  fix: 'small fixes only',
  function: 'fixes and single functions',
  feature: 'fixes, functions and whole features',
};

/** The least a model must be rated for each kind of request. */
export const LEVEL_NEEDED: Record<RequestType, Level> = { fix: 'fix', function: 'function', tests: 'function', feature: 'feature', docs: 'function' };

export interface CatalogEntry {
  id: string;
  name: string;
  /** Free to use (a free tier with rate limits) or paid per token. */
  free: boolean;
  key: string;
  baseUrl?: string;
  provider: TierConfig['provider'];
  /** "auto" lets the extension pick the best coding model the account can use; ":free" limits that to free models. */
  model: string;
  signupUrl: string;
  /** One short line for the setup list. */
  blurb: string;
  timeoutMs?: number;
}

/**
 * Cloud providers the setup offers, cheapest first. Free tiers and model names change often, so models are
 * picked from the provider's own list at run time where possible ("auto").
 */
export const CATALOG: CatalogEntry[] = [
  { id: 'groq', name: 'Groq', free: true, key: 'GROQ_API_KEY', provider: 'openai-compatible', baseUrl: 'https://api.groq.com/openai/v1', model: 'openai/gpt-oss-120b', signupUrl: 'https://console.groq.com/keys', blurb: 'free, fast; gpt-oss-120b built features in our tests', timeoutMs: 120_000 },
  { id: 'cerebras', name: 'Cerebras', free: true, key: 'CEREBRAS_API_KEY', provider: 'openai-compatible', baseUrl: 'https://api.cerebras.ai/v1', model: 'auto', signupUrl: 'https://cloud.cerebras.ai', blurb: 'free tier, very fast', timeoutMs: 120_000 },
  { id: 'gemini', name: 'Google Gemini', free: true, key: 'GEMINI_API_KEY', provider: 'openai-compatible', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'auto', signupUrl: 'https://aistudio.google.com/apikey', blurb: 'free tier, sometimes busy', timeoutMs: 180_000 },
  { id: 'mistral', name: 'Mistral', free: true, key: 'MISTRAL_API_KEY', provider: 'openai-compatible', baseUrl: 'https://api.mistral.ai/v1', model: 'auto', signupUrl: 'https://console.mistral.ai/api-keys', blurb: 'free experiment plan', timeoutMs: 120_000 },
  { id: 'openrouter', name: 'OpenRouter (free models)', free: true, key: 'OPENROUTER_API_KEY', provider: 'openai-compatible', baseUrl: 'https://openrouter.ai/api/v1', model: 'auto:free', signupUrl: 'https://openrouter.ai/keys', blurb: 'only its free models are used', timeoutMs: 180_000 },
  { id: 'openai', name: 'OpenAI', free: false, key: 'OPENAI_API_KEY', provider: 'openai-compatible', baseUrl: 'https://api.openai.com/v1', model: 'auto', signupUrl: 'https://platform.openai.com/api-keys', blurb: 'paid per token', timeoutMs: 180_000 },
  { id: 'anthropic', name: 'Anthropic (Claude API)', free: false, key: 'ANTHROPIC_API_KEY', provider: 'anthropic', model: 'claude-sonnet-5-5', signupUrl: 'https://console.anthropic.com/settings/keys', blurb: 'paid per token', timeoutMs: 180_000 },
];

export interface ToolProfile {
  detectedAt?: string;
  ollama?: { running: boolean; models: string[]; chosen?: string };
  claudeCli?: { found: boolean; path?: string };
  /** Copilot is noted, not used: it needs a subscription, and Verity Ladder must work without it. */
  copilot?: boolean;
  /** Catalog ids that have a key somewhere (secret storage, ~/.verity/keys.env or the environment). */
  keys: string[];
  /** Catalog ids the person switched off in setup. */
  off?: string[];
  /** Ratings by modelKey(). */
  ratings: Record<string, Rating>;
}

export interface Rating {
  level: Level;
  /** The model that actually answered (for "auto" tiers). */
  model?: string;
  ratedAt: string;
  seconds: number;
  /** Per task: passed or why not. */
  results: { task: string; level: Level; ok: boolean; detail: string }[];
  /** Paid models are not rated (it would cost money): their level is assumed. */
  assumed?: boolean;
}

export const emptyProfile = (): ToolProfile => ({ keys: [], ratings: {} });

/** Stable id for a model setting: where it runs plus the configured model ("auto" included). */
export function modelKey(t: Pick<TierConfig, 'provider' | 'baseUrl' | 'model' | 'command'>): string {
  if (t.provider === 'claude-cli') return 'claude-cli';
  return `${(t.baseUrl ?? t.provider).replace(/\/+$/, '')}|${t.model ?? ''}`;
}

const PREFERRED_OLLAMA = ['qwen2.5-coder', 'qwen3-coder', 'deepseek-coder', 'codellama', 'qwen3', 'llama3'];

export function pickOllama(models: string[]): string | undefined {
  for (const pref of PREFERRED_OLLAMA) {
    const hits = models.filter((m) => m.startsWith(pref));
    // Larger variants first when several are pulled (e.g. 7b over 3b).
    const size = (m: string) => Number(m.match(/:(\d+(?:\.\d+)?)b/)?.[1] ?? 0);
    if (hits.length) return hits.sort((a, b) => size(b) - size(a))[0];
  }
  return models[0];
}

/** Tiers from the profile: quick fixes, then local, then free cloud, then paid. */
export function tiersFromProfile(p: ToolProfile): TierConfig[] {
  const off = new Set(p.off ?? []);
  const tiers: TierConfig[] = [{ name: 'builtin', provider: 'builtin' }];
  const local = p.ollama?.running ? (p.ollama.chosen ?? pickOllama(p.ollama.models)) : undefined;
  if (local && !off.has('ollama')) {
    tiers.push({ name: 'local', provider: 'openai-compatible', baseUrl: 'http://localhost:11434/v1', model: local, maxContextTokens: 6000, timeoutMs: 180_000 });
  }
  for (const c of CATALOG.filter((x) => x.free)) {
    if (!p.keys.includes(c.id) || off.has(c.id)) continue;
    tiers.push({ name: c.id, provider: c.provider, baseUrl: c.baseUrl, model: c.model, key: c.key, timeoutMs: c.timeoutMs });
  }
  for (const c of CATALOG.filter((x) => !x.free)) {
    if (!p.keys.includes(c.id) || off.has(c.id)) continue;
    tiers.push({ name: c.id, provider: c.provider, baseUrl: c.baseUrl, model: c.model, key: c.key, paid: true, timeoutMs: c.timeoutMs });
  }
  if (p.claudeCli?.found && !off.has('claude-cli')) {
    tiers.push({ name: 'claude-code', provider: 'claude-cli', paid: true, ...(p.claudeCli.path ? { command: p.claudeCli.path } : {}) });
  }
  return withLevels(tiers, p);
}

/** Copy each tier's rating onto it. Paid tiers count as capable of everything (they are not rated, to save money). */
export function withLevels(tiers: TierConfig[], p: ToolProfile): TierConfig[] {
  return tiers.map((t) => {
    if (t.provider === 'builtin' || t.level) return t;
    const r = p.ratings[modelKey(t)];
    if (r) return { ...t, level: r.level };
    return t.paid ? { ...t, level: 'feature' as Level } : t;
  });
}

/** A config built only from the profile, for projects without a .verity.json. */
export function configFromProfile(p: ToolProfile): LadderConfig {
  const tiers = tiersFromProfile(p);
  const models = tiers.filter((t) => t.provider !== 'builtin');
  const thresholds: Record<string, number> = {};
  if (models[0]) thresholds[models[0].name] = 0;
  const firstPaid = models.find((t) => t.paid);
  if (firstPaid && firstPaid !== models[0]) thresholds[firstPaid.name] = 6;
  return { tiers, thresholds, rules: DEFAULT_RULES, maxAttempts: 4, sameTierRetries: 1 };
}

/** Plain lines for the setup summary: what will be used for each kind of request. */
export function routeSummary(tiers: TierConfig[]): { type: string; first?: string }[] {
  const out: { type: string; first?: string }[] = [];
  const label: Record<RequestType, string> = { fix: 'Fix bug', function: 'Write a function', tests: 'Make test cases', feature: 'Build a feature', docs: 'Write docs' };
  for (const type of ['fix', 'function', 'tests', 'feature', 'docs'] as RequestType[]) {
    const need = LEVEL_RANK[LEVEL_NEEDED[type]];
    const first = tiers.find((t) => t.provider !== 'builtin' && (!t.level || LEVEL_RANK[t.level] >= need));
    out.push({ type: label[type], first: first?.name });
  }
  return out;
}
