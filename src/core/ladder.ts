import { AttemptRecord, CheckResult } from './types';

/** A change a tier produced and the editor applied, ready to be checked or undone. */
export interface Candidate {
  tier: string;
  describe: string;
  tokensIn?: number;
  tokensOut?: number;
  model?: string;
  /** Lines added / removed by this change. */
  added?: number;
  removed?: number;
  /** Set when the change passed but looks like it hid the problem. */
  flag?: string;
  /** Kept, but with a caveat the person should read (e.g. tests that pass but miss bugs). */
  warning?: string;
  /** Undo the change. userFacing=true when the person pressed Undo (not an internal escalation step). */
  revert(userFacing?: boolean): Promise<void>;
}

export interface LadderHooks {
  /** Ask a tier for a change and apply it. Return null if this tier has nothing to offer (e.g. no quick fix). */
  attempt(tier: string, previous: AttemptRecord[]): Promise<Candidate | null>;
  /** Deterministic check: diagnostics gone, file compiles, tests pass. */
  verify(candidate: Candidate): Promise<CheckResult>;
  onProgress?(message: string): void;
  /**
   * A tier said the problem cannot be fixed in code. Return true to stop climbing.
   * `votes` counts how many tiers have said so in this run. Default: stop once two tiers agree.
   */
  shouldStopOnUnfixable?(tier: string, votes: number): boolean;
  isCancelled?(): boolean;
}

export interface LadderResult {
  winner?: Candidate;
  attempts: AttemptRecord[];
  stoppedReason?: string;
}

/**
 * Try each tier in order. A tier's answer is kept only if the check passes;
 * otherwise it is undone and the next tier gets the failure notes.
 */
export async function runLadder(ladder: string[], hooks: LadderHooks, maxAttempts = 3, sameTierRetries: number | ((tier: string) => number) = 0): Promise<LadderResult> {
  const attempts: AttemptRecord[] = [];
  let modelAttempts = 0;
  let unfixableVotes = 0;

  // With sameTierRetries > 0 a tier whose answer failed the check gets that many more tries,
  // each with the exact failure in its prompt, before the next tier is asked.
  const queue: string[] = [];
  const retriesFor = (t: string) => (typeof sameTierRetries === 'function' ? sameTierRetries(t) : sameTierRetries);
  for (const t of ladder) for (let k = 0; k <= retriesFor(t); k++) queue.push(t);
  const retryOf = new Map<number, boolean>();
  queue.forEach((t, idx) => retryOf.set(idx, idx > 0 && queue[idx - 1] === t));
  const skip = new Set<string>();

  for (let qi = 0; qi < queue.length; qi++) {
    const tier = queue[qi];
    if (skip.has(tier)) continue;
    if (hooks.isCancelled?.()) return { attempts, stoppedReason: 'cancelled' };
    if (modelAttempts >= maxAttempts) {
      return { attempts, stoppedReason: `stopped after ${maxAttempts} attempts` };
    }
    hooks.onProgress?.(retryOf.get(qi) ? `Retrying **${tier}** with the failure…` : `Trying **${tier}**…`);
    const t0 = Date.now();
    let candidate: Candidate | null = null;
    try {
      candidate = await hooks.attempt(tier, attempts);
    } catch (err) {
      if ((err as { stopLadder?: boolean }).stopLadder) {
        // A model says no code edit can fix this. Small models say that when they are simply stuck,
        // so it is a vote, not a verdict: keep climbing unless enough tiers agree.
        unfixableVotes++;
        attempts.push({ tier, produced: false, ok: false, detail: `said it cannot be fixed in code: ${(err as Error).message}`, ms: Date.now() - t0 });
        const stop = hooks.shouldStopOnUnfixable ? hooks.shouldStopOnUnfixable(tier, unfixableVotes) : unfixableVotes >= 2;
        if (stop) return { attempts, stoppedReason: `unfixable: ${(err as Error).message}` };
        skip.add(tier);
        hooks.onProgress?.(`**${tier}** thinks this cannot be fixed in code; asking the next tier to double-check`);
        continue;
      }
      attempts.push({ tier, produced: false, ok: false, detail: `error: ${(err as Error).message}`, ms: Date.now() - t0 });
      hooks.onProgress?.(`**${tier}** unavailable: ${(err as Error).message}`);
      skip.add(tier);
      continue;
    }
    if (!candidate) {
      attempts.push({ tier, produced: false, ok: false, detail: 'nothing to offer', ms: Date.now() - t0 });
      skip.add(tier);
      continue;
    }
    modelAttempts++;

    let check: CheckResult;
    try {
      check = await hooks.verify(candidate);
    } catch (err) {
      check = { ok: false, detail: `check failed to run: ${(err as Error).message}` };
    }
    attempts.push({
      tier,
      produced: true,
      ok: check.ok,
      detail: check.detail,
      ms: Date.now() - t0,
      tokensIn: candidate.tokensIn,
      tokensOut: candidate.tokensOut,
      model: candidate.model,
      added: candidate.added,
      removed: candidate.removed,
      flag: candidate.flag,
    });
    if (check.ok) return { winner: candidate, attempts };

    hooks.onProgress?.(`**${tier}** failed the check: ${check.detail}`);
    await candidate.revert();
  }
  return { attempts, stoppedReason: 'no tier passed the check' };
}
