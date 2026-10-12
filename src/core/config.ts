import { Rule, TierConfig, LadderConfig } from './types';

export const DEFAULT_RULES: Rule[] = [
  {
    when: { requestType: ['fix'], quickFixAvailable: true },
    tier: 'builtin',
    reason: 'a built-in quick fix exists',
  },
  {
    when: { exceedsContextOf: 'free' },
    addScore: 10,
    reason: 'context is too large for the free tier',
  },
  {
    when: { keywordsAny: ['architecture', 'race condition', 'concurrency', 'deadlock', 'across files', 'multi-file', 'security', 'thread-safe'] },
    addScore: 6,
    reason: 'request mentions a hard topic',
  },
  {
    when: { gt: { crossFileRefs: 5 } },
    addScore: 3,
    reason: 'symbol is used in many other files',
  },
  {
    when: { gt: { snippetLines: 150 } },
    addScore: 3,
    reason: 'large amount of code',
  },
  {
    when: { gt: { diagnosticCount: 5 } },
    addScore: 2,
    reason: 'many errors at once',
  },
  {
    when: { gt: { pastEscalations: 1 } },
    addScore: 6,
    reason: 'similar requests escalated before',
  },
  {
    when: { keywordsAny: ['simple', 'boilerplate', 'small', 'quick', 'trivial'] },
    addScore: -2,
    reason: 'request says it is simple',
  },
];

export const DEFAULT_THRESHOLDS: Record<string, number> = { free: 0, frontier: 6 };

export interface DetectedTools {
  ollama?: { models: string[] };
  claudeCli?: boolean;
  /** Where the claude command was found, if not simply "claude" on the PATH. */
  claudePath?: string;
  /** Key names that have a value somewhere (secret storage, keys.env, environment). */
  keys: string[];
}

const PREFERRED_OLLAMA = ['qwen2.5-coder', 'deepseek-coder', 'codellama', 'qwen3', 'llama3'];

function pickOllamaModel(models: string[]): string {
  for (const pref of PREFERRED_OLLAMA) {
    const hit = models.find((m) => m.startsWith(pref));
    if (hit) return hit;
  }
  return models[0] ?? 'qwen2.5-coder:7b';
}

/** Build a starting config from whatever is installed, so most users only confirm it. */
export function configFromDetected(d: DetectedTools): LadderConfig {
  const tiers: TierConfig[] = [{ name: 'builtin', provider: 'builtin' }];

  if (d.ollama) {
    tiers.push({
      name: 'free',
      provider: 'openai-compatible',
      baseUrl: 'http://localhost:11434/v1',
      model: pickOllamaModel(d.ollama.models),
      maxContextTokens: 6000,
    });
  } else {
    tiers.push({
      name: 'free',
      provider: 'openai-compatible',
      baseUrl: 'https://api.groq.com/openai/v1',
      model: 'llama-3.3-70b-versatile',
      key: 'GROQ_API_KEY',
      maxContextTokens: 12000,
    });
  }

  if (d.claudeCli) {
    tiers.push({ name: 'frontier', provider: 'claude-cli', paid: true, ...(d.claudePath ? { command: d.claudePath } : {}) });
  } else {
    tiers.push({
      name: 'frontier',
      provider: 'anthropic',
      model: 'claude-sonnet-5-5',
      key: 'ANTHROPIC_API_KEY',
      paid: true,
    });
  }

  return { tiers, thresholds: { ...DEFAULT_THRESHOLDS }, rules: DEFAULT_RULES, maxAttempts: 3 };
}

/** What gets written to .verity.json: the user-facing parts only (rules stay at their defaults unless overridden). */
export function toFileConfig(c: LadderConfig): Record<string, unknown> {
  return {
    tiers: c.tiers,
    thresholds: c.thresholds,
    maxAttempts: c.maxAttempts,
    testCommand: c.testCommand ?? '',
  };
}

export interface ParseResult {
  config: LadderConfig;
  errors: string[];
}

const PROVIDERS = ['builtin', 'openai-compatible', 'anthropic', 'claude-cli'];

