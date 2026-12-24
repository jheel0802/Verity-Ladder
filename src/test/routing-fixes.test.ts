import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AttemptRecord, Candidate, LadderConfig, Savings, Signals, configFromProfile, fitsContext, route, runLadder } from '../core';

const setupConfig = (keys: string[], ollama?: string): LadderConfig =>
  configFromProfile({ keys, ratings: {}, ollama: ollama ? { running: true, models: [ollama] } : undefined });

const request = (over: Partial<Signals> = {}): Signals => ({
  requestType: 'function', prompt: 'update a number', quickFixAvailable: false, diagnosticCount: 0,
  snippetLines: 5, crossFileRefs: 0, contextTokens: 300, pastEscalations: 0, ...over,
});

const tier = (cfg: LadderConfig, name: string) => cfg.tiers.find((t) => t.name === name)!;

/** Runs a ladder where every answer fails, except those from `winner`. `refuse` lists tiers that cannot run. */
async function climbAll(cfg: LadderConfig, opts: { winner?: string; refuse?: string[]; maxAttempts?: number } = {}) {
  const names = cfg.tiers.filter((t) => t.provider !== 'builtin').map((t) => t.name);
  const tried: string[] = [];
  const paid = (n: string) => !!tier(cfg, n).paid;
  const result = await runLadder(
    names,
    {
      attempt: async (t): Promise<Candidate> => {
        if (opts.refuse?.includes(t)) throw new Error('not used: you chose not to use a paid model');
        tried.push(t);
        return { tier: t, describe: '', revert: async () => undefined };
      },
      verify: async (c) => ({ ok: c.tier === opts.winner, detail: 'tests failed' }),
      reserveAttemptFor: paid,
    },
    opts.maxAttempts ?? cfg.maxAttempts,
    (t) => (paid(t) ? 0 : cfg.sameTierRetries ?? 1),
  );
  return { tried, result };
}

// ---------- the paid model stays reachable ----------
test('two free models with retries leave the last attempt for the paid model', async () => {
  const { tried, result } = await climbAll(setupConfig(['groq', 'gemini', 'openai']), { winner: 'openai' });
  assert.deepEqual(tried, ['groq', 'groq', 'gemini', 'openai']);
  assert.equal(result.winner?.tier, 'openai');
});

test('three free models still reach the paid model within the attempt limit', async () => {
  const { tried } = await climbAll(setupConfig(['groq', 'cerebras', 'gemini', 'openai']), { winner: 'openai' });
  assert.equal(tried.length, 4);
  assert.equal(tried[3], 'openai');
});

test('when the paid model is declined, the kept attempt goes back to the free models', async () => {
  const { tried, result } = await climbAll(setupConfig(['groq', 'gemini', 'openai']), { refuse: ['openai'], winner: undefined });
  assert.deepEqual(tried, ['groq', 'groq', 'gemini', 'gemini']);
  assert.equal(result.attempts.filter((a) => a.tier === 'openai').length, 1);
});

test('one free model keeps its retry, and a limit of 1 never jumps straight to paid', async () => {
  assert.deepEqual((await climbAll(setupConfig(['groq', 'openai']))).tried, ['groq', 'groq', 'openai']);
  assert.deepEqual((await climbAll(setupConfig(['groq', 'openai']), { maxAttempts: 1 })).tried, ['groq']);
});

// ---------- what counts as an escalation ----------
const memory = () => {
  const m: Record<string, unknown> = {};
  return new Savings({ get: <T,>(k: string) => m[k] as T | undefined, update: async (k, v) => void (m[k] = v) });
};
const attempt = (t: string, ok: boolean): AttemptRecord => ({ tier: t, produced: true, ok, detail: '', ms: 1 });

test('a free model that succeeds on its retry is not an escalation', async () => {
  const cfg = setupConfig(['groq', 'openai']);
  const s = memory();
  for (let i = 0; i < 5; i++) await s.record(tier(cfg, 'groq'), 'function', 'python', [attempt('groq', false), attempt('groq', true)]);
  assert.equal(s.pastEscalations('function', 'python'), 0);
  assert.equal(route(request({ pastEscalations: s.pastEscalations('function', 'python') }), cfg).startTier, 'groq');
});

test('a second free model solving it is not an escalation; needing the paid model, or failing, is', async () => {
  const cfg = setupConfig(['groq', 'gemini', 'openai']);
  const s = memory();
  await s.record(tier(cfg, 'gemini'), 'function', 'python', [attempt('groq', false), attempt('gemini', true)]);
  assert.equal(s.pastEscalations('function', 'python'), 0);
  await s.record(tier(cfg, 'openai'), 'function', 'python', [attempt('groq', false), attempt('openai', true)]);
  await s.record(undefined, 'function', 'python', [attempt('groq', false)]);
  assert.equal(s.pastEscalations('function', 'python'), 2);
  assert.equal(route(request({ pastEscalations: 2 }), cfg).startTier, 'openai');
});

// ---------- requests too large for a model ----------
test('a model whose context limit is too small is skipped, whatever its tier is called', () => {
  const cfg = setupConfig(['groq', 'openai'], 'qwen2.5-coder:7b');
  assert.equal(route(request({ contextTokens: 5000 }), cfg).startTier, 'local');
  const d = route(request({ contextTokens: 50_000 }), cfg);
  assert.deepEqual(d.ladder, ['groq', 'openai']); // the next free model, not straight to paid
  assert.match(d.reasons.join(' '), /skipped local \(limit 6000 tokens/);
});

test('when no model is big enough, the ladder is kept and the reason says so', () => {
  const d = route(request({ contextTokens: 50_000 }), setupConfig([], 'qwen2.5-coder:7b'));
  assert.equal(d.startTier, 'local');
  assert.match(d.reasons.join(' '), /larger than every model's limit/);
});

test('fitsContext: exactly at the limit fits, no limit always fits', () => {
  assert.ok(fitsContext({ maxContextTokens: 6000 }, 6000));
  assert.ok(!fitsContext({ maxContextTokens: 6000 }, 6001));
  assert.ok(fitsContext({}, 1_000_000));
});
