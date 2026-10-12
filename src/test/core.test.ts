import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  classify,
  route,
  configFromDetected,
  parseConfig,
  parseEnvFile,
  extractCode,
  pickSnippetRange,
  importHeader,
  splitImports,
  matchIndent,
  runLadder,
  Candidate,
  Signals,
  Savings,
  fixPrompt,
} from '../core';

const cfg = configFromDetected({ ollama: { models: ['llama3:8b', 'qwen2.5-coder:7b'] }, claudeCli: true, keys: [] });

function sig(over: Partial<Signals> = {}): Signals {
  return {
    requestType: 'fix',
    prompt: '',
    quickFixAvailable: false,
    diagnosticCount: 1,
    snippetLines: 20,
    crossFileRefs: 0,
    contextTokens: 400,
    pastEscalations: 0,
    ...over,
  };
}

// ---------- classify ----------
test('slash command wins over everything', () => {
  const c = classify({ command: 'tests', prompt: 'fix this error', hasDiagnosticAtCursor: true, fileHasErrors: true, hasSelection: true });
  assert.equal(c.type, 'tests');
});

test('keywords pick the type', () => {
  assert.equal(classify({ prompt: 'write unit tests for parseDate', hasDiagnosticAtCursor: false, fileHasErrors: false, hasSelection: true }).type, 'tests');
  assert.equal(classify({ prompt: 'implement a debounce helper', hasDiagnosticAtCursor: false, fileHasErrors: false, hasSelection: false }).type, 'function');
});

test('error under cursor means fix when the request is silent', () => {
  assert.equal(classify({ prompt: 'help', hasDiagnosticAtCursor: true, fileHasErrors: true, hasSelection: false }).type, 'fix');
});

test('ambiguous requests return a picker, never a guess', () => {
  const c = classify({ prompt: 'fix the failing tests', hasDiagnosticAtCursor: false, fileHasErrors: false, hasSelection: false });
  assert.equal(c.type, null);
  assert.deepEqual(c.suggestions.slice(0, 2).sort(), ['fix', 'tests']);
  const d = classify({ prompt: 'make it better', hasDiagnosticAtCursor: false, fileHasErrors: false, hasSelection: false });
  assert.equal(d.type, null);
  assert.equal(d.suggestions.length, 3);
});

test('keyword matching respects word boundaries', () => {
  // "latest" contains "test" but is not a tests request
  const c = classify({ prompt: 'implement getLatest function', hasDiagnosticAtCursor: false, fileHasErrors: false, hasSelection: false });
  assert.equal(c.type, 'function');
});

// ---------- route ----------
test('quick fix available starts at builtin and can climb all the way', () => {
  const d = route(sig({ quickFixAvailable: true }), cfg);
  assert.equal(d.startTier, 'builtin');
  assert.deepEqual(d.ladder, ['builtin', 'free', 'frontier']);
});

test('plain small fix starts at the free tier, skipping builtin', () => {
  const d = route(sig(), cfg);
  assert.equal(d.startTier, 'free');
  assert.deepEqual(d.ladder, ['free', 'frontier']);
});

test('hard keywords push to frontier', () => {
  const d = route(sig({ requestType: 'function', prompt: 'fix this race condition' }), cfg);
  assert.equal(d.startTier, 'frontier');
  assert.match(d.reasons.join(' '), /hard topic/);
});

test('context larger than the free tier goes to frontier', () => {
  assert.equal(route(sig({ contextTokens: 9000 }), cfg).startTier, 'frontier');
});

test('repeat escalations start higher next time', () => {
  assert.equal(route(sig({ pastEscalations: 2 }), cfg).startTier, 'frontier');
});

test('maxTier caps the ladder', () => {
  const capped = { ...cfg, maxTier: 'free' };
  const d = route(sig({ prompt: 'architecture question' }), capped);
  assert.equal(d.startTier, 'free');
  assert.deepEqual(d.ladder, ['free']);
});

test('routing is deterministic', () => {
  const s = sig({ crossFileRefs: 9, snippetLines: 200 });
  assert.deepEqual(route(s, cfg), route(s, cfg));
});

// ---------- config ----------
test('detected tools produce a sensible config', () => {
  assert.equal(cfg.tiers[1].model, 'qwen2.5-coder:7b');
  assert.equal(cfg.tiers[2].provider, 'claude-cli');
  const none = configFromDetected({ keys: [] });
  assert.equal(none.tiers[1].key, 'GROQ_API_KEY');
  assert.equal(none.tiers[2].provider, 'anthropic');
});

test('config rejects real keys pasted into the file', () => {
  const r = parseConfig({ tiers: [{ name: 'x', provider: 'anthropic', model: 'm', key: 'sk-ant-123' }] }, cfg);
  assert.equal(r.errors.length, 1);
  assert.match(r.errors[0], /key NAME/);
});