/** Merge a user's .verity.json over defaults and report problems in plain words. */
export function parseConfig(raw: unknown, fallback: LadderConfig): ParseResult {
  const errors: string[] = [];
  if (raw === null || typeof raw !== 'object') {
    return { config: fallback, errors: ['.verity.json must be a JSON object'] };
  }
  const obj = raw as Record<string, unknown>;
  const config: LadderConfig = { ...fallback, thresholds: { ...fallback.thresholds } };

  if (obj.tiers !== undefined) {
    if (!Array.isArray(obj.tiers) || obj.tiers.length === 0) {
      errors.push('"tiers" must be a non-empty array');
    } else {
      const tiers: TierConfig[] = [];
      const seen = new Set<string>();
      obj.tiers.forEach((t: any, i: number) => {
        if (!t || typeof t.name !== 'string') return errors.push(`tier ${i + 1} needs a "name"`);
        if (seen.has(t.name)) return errors.push(`tier name "${t.name}" is used twice`);
        if (!PROVIDERS.includes(t.provider)) return errors.push(`tier "${t.name}": provider must be one of ${PROVIDERS.join(', ')}`);
        if (t.provider === 'openai-compatible' && (!t.baseUrl || !t.model)) return errors.push(`tier "${t.name}": needs "baseUrl" and "model"`);
        if (t.provider === 'anthropic' && !t.model) return errors.push(`tier "${t.name}": needs "model"`);
        if (typeof t.key === 'string' && /^(sk-|gsk_|AIza)/.test(t.key)) {
          return errors.push(`tier "${t.name}": "key" looks like a real key. Put the key NAME here and store the value with "Verity Ladder: Set API key"`);
        }
        seen.add(t.name);
        if (t.enabled === false) return; // switched off: kept in the file, skipped for routing
        tiers.push(t as TierConfig);
      });
      if (tiers.length) config.tiers = tiers;
      else if (!errors.length) errors.push('every tier has "enabled": false; turn at least one on');
    }
  }
  // Thresholds in the file replace the defaults entirely, so a default for a tier you do not want as a start cannot leak in.
  if (obj.thresholds && typeof obj.thresholds === 'object') config.thresholds = { ...(obj.thresholds as Record<string, number>) };
  if (Array.isArray(obj.rules)) config.rules = obj.rules as Rule[];
  if (Array.isArray(obj.extraRules)) config.rules = [...config.rules, ...(obj.extraRules as Rule[])];
  if (typeof obj.maxTier === 'string') config.maxTier = obj.maxTier;
  if (typeof obj.testCommand === 'string' && obj.testCommand.trim()) config.testCommand = obj.testCommand;
  else if (obj.testCommand && typeof obj.testCommand === 'object') config.testCommand = obj.testCommand as Record<string, string>;
  if (typeof obj.maxAttempts === 'number') config.maxAttempts = obj.maxAttempts;
  if (typeof obj.manager === 'string') {
    if (config.tiers.some((t) => t.name === obj.manager)) config.manager = obj.manager;
    else errors.push(`"manager" is "${obj.manager}", which is not a tier name (or the tier is switched off)`);
  }
  if (typeof obj.maxPaidOutputTokens === 'number') config.maxPaidOutputTokens = obj.maxPaidOutputTokens;
  if (typeof obj.workersCanUsePaid === 'boolean') config.workersCanUsePaid = obj.workersCanUsePaid;
  if (typeof obj.sameTierRetries === 'number') config.sameTierRetries = Math.max(0, Math.min(3, obj.sameTierRetries));
  // Project choices: models switched off here, and "no paid models in this project".
  if (Array.isArray(obj.skipTiers)) config.skipTiers = obj.skipTiers.filter((x): x is string => typeof x === 'string');
  if (typeof obj.allowPaid === 'boolean') config.allowPaid = obj.allowPaid;
  config.tiers = projectTiers(config, errors);
  return { config, errors };
}

/** The tiers left after this project's choices; never fewer than one model tier. */
export function projectTiers(config: LadderConfig, errors: string[] = []): TierConfig[] {
  const skip = new Set(config.skipTiers ?? []);
  const kept = config.tiers.filter((t) => t.provider === 'builtin' || (!skip.has(t.name) && (config.allowPaid !== false || !t.paid)));
  if (!kept.some((t) => t.provider !== 'builtin')) {
    errors.push('the project settings switch off every model, so all of them are used');
    return config.tiers;
  }
  return kept;
}

const LANGUAGE_FAMILY: Record<string, string> = {
  typescriptreact: 'typescript',
  javascriptreact: 'javascript',
};

/** The test command for a language, or undefined if the user configured none for it. */
export function testCommandFor(config: LadderConfig, languageId: string): string | undefined {
  const tc = config.testCommand;
  if (!tc) return undefined;
  if (typeof tc === 'string') return tc;
  const family = LANGUAGE_FAMILY[languageId] ?? languageId;
  return tc[languageId] ?? tc[family] ?? (family === 'typescript' ? tc.javascript : family === 'javascript' ? tc.typescript : undefined);
}

/** Parse a KEY=value file (~/.verity/keys.env). Ignores comments and blank lines. */
export function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}
