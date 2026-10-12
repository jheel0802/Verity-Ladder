import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  RATING_TASKS,
  checkRatingAnswer,
  configFromProfile,
  emptyProfile,
  modelKey,
  pickOllama,
  route,
  routeSummary,
  withLevels,
  Signals,
} from '../core';

const task = (id: string) => RATING_TASKS.find((t) => t.id === id)!;

const GOOD = {
  'fix-sum-even': 'function sumEven(nums) { let t = 0; for (const n of nums) if (n % 2 === 0) t += n; return t; }',
  'function-duration': `function parseDuration(text) {
  const m = /^\\s*(?:(\\d+)d)?\\s*(?:(\\d+)h)?\\s*(?:(\\d+)m)?\\s*(?:(\\d+)s)?\\s*$/.exec(text);
  if (!m || !text.trim() || !m.slice(1).some(Boolean)) throw new Error('bad duration');
  const [d, h, mi, s] = m.slice(1).map((x) => Number(x || 0));
  return d * 86400 + h * 3600 + mi * 60 + s;
}`,
  'feature-calculator': `function evaluate(expr) {
  const toks = expr.match(/\\d+(?:\\.\\d+)?|[-+*/()]|\\S/g) || [];
  let i = 0;
  const peek = () => toks[i];
  const num = () => {
    const t = toks[i++];
    if (t === '-') return -num();
    if (t === '(') { const v = sum(); if (toks[i++] !== ')') throw new Error('missing )'); return v; }
    if (t === undefined || !/^\\d/.test(t)) throw new Error('expected a number');
    return Number(t);
  };
  const prod = () => { let v = num(); while (peek() === '*' || peek() === '/') { const op = toks[i++]; const r = num(); if (op === '/' && r === 0) throw new Error('div 0'); v = op === '*' ? v * r : v / r; } return v; };
  const sum = () => { let v = prod(); while (peek() === '+' || peek() === '-') { const op = toks[i++]; const r = prod(); v = op === '+' ? v + r : v - r; } return v; };
  const v = sum();
  if (i !== toks.length) throw new Error('unexpected ' + toks[i]);
  return v;
}`,
};

test('rating tasks: a correct answer passes every case', () => {
  for (const t of RATING_TASKS) {
    const r = checkRatingAnswer(t, (GOOD as Record<string, string>)[t.id]);
    assert.equal(r.ok, true, `${t.id}: ${r.detail}`);
  }
});

test('rating tasks: the buggy original, eval, hangs and missing functions all fail', () => {
  const fix = task('fix-sum-even');
  const original = fix.prompt.match(/```javascript\n([\s\S]*?)```/)![1];
  assert.equal(checkRatingAnswer(fix, original).ok, false);
  assert.match(checkRatingAnswer(task('feature-calculator'), 'function evaluate(e) { return eval(e); }').detail, /eval/);
  const hang = checkRatingAnswer(task('fix-sum-even'), 'function sumEven(n) { while (true) {} }');
  assert.equal(hang.ok, false);
  assert.match(hang.detail, /within 1 s/);
  assert.match(checkRatingAnswer(fix, 'function other() {}').detail, /no function named sumEven/);
  assert.match(checkRatingAnswer(fix, 'function sumEven( {').detail, /would not load/);
});

test('rating tasks: a calculator without left-to-right or error handling is caught', () => {
  const rightAssoc = GOOD['feature-calculator'].replace("const r = prod(); v = op === '+' ? v + r : v - r;", "const r = sum(); v = op === '+' ? v + r : v - r;");
  const r = checkRatingAnswer(task('feature-calculator'), rightAssoc);
  assert.equal(r.ok, false);
  assert.match(r.detail, /2 - 3 - 4/);
  const noZero = GOOD['feature-calculator'].replace("if (op === '/' && r === 0) throw new Error('div 0');", '');
  assert.match(checkRatingAnswer(task('feature-calculator'), noZero).detail, /1 \/ 0.*expected an error/);
});