test('config merges thresholds and extra rules', () => {
  const r = parseConfig({ thresholds: { frontier: 3 }, extraRules: [{ when: {}, addScore: 1, reason: 'x' }], testCommand: 'npm test -- ${file}' }, cfg);
  assert.equal(r.errors.length, 0);
  assert.equal(r.config.thresholds.frontier, 3);
  assert.equal(r.config.thresholds.free, undefined); // file thresholds replace the defaults
  assert.equal(r.config.rules.length, cfg.rules.length + 1);
  assert.equal(r.config.testCommand, 'npm test -- ${file}');
});

test('keys.env parsing', () => {
  const env = parseEnvFile('# comment\nGROQ_API_KEY=gsk_abc\nexport ANTHROPIC_API_KEY="sk-1"\n\nBAD LINE');
  assert.deepEqual(env, { GROQ_API_KEY: 'gsk_abc', ANTHROPIC_API_KEY: 'sk-1' });
});

// ---------- prompt + context ----------
test('extractCode takes the first fenced block', () => {
  assert.equal(extractCode('Sure!\n```ts\nconst a = 1;\n```\nmore'), 'const a = 1;\n');
  assert.equal(extractCode('const b = 2;'), 'const b = 2;');
});

test('fix prompt carries failure notes from earlier tiers', () => {
  const p = fixPrompt({
    languageId: 'typescript',
    fileName: 'a.ts',
    imports: '',
    snippet: 'x',
    startLine: 3,
    errors: [{ line: 3, message: 'bad' }],
    failures: [{ tier: 'free', produced: true, ok: false, detail: 'still: bad', ms: 1 }],
  });
  assert.match(p.user, /free: still: bad/);
});

test('snippet picks the smallest enclosing function', () => {
  const r = pickSnippetRange([12], [{ start: 0, end: 100 }, { start: 10, end: 20 }], 200);
  assert.deepEqual(r, { start: 10, end: 20 });
});

test('snippet falls back to a window when no symbol fits', () => {
  const r = pickSnippetRange([50], [{ start: 0, end: 400 }], 500);
  assert.deepEqual(r, { start: 35, end: 65 });
});

test('import header and split imports', () => {
  const header = importHeader(["import a from 'a';", "import { b } from 'b';", '', 'const x = 1;']);
  assert.equal(header, "import a from 'a';\nimport { b } from 'b';");
  const s = splitImports("import a from 'a';\nimport c from 'c';\n\nfunction f() {}", header);
  assert.deepEqual(s.imports, ["import c from 'c';"]);
  assert.equal(s.body, 'function f() {}');
});

test('matchIndent re-indents to the original', () => {
  assert.equal(matchIndent('def f():\n    return 1', '    def f():'), '    def f():\n        return 1');
});

// ---------- ladder ----------
function fakeCandidate(tier: string, log: string[]): Candidate {
  return { tier, describe: tier, revert: async () => void log.push(`revert:${tier}`) };
}

test('ladder escalates on a failed check and keeps the first passing answer', async () => {
  const log: string[] = [];
  const res = await runLadder(['builtin', 'free', 'frontier'], {
    attempt: async (tier, prev) => {
      log.push(`attempt:${tier}:${prev.length}`);
      return tier === 'builtin' ? null : fakeCandidate(tier, log);
    },
    verify: async (c) => (c.tier === 'frontier' ? { ok: true, detail: 'clean' } : { ok: false, detail: 'still broken' }),
  });
  assert.equal(res.winner?.tier, 'frontier');
  assert.deepEqual(log, ['attempt:builtin:0', 'attempt:free:1', 'revert:free', 'attempt:frontier:2']);
  assert.equal(res.attempts[1].detail, 'still broken');
});

test('ladder stops at maxAttempts and skips unavailable tiers', async () => {
  const log: string[] = [];
  const res = await runLadder(
    ['a', 'b', 'c'],
    {
      attempt: async (tier) => {
        if (tier === 'a') throw new Error('offline');
        return fakeCandidate(tier, log);
      },
      verify: async () => ({ ok: false, detail: 'no' }),
    },
    1,
  );
  assert.equal(res.winner, undefined);
  assert.equal(res.attempts[0].detail, 'error: offline');
  assert.match(res.stoppedReason ?? '', /1 attempts/);
});

// ---------- savings ----------
test('savings counts free vs paid and remembers escalations', async () => {
  const mem = new Map<string, unknown>();
  const s = new Savings({ get: (k) => mem.get(k) as any, update: (k, v) => void mem.set(k, v) });
  await s.record(cfg.tiers[1], 'fix', 'TS2304', []);
  await s.record(cfg.tiers[2], 'fix', 'TS2304', [{ tier: 'free', produced: true, ok: false, detail: '', ms: 1 }]);
  assert.equal(s.data().freeToday, 1);
  assert.equal(s.data().paidToday, 1);
  assert.equal(s.pastEscalations('fix', 'TS2304'), 1);
  assert.match(s.summary(), /1\*\* requests handled for free/);
});

