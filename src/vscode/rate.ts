import { checkRatingAnswer, extractCode, Level, LEVEL_RANK, providerFor, Rating, RATING_TASKS, ratingPrompt, TierConfig } from '../core';

/**
 * Rate one model: the fix task, then the function task, then the feature task, stopping at the first
 * it cannot do. Each task gets one retry with the failed cases, as a real run would give it.
 */
export async function rateTier(
  tier: TierConfig,
  resolveKey: (n: string) => Promise<string | undefined>,
  cwd: string,
  onProgress: (msg: string) => void,
  isCancelled: () => boolean,
): Promise<Rating> {
  const t0 = Date.now();
  const provider = await providerFor(tier, resolveKey, cwd);
  const results: Rating['results'] = [];
  let level: Level = 'none';
  let model: string | undefined;
  for (const task of RATING_TASKS) {
    if (isCancelled()) break;
    let passed = false;
    let failures: string | undefined;
    for (let attempt = 0; attempt < 2 && !passed; attempt++) {
      onProgress(`${tier.name}: ${task.level} task${attempt ? ' (second try)' : ''}…`);
      let detail: string;
      try {
        const res = await provider.complete(ratingPrompt(task, failures), AbortSignal.timeout(tier.timeoutMs ?? 120_000));
        model = res.model ?? model;
        const check = checkRatingAnswer(task, extractCode(res.text));
        passed = check.ok;
        detail = check.ok ? `passed${attempt ? ' on the second try' : ''}` : `${check.passed}/${check.total} cases: ${check.detail}`;
        failures = check.detail;
      } catch (e) {
        const err = e as Error;
        detail = err.name === 'TimeoutError' || err.name === 'AbortError' ? `no answer within ${Math.round((tier.timeoutMs ?? 120_000) / 1000)} s` : `error: ${err.message.slice(0, 200)}`;
        // The model could not answer at all (rate limit, offline): a retry right away would fail the same way.
        results.push({ task: task.id, level: task.level, ok: false, detail });
        break;
      }
      if (passed || attempt === 1) results.push({ task: task.id, level: task.level, ok: passed, detail });
    }
    if (!passed) break;
    if (LEVEL_RANK[task.level] > LEVEL_RANK[level]) level = task.level;
  }
  return { level, model, ratedAt: new Date().toISOString(), seconds: Math.round((Date.now() - t0) / 1000), results };
}