test('export and module.exports lines are tolerated', () => {
  assert.equal(checkRatingAnswer(task('fix-sum-even'), 'export ' + GOOD['fix-sum-even'] + '\nmodule.exports = { sumEven };').ok, true);
});

test('profile: tiers go local, free cloud, paid; levels attach; paid assumed capable', () => {
  const p = emptyProfile();
  p.ollama = { running: true, models: ['llama3:8b', 'qwen2.5-coder:3b', 'qwen2.5-coder:7b'] };
  p.keys = ['openai', 'groq'];
  const c0 = configFromProfile(p);
  assert.deepEqual(c0.tiers.map((t) => t.name), ['builtin', 'local', 'groq', 'openai']);
  assert.equal(c0.tiers[1].model, 'qwen2.5-coder:7b');
  assert.equal(c0.tiers[3].paid, true);
  assert.equal(c0.tiers[3].level, 'feature');
  assert.deepEqual(c0.thresholds, { local: 0, openai: 6 });

  p.ratings[modelKey(c0.tiers[1])] = { level: 'fix', ratedAt: '', seconds: 1, results: [] };
  p.ratings[modelKey(c0.tiers[2])] = { level: 'feature', ratedAt: '', seconds: 1, results: [] };
  const c = configFromProfile(p);
  assert.equal(c.tiers[1].level, 'fix');
  assert.equal(c.tiers[2].level, 'feature');
  assert.deepEqual(routeSummary(c.tiers), [
    { type: 'Fix bug', first: 'local' },
    { type: 'Write a function', first: 'groq' },
    { type: 'Make test cases', first: 'groq' },
    { type: 'Build a feature', first: 'groq' },
    { type: 'Write docs', first: 'groq' },
  ]);
  p.off = ['ollama'];
  assert.deepEqual(configFromProfile(p).tiers.map((t) => t.name), ['builtin', 'groq', 'openai']);
});

test('ratings also apply to tiers from a project .verity.json with the same model', () => {
  const p = emptyProfile();
  p.ratings['https://api.groq.com/openai/v1|qwen/qwen3.8-27b'] = { level: 'none', ratedAt: '', seconds: 1, results: [] };
  const tiers = withLevels([{ name: 'qwen', provider: 'openai-compatible', baseUrl: 'https://api.groq.com/openai/v1/', model: 'qwen/qwen3.8-27b' }], p);
  assert.equal(tiers[0].level, 'none');
});

test('pickOllama prefers coding models, larger first', () => {
  assert.equal(pickOllama(['llama3:8b', 'qwen2.5-coder:1.5b', 'qwen2.5-coder:3b']), 'qwen2.5-coder:3b');
  assert.equal(pickOllama(['mistral:7b']), 'mistral:7b');
  assert.equal(pickOllama([]), undefined);
});

const signals = (requestType: Signals['requestType']): Signals => ({
  requestType,
  prompt: '',
  quickFixAvailable: false,
  diagnosticCount: 1,
  snippetLines: 10,
  crossFileRefs: 0,
  contextTokens: 100,
  pastEscalations: 0,
});

test('routing skips models rated too low for the request, and says so', () => {
  const p = emptyProfile();
  p.ollama = { running: true, models: ['qwen2.5-coder:3b'] };
  p.keys = ['groq', 'openai'];
  p.ratings['http://localhost:11434/v1|qwen2.5-coder:3b'] = { level: 'fix', ratedAt: '', seconds: 1, results: [] };
  const c = configFromProfile(p);
  const fix = route(signals('fix'), c);
  assert.equal(fix.startTier, 'local');
  const feat = route(signals('feature'), c);
  assert.equal(feat.startTier, 'groq');
  assert.deepEqual(feat.ladder, ['groq', 'openai']);
  assert.ok(feat.reasons.some((r) => r.includes('skipped local (rated: small fixes only)')));
});

test('routing keeps weak models when nothing else could run', () => {
  const p = emptyProfile();
  p.ollama = { running: true, models: ['qwen2.5-coder:3b'] };
  p.ratings['http://localhost:11434/v1|qwen2.5-coder:3b'] = { level: 'fix', ratedAt: '', seconds: 1, results: [] };
  const d = route(signals('feature'), configFromProfile(p));
  assert.deepEqual(d.ladder, ['local']);
});