test('test command can be set per language', async () => {
  const { testCommandFor } = await import('../core');
  const r = parseConfig({ testCommand: { python: 'pytest ${file}', javascript: 'npx vitest run ${file}' } }, cfg);
  assert.equal(testCommandFor(r.config, 'python'), 'pytest ${file}');
  assert.equal(testCommandFor(r.config, 'javascriptreact'), 'npx vitest run ${file}');
  assert.equal(testCommandFor(r.config, 'typescript'), 'npx vitest run ${file}');
  assert.equal(testCommandFor(r.config, 'go'), undefined);
  const one = parseConfig({ testCommand: 'make test' }, cfg);
  assert.equal(testCommandFor(one.config, 'go'), 'make test');
});

test('fix prompt includes related code from other files when given', () => {
  const base = { languageId: 'python', fileName: 'a.py', imports: '', snippet: 'x', startLine: 1, errors: [{ line: 1, message: 'm' }], failures: [] };
  assert.doesNotMatch(fixPrompt(base).user, /Related code/);
  const p = fixPrompt({ ...base, related: 'File events/r2_helpers.py, everything it defines:\ndef format_capacity(going, capacity):' });
  assert.match(p.user, /Related code from other files[\s\S]*format_capacity/);
});

test('one small model saying "cannot fix" does not stop the climb; two agreeing tiers do', async () => {
  const unfix = (tier: string) => Object.assign(new Error(`${tier}: package must be installed`), { stopLadder: true });
  const hooksFor = (says: string[], tried: string[]) => ({
    attempt: async (tier: string) => {
      tried.push(tier);
      if (says.includes(tier)) throw unfix(tier);
      return { tier, describe: tier, revert: async () => undefined };
    },
    verify: async (c: { tier: string }) => ({ ok: c.tier === 'openai', detail: c.tier === 'openai' ? 'clean' : 'still broken' }),
  });

  // local alone says unfixable: openai still gets its chance, and fixes it
  const t1: string[] = [];
  const r1 = await runLadder(['local', 'free', 'openai'], hooksFor(['local'], t1));
  assert.deepEqual(t1, ['local', 'free', 'openai']);
  assert.equal(r1.winner?.tier, 'openai');

  // local and free both say unfixable: stop before paying for openai
  const t2: string[] = [];
  const r2 = await runLadder(['local', 'free', 'openai'], hooksFor(['local', 'free'], t2));
  assert.deepEqual(t2, ['local', 'free']);
  assert.match(r2.stoppedReason ?? '', /^unfixable:/);
});

test('the next tier is told about a "cannot fix" claim so it can double-check', () => {
  const p = fixPrompt({
    languageId: 'python', fileName: 'a.py', imports: '', snippet: 'x', startLine: 1, errors: [{ line: 1, message: 'm' }],
    failures: [{ tier: 'local', produced: false, ok: false, detail: 'said it cannot be fixed in code: needs a new module', ms: 1 }],
  });
  assert.match(p.user, /\(local\) said it cannot be fixed in code: needs a new module[\s\S]*Check whether that is really true/);
});

test('unfixable replies are recognised only when there is no code', async () => {
  const { unfixableReply } = await import('../core');
  assert.equal(unfixableReply('UNFIXABLE: needs pip install expense_ocr'), 'needs pip install expense_ocr');
  assert.equal(unfixableReply('```py\n# UNFIXABLE: no\nx = 1\n```'), undefined);
});

test('tiers with enabled:false are kept in the file but skipped for routing', () => {
  const raw = {
    tiers: [
      { name: 'builtin', provider: 'builtin' },
      { name: 'local', provider: 'openai-compatible', baseUrl: 'http://localhost:11434/v1', model: 'qwen2.5-coder:3b', enabled: false },
      { name: 'free', provider: 'openai-compatible', baseUrl: 'https://api.groq.com/openai/v1', model: 'auto', key: 'GROQ_API_KEY' },
    ],
    thresholds: { local: 0, free: 0 },
  };
  const { config, errors } = parseConfig(raw, cfg);
  assert.deepEqual(errors, []);
  assert.deepEqual(config.tiers.map((t) => t.name), ['builtin', 'free']);
  const d = route({ requestType: 'function', prompt: '', quickFixAvailable: false, diagnosticCount: 0, snippetLines: 5, crossFileRefs: 0, contextTokens: 300, pastEscalations: 0 }, config);
  assert.equal(d.startTier, 'free');
});
