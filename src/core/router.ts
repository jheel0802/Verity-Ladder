import { Condition, Decision, NumericSignal, Rule, Signals, LadderConfig, TierConfig } from './types';
import { LEVEL_NEEDED, LEVEL_RANK, LEVEL_TEXT } from './tools';

function keywordHit(prompt: string, words: string[]): string | undefined {
  const p = prompt.toLowerCase();
  return words.find((w) => p.includes(w.toLowerCase()));
}

function matches(cond: Condition, s: Signals, config: LadderConfig): boolean {
  if (cond.requestType && !cond.requestType.includes(s.requestType)) return false;
  if (cond.quickFixAvailable !== undefined && cond.quickFixAvailable !== s.quickFixAvailable) return false;
  if (cond.keywordsAny && !keywordHit(s.prompt, cond.keywordsAny)) return false;
  if (cond.gt) {
    for (const [k, v] of Object.entries(cond.gt)) {
      if (!(s[k as NumericSignal] > (v as number))) return false;
    }
  }
  if (cond.lt) {
    for (const [k, v] of Object.entries(cond.lt)) {
      if (!(s[k as NumericSignal] < (v as number))) return false;
    }
  }
  if (cond.exceedsContextOf) {
    const tier = config.tiers.find((t) => t.name === cond.exceedsContextOf);
    if (!tier?.maxContextTokens || s.contextTokens <= tier.maxContextTokens) return false;
  }
  return true;
}

/** Can this tier take a request of this size? A tier without a limit takes any size. */
export function fitsContext(tier: Pick<TierConfig, 'maxContextTokens'>, tokens: number): boolean {
  return !tier.maxContextTokens || tokens <= tier.maxContextTokens;
}

/**
 * Deterministic routing: the same signals and config always give the same decision.
 * Forcing rules (with `tier`) pick the start directly; otherwise scores add up and
 * the highest model tier whose threshold is met becomes the start.
 */
export function route(signals: Signals, config: LadderConfig): Decision {
  const names = config.tiers.map((t) => t.name);
  const maxName = config.maxTier && names.includes(config.maxTier) ? config.maxTier : names[names.length - 1];
  const maxIdx = names.indexOf(maxName);

  let score = 0;
  const reasons: string[] = [];
  let forced: string | undefined;

  for (const rule of config.rules as Rule[]) {
    if (!matches(rule.when, signals, config)) continue;
    if (rule.tier && names.includes(rule.tier)) {
      if (!forced) {
        forced = rule.tier;
        reasons.push(rule.reason);
      }
      continue;
    }
    if (rule.addScore) {
      score += rule.addScore;
      reasons.push(`${rule.reason} (${rule.addScore > 0 ? '+' : ''}${rule.addScore})`);
    }
  }

  let start: string;
  if (forced) {
    start = forced;
  } else {
    // Model tiers only: the builtin tier is reached through a forcing rule, never by score.
    const modelTiers = config.tiers.filter((t) => t.provider !== 'builtin');
    start = modelTiers[0]?.name ?? names[0];
    for (const t of modelTiers) {
      const threshold = config.thresholds[t.name];
      if (threshold !== undefined && score >= threshold) start = t.name;
    }
  }

  let startIdx = names.indexOf(start);
  if (startIdx > maxIdx) {
    startIdx = maxIdx;
    reasons.push(`capped at max tier "${maxName}"`);
  }
  let ladder = names.slice(startIdx, maxIdx + 1);
  // Skip models rated below what this kind of request needs (e.g. a 3b model for a whole feature),
  // unless that would leave no model at all.
  const need = LEVEL_RANK[LEVEL_NEEDED[signals.requestType]];
  const tooWeak = (n: string) => {
    const t = config.tiers.find((x) => x.name === n)!;
    return t.provider !== 'builtin' && !!t.level && LEVEL_RANK[t.level] < need;
  };
  const kept = ladder.filter((n) => !tooWeak(n));
  if (kept.some((n) => config.tiers.find((x) => x.name === n)!.provider !== 'builtin') && kept.length < ladder.length) {
    const skipped = ladder.filter(tooWeak);
    reasons.push(`skipped ${skipped.map((n) => `${n} (rated: ${LEVEL_TEXT[config.tiers.find((x) => x.name === n)!.level!]})`).join(', ')}`);
    ladder = kept;
  }
  // Skip models the request does not fit into; the next one up may still be free.
  const tierNamed = (n: string) => config.tiers.find((x) => x.name === n)!;
  const isModel = (n: string) => tierNamed(n).provider !== 'builtin';
  const tooSmall = ladder.filter((n) => isModel(n) && !fitsContext(tierNamed(n), signals.contextTokens));
  if (tooSmall.length) {
    const fitting = ladder.filter((n) => !tooSmall.includes(n));
    if (fitting.some(isModel)) {
      reasons.push(`skipped ${tooSmall.map((n) => `${n} (limit ${tierNamed(n).maxContextTokens} tokens)`).join(', ')}: the request is too large`);
      ladder = fitting;
    } else {
      reasons.push("the request is larger than every model's limit");
    }
  }
  if (reasons.length === 0) reasons.push('default starting tier');

  return { requestType: signals.requestType, startTier: ladder[0], ladder, score, reasons };
}

/** One line a person can read: "free: single function, ~400 tokens". */
export function explain(d: Decision, signals: Signals): string {
  return `Starting at **${d.startTier}** (${d.requestType}, ~${signals.contextTokens} tokens): ${d.reasons.join('; ')}.`;
}