import { blocksResult } from '../core';

test('only errors that stop the code running block a result', () => {
  // Python: type-checker findings never block; syntax errors (no rule name) and undefined names do.
  assert.equal(blocksResult('reportReturnType', 'Type "tuple" is not assignable', 'python', false), false);
  assert.equal(blocksResult('reportArgumentType', 'Argument of type None', 'python', false), false);
  assert.equal(blocksResult('', 'Expected expression', 'python', false), true);
  assert.equal(blocksResult('reportUndefinedVariable', '"foo" is not defined', 'python', false), true);
  // Missing imports: the editor may use the wrong interpreter, so running tests decides when they run.
  assert.equal(blocksResult('reportMissingImports', 'Import "x" could not be resolved', 'python', false), true);
  assert.equal(blocksResult('reportMissingImports', 'Import "x" could not be resolved', 'python', true), false);
  // TypeScript: syntax (1xxx) always blocks; type errors block unless tests run.
  assert.equal(blocksResult('1005', "';' expected", 'typescript', true), true);
  assert.equal(blocksResult('2322', 'Type string is not assignable to number', 'typescript', false), true);
  assert.equal(blocksResult('2322', 'Type string is not assignable to number', 'typescript', true), false);
  assert.equal(blocksResult('anything', 'x', 'go', true), true);
});

import { parseConfig, cleanNotes, NOTES_TEMPLATE } from '../core';

test('project settings: skipped models and no-paid are applied, never leaving zero models', () => {
  const p = emptyProfile();
  p.ollama = { running: true, models: ['qwen2.5-coder:3b'] };
  p.keys = ['groq', 'openai'];
  const fallback = configFromProfile(p);
  assert.deepEqual(parseConfig({ skipTiers: ['local'] }, fallback).config.tiers.map((t) => t.name), ['builtin', 'groq', 'openai']);
  assert.deepEqual(parseConfig({ allowPaid: false }, fallback).config.tiers.map((t) => t.name), ['builtin', 'local', 'groq']);
  const all = parseConfig({ skipTiers: ['local', 'groq', 'openai'] }, fallback);
  assert.deepEqual(all.config.tiers.map((t) => t.name), ['builtin', 'local', 'groq', 'openai']);
  assert.match(all.errors.join(), /switch off every model/);
});

test('project notes: the template alone sends nothing; written notes are kept and capped', () => {
  assert.equal(cleanNotes(NOTES_TEMPLATE), '');
  assert.equal(cleanNotes(NOTES_TEMPLATE + '\n- Use pytest.\n\n\n\n- Type hints.\n'), '- Use pytest.\n\n- Type hints.');
  assert.match(cleanNotes('x'.repeat(5000)), /\(notes cut here\)$/);
});

import { docFromReply, projectOutline, classify } from '../core';

test('docs: a fence around the whole answer is dropped, fences inside are kept', () => {
  assert.equal(docFromReply('```markdown\n# App\n\n```bash\nnpm i\n```\n```'), '# App\n\n```bash\nnpm i\n```\n');
  assert.equal(docFromReply('# App\n\nText.  \n\n'), '# App\n\nText.\n');
  assert.equal(docFromReply('~~~~md\n# A\n~~~~'), '# A\n');
});

test('docs: project outline lists folders once, files to depth 3, and is capped', () => {
  const o = projectOutline(['backend/manage.py', 'backend/blog/models.py', 'backend/blog/api/deep/x.py', 'README.md']);
  assert.equal(o, ['README.md', 'backend/', '  blog/', '    api/', '      deep/', '    models.py', '  manage.py'].join('\n'));
  assert.match(projectOutline(Array.from({ length: 300 }, (_, i) => `f${i}.py`), 10), /more lines\)$/);
});

test('docs requests are recognised without AI', () => {
  assert.equal(classify({ prompt: 'write me a readme', hasDiagnosticAtCursor: false, fileHasErrors: false, hasSelection: false }).type, 'docs');
});
