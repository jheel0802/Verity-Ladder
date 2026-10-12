// Shared types for the Verity Ladder core. Nothing in src/core imports vscode,
// so the same engine can back the extension, an MCP server or a CLI script.

export type RequestType = 'fix' | 'function' | 'tests' | 'feature' | 'docs';

export const REQUEST_TYPES: RequestType[] = ['fix', 'function', 'tests', 'feature', 'docs'];

/** Everything the router knows about a request. All of it comes from the editor, never from a model. */
export interface Signals {
  requestType: RequestType;
  prompt: string;
  /** A quick fix from VS Code or a linter exists for the target diagnostic. */
  quickFixAvailable: boolean;
  /** Number of error-level diagnostics being targeted. */
  diagnosticCount: number;
  /** Lines in the code we would send to a model. */
  snippetLines: number;
  /** References to the target symbol from other files. */
  crossFileRefs: number;
  /** Estimated tokens of the context we would send. */
  contextTokens: number;
  /** How often requests like this one escalated before (from local history). */
  pastEscalations: number;
}

export type NumericSignal = 'diagnosticCount' | 'snippetLines' | 'crossFileRefs' | 'contextTokens' | 'pastEscalations';

export type ProviderKind = 'builtin' | 'openai-compatible' | 'anthropic' | 'claude-cli';

export interface TierConfig {
  /** Unique name, e.g. "builtin", "free", "frontier". Order in the config = escalation order. */
  name: string;
  provider: ProviderKind;
  model?: string;
  baseUrl?: string;
  /** NAME of the key (e.g. "GROQ_API_KEY"). The value lives in secret storage or ~/.verity/keys.env, never in the config. */
  key?: string;
  /** Largest context this tier should receive. */
  maxContextTokens?: number;
  /** Longest answer to ask for. Groq defaults to a short limit, so it gets 16384 unless set; others use the provider default. */
  maxOutputTokens?: number;
  /** Frontier tiers count as "paid" in the savings counter. */
  paid?: boolean;
  /** Give up on this tier after this long (default 120000 ms). Small local models on a laptop can be slow. */
  timeoutMs?: number;
  /** claude-cli only: full path to the claude command, when it is not on VS Code's PATH. */
  command?: string;
  /** claude-cli only: extra CLI arguments. */
  args?: string[];
  /** claude-cli only: continue the most recent Claude Code session instead of starting fresh. */
  continueSession?: boolean;
  /** false = keep the tier in the file but never use it (e.g. a local model on a small laptop). Default true. */
  enabled?: boolean;
  /** Optional price in US dollars per million tokens, used to show cost in the report: { "input": 1.25, "output": 10 }. */
  price?: { input: number; output: number };
  /** What the model was rated able to do (set from ~/.verity/tools.json, or by hand). Unrated tiers are always tried. */
  level?: 'none' | 'fix' | 'function' | 'feature';
}

export interface Condition {
  requestType?: RequestType[];
  quickFixAvailable?: boolean;
  keywordsAny?: string[];
  gt?: Partial<Record<NumericSignal, number>>;
  lt?: Partial<Record<NumericSignal, number>>;
  /** Context is larger than the named tier's maxContextTokens. */
  exceedsContextOf?: string;
}

export interface Rule {
  when: Condition;
  /** Force this starting tier (first matching forcing rule wins). */
  tier?: string;
  addScore?: number;
  reason: string;
}

export interface LadderConfig {
  tiers: TierConfig[];
  /** Highest tier the ladder may reach. Defaults to the last tier. */
  maxTier?: string;
  /** Minimum score for each model tier. The highest tier whose threshold is met becomes the start. */
  thresholds: Record<string, number>;
  rules: Rule[];
  /**
   * Command that runs tests. ${file} is replaced with the test file path.
   * A string applies to every language; an object picks by language: { "python": "...", "javascript": "..." }.
   */
  testCommand?: string | Record<string, string>;
  /** Escalations allowed before stopping and reporting to the user. */
  maxAttempts?: number;
  /** Tier that writes plans and tests for "Build feature". Default: the highest paid tier that can run. */
  manager?: string;
  /** Extra tries a tier gets, with the exact failure, before escalating (function and feature requests). Default 1. Paid tiers never retry in Build feature. */
  sameTierRetries?: number;
  /** Build feature: most paid output tokens one run may spend before paid calls are refused. Default 10000. */
  maxPaidOutputTokens?: number;
  /** Build feature: let the worker approaches climb to paid tiers when free ones fail. Default false. */
  workersCanUsePaid?: boolean;
  /** Tier names this project does not use (set in Project settings). */
  skipTiers?: string[];
  /** false: never use paid tiers in this project. Default true. */
  allowPaid?: boolean;
}

export interface Decision {
  requestType: RequestType;
  startTier: string;
  /** Tiers to try, in order, from start to max. */
  ladder: string[];
  score: number;
  reasons: string[];
}

export interface CheckResult {
  ok: boolean;
  detail: string;
}

export interface AttemptRecord {
  tier: string;
  produced: boolean;
  ok: boolean;
  detail: string;
  ms: number;
  tokensIn?: number;
  tokensOut?: number;
  /** Model that produced this attempt. */
  model?: string;
  added?: number;
  removed?: number;
  flag?: string;
}

export interface CompletionRequest {
  system: string;
  user: string;
}

export interface CompletionResult {
  text: string;
  /** The model that actually answered (may differ from the config if it was auto-picked). */
  model?: string;
  /** Plain-language note to show the user, e.g. a model substitution. */
  note?: string;
  tokensIn?: number;
  tokensOut?: number;
  /** True when the provider reported no usage and the counts are estimates (about 4 characters per token). */
  estimated?: boolean;
  /** The answer stopped at the output limit, so it is incomplete. */
  truncated?: boolean;
}
