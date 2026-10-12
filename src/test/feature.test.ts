import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  docExamples,
  describeExampleFailures,
  parseTestCounts,
  importHeader,
  importInsertLine,
  newImports,
  splitImports,
  runLadder,
  parseManagerReply,
  testImportedNames,
  tokenTotals,
  tokensByModel,
  featureSummary,
  buildReport,
  TierConfig,
} from '../core';

const SLUG = `def slugify_title(title: str) -> str:  # F-01
    """Lowercase, trim, replace runs of non-alphanumeric characters with one hyphen,
    and strip leading/trailing hyphens. "Hello, World!" -> "hello-world"."""
    raise NotImplementedError`;

test('docstring arrow examples become calls of the function', () => {
  assert.deepEqual(docExamples(SLUG, 'slugify_title', 'python'), [{ call: 'slugify_title("Hello, World!")', expected: '"hello-world"' }]);
});

test('doctest and explicit-call examples are found; calls to other functions are not', () => {
  const code = `def add(a, b):
    """
    >>> add(2, 3)
    5
    add(1, -1) == 0, and other(1) == 2
    """`;
  assert.deepEqual(docExamples(code, 'add', 'python'), [
    { call: 'add(2, 3)', expected: '5' },
    { call: 'add(1, -1)', expected: '0' },
  ]);
});

test('signature arrows and prose are not examples', () => {
  const code = `def f(x: int) -> str:
    """Maps a value -> label. Returns the label for x."""`;
  assert.deepEqual(docExamples(code, 'f', 'python'), []);
});

test('JS comment examples', () => {
  const code = `/** slug("A b") === "a-b"; slug("") => "" */\nfunction slug(s) {}`;
  assert.deepEqual(docExamples(code, 'slug', 'javascript'), [
    { call: 'slug("A b")', expected: '"a-b"' },
    { call: 'slug("")', expected: '""' },
  ]);
});

test('example failures read as one line each', () => {
  const s = describeExampleFailures([{ example: { call: 'f("a")', expected: '"b"' }, ok: false, got: "''" }]);
  assert.equal(s, `f("a") returned '', expected "b"`);
});

test('test counts from pytest, vitest, jest and node --test', () => {
  assert.deepEqual(parseTestCounts('....F\n1 failed, 4 passed in 0.12s'), { passed: 4, failed: 1 });
  assert.deepEqual(parseTestCounts('===== 6 passed in 0.03s ====='), { passed: 6, failed: 0 });
  assert.deepEqual(parseTestCounts('ERROR collecting\n1 error in 0.2s'), { passed: 0, failed: 1 });
  assert.deepEqual(parseTestCounts(' Tests  3 passed | 1 failed (4)'), { passed: 3, failed: 1 });
  assert.deepEqual(parseTestCounts('Tests:       1 failed, 2 passed, 3 total'), { passed: 2, failed: 1 });
  assert.deepEqual(parseTestCounts('# tests 3\n# pass 3\n# fail 0'), { passed: 3, failed: 0 });
  assert.equal(parseTestCounts('nothing here'), undefined);
  // pytest -qq: only progress lines, as in a project whose pytest.ini already adds -q
  assert.deepEqual(parseTestCounts('..................                                                       [100%]'), { passed: 18, failed: 0 });
  assert.deepEqual(
    parseTestCounts('Successfully seeded database!\n.....F............                                                       [100%]\n=== short test summary info ===\nFAILED blog/x.py::test_a[True]'),
    { passed: 17, failed: 1 },
  );
});

const LAB = [
  '"""Verity Ladder lab: functions to implement."""',
  '',
  'from collections import defaultdict',
  '',
  '',
  'def slugify_title(title):',
  '    pass',
];

test('imports go below the module docstring and existing imports', () => {
  assert.equal(importInsertLine(LAB), 3);
  assert.ok(importHeader(LAB).includes('from collections import defaultdict'));
  assert.equal(importInsertLine(['"""Doc', 'more"""', '', 'x = 1']), 2);
  assert.equal(importInsertLine(['import os', 'x = 1']), 1);
  assert.equal(importInsertLine(['x = 1']), 0);
});

test('new imports skip wildcards and names the file already has', () => {
  const file = LAB.join('\n');
  assert.deepEqual(
    newImports(['from typing import *', 'import time', 'import threading', 'from collections import deque, defaultdict', 'from collections import defaultdict'], file),
    ['import time', 'import threading', 'from collections import deque'],
  );
  const s = splitImports('import time\n\nimport threading\n\nclass A:\n    pass', file);
  assert.deepEqual(s.imports, ['import time', 'import threading']);
  assert.ok(s.body.startsWith('class A'));
});

test('a tier that fails the check gets one retry before the next tier', async () => {
  const calls: string[] = [];
  let n = 0;
  const res = await runLadder(
    ['free', 'gemini'],
    {
      attempt: async (tier, prev) => {
        calls.push(`${tier}:${prev.length}`);
        return { tier, describe: 'x', revert: async () => undefined };
      },
      verify: async () => ({ ok: ++n === 2, detail: n === 2 ? 'ok' : 'example wrong' }),
    },
    5,
    1,
  );
  assert.deepEqual(calls, ['free:0', 'free:1']);
  assert.equal(res.winner?.tier, 'free');
});

test('retries stop at maxAttempts and skip a tier that cannot run', async () => {
  const calls: string[] = [];
  const res = await runLadder(
    ['free', 'gemini', 'openai'],
    {
      attempt: async (tier) => {
        calls.push(tier);
        if (tier === 'gemini') throw new Error('no key');
        return { tier, describe: 'x', revert: async () => undefined };
      },
      verify: async () => ({ ok: false, detail: 'wrong' }),
    },
    3,
    1,
  );
  assert.deepEqual(calls, ['free', 'free', 'gemini', 'openai']);
  assert.equal(res.winner, undefined);
});

test('manager reply splits into plan and tests', () => {
  const r = parseManagerReply('```plan\nclass RateLimiter(limit, window)\n```\n\n```python\nfrom app.rl import RateLimiter\n\ndef test_a():\n    assert True\n```');
  assert.ok(r);
  assert.equal(r!.plan, 'class RateLimiter(limit, window)');
  assert.ok(r!.tests.includes('def test_a'));
  assert.equal(parseManagerReply('just text'), undefined);
});

test('names the tests import from the module', () => {
  assert.deepEqual(testImportedNames('from blog.lab.f import RateLimiter, slugify as s\nimport pytest', 'blog.lab.f', 'python'), ['RateLimiter', 'slugify']);
  assert.deepEqual(testImportedNames("import { slug, Limiter } from './slug.js';", './slug', 'javascript'), ['slug', 'Limiter']);
});

const TIERS: TierConfig[] = [
  { name: 'free', provider: 'openai-compatible', baseUrl: 'x', model: 'm' },
  { name: 'openai', provider: 'openai-compatible', baseUrl: 'x', model: 'm', paid: true, price: { input: 2, output: 8 } },
];

test('token totals split paid and free, with cost when priced', () => {
  const t = tokenTotals(
    [
      { tier: 'free', produced: true, ok: false, detail: '', ms: 1, tokensIn: 1000, tokensOut: 500 },
      { tier: 'openai', produced: true, ok: true, detail: '', ms: 1, tokensIn: 1000, tokensOut: 1000 },
    ],
    TIERS,
    [{ tier: 'openai', tokensIn: 500000, tokensOut: 0 }],
  );
  assert.equal(t.freeIn, 1000);
  assert.equal(t.paidIn, 501000);
  assert.equal(t.paidOut, 1000);
  assert.ok(Math.abs(t.costUsd! - (501000 * 2 + 1000 * 8) / 1e6) < 1e-9);
});

test('feature summaries and the comparison report', () => {
  const totals = { paidIn: 1200, paidOut: 900, freeIn: 3000, freeOut: 800 };
  const m = featureSummary({ approach: 'manager', feature: 'rate limiter', file: 'blog/f.py', manager: 'openai', testCount: 6, winner: 'free', added: 30, testsPassed: 6, testsTotal: 6, triedTiers: ['free'], seconds: 40, totals });
  assert.equal(m, 'Built "rate limiter" in f.py (plan + tests + workers): openai wrote the plan and 6 tests, free implemented it (+30 lines), 6/6 tests pass. Paid tokens 1200 in / 900 out. 40 s.');
  const l = featureSummary({ approach: 'ladder', feature: 'rate limiter', file: 'blog/f.py', winner: 'free', added: 25, testsPassed: 4, testsTotal: 6, graded: true, triedTiers: ['free'], seconds: 10, totals: { paidIn: 0, paidOut: 0, freeIn: 900, freeOut: 400 } });
  assert.ok(l.includes('(cheapest first): free wrote it (+25 lines); graded by the hidden tests: 4/6 tests pass'));
  const d = featureSummary({ approach: 'direct', feature: 'rate limiter', file: 'f.py', winner: 'openai', added: 28, testsPassed: 6, testsTotal: 6, graded: true, triedTiers: ['openai'], seconds: 20, totals: { paidIn: 700, paidOut: 1400, freeIn: 0, freeOut: 0 } });
  assert.equal(d, 'Built "rate limiter" in f.py (frontier direct): openai wrote it (+28 lines); graded by the hidden tests: 6/6 tests pass. Paid tokens 700 in / 1400 out. 20 s.');
  assert.ok(l.includes('No paid tokens'));
  const base = { event: 'run', workspace: 'w', file: 'f.py', lines: [], cases: [], type: 'feature', startTier: 'free', ladder: ['free'], reasons: [], contextTokens: 1, attempts: [], totalMs: 1000, feature: 'rate limiter' };
  const log = [
    { ...base, id: 'a', time: '2026-10-10T10:00:00Z', approach: 'ladder', winner: 'free', testsPassed: 4, testsTotal: 6, freeTokensIn: 900, freeTokensOut: 400, paidTokensIn: 0, paidTokensOut: 0 },
    { ...base, id: 'b', time: '2026-10-10T10:01:00Z', approach: 'manager', winner: 'free', testsPassed: 6, testsTotal: 6, paidTokensIn: 1200, paidTokensOut: 900, freeTokensIn: 3000, freeTokensOut: 800 },
  ].map((r) => JSON.stringify(r)).join('\n');
  const report = buildReport(log);
  assert.ok(report.includes('## Build feature: approaches compared'));
  assert.ok(report.includes('| Cheapest first | 1 | 0 of 1 | 4/6 |'));
  assert.ok(report.includes('| Plan + tests + workers | 1 | 1 of 1 | 6/6 | 1200 / 900 |'));
});

test('tokens are counted per model, failed attempts included, manager on its own row', () => {
  const rows = tokensByModel(
    [
      { tier: 'free', produced: true, ok: false, detail: '', ms: 1, model: 'gpt-oss-120b', tokensIn: 800, tokensOut: 300 },
      { tier: 'free', produced: true, ok: true, detail: '', ms: 1, model: 'gpt-oss-120b', tokensIn: 1100, tokensOut: 350 },
      { tier: 'gemini', produced: false, ok: false, detail: 'error: no key', ms: 1 },
    ],
    TIERS,
    { tier: 'openai', model: 'gpt-5', tokensIn: 1000, tokensOut: 2000 },
  );
  assert.deepEqual(rows.map((r) => [r.role, r.tier, r.model, r.calls, r.tokensIn, r.tokensOut]), [
    ['manager', 'openai', 'gpt-5', 1, 1000, 2000],
    ['worker', 'free', 'gpt-oss-120b', 2, 1900, 650],
  ]);
  assert.ok(Math.abs(rows[0].costUsd! - (1000 * 2 + 2000 * 8) / 1e6) < 1e-9);
  const base = { event: 'run', workspace: 'w', file: 'f.py', lines: [], cases: [], type: 'feature', startTier: 'free', ladder: ['free'], reasons: [], contextTokens: 1, attempts: [], totalMs: 1000, time: '2026-10-10T10:00:00Z' };
  const log = JSON.stringify({ ...base, id: 'x', approach: 'manager', byModel: rows });
  const report = buildReport(log);
  assert.ok(report.includes('### Tokens by model'));
  assert.ok(report.includes('| Plan + tests + workers | manager | openai | gpt-5 | yes | 1 | 1000 | 2000 | $0.018 |'));
  assert.ok(report.includes('| Plan + tests + workers | worker | free | gpt-oss-120b | no | 2 | 1900 | 650 | - |'));
});

test('plan-only reply: the plan block, else the first block, else the text', async () => {
  const { parsePlanReply } = await import('../core');
  assert.equal(parsePlanReply('Here:\n```plan\nclass LRUCache(capacity)\n```'), 'class LRUCache(capacity)');
  assert.equal(parsePlanReply('```\nf(x) -> int\n```'), 'f(x) -> int');
  assert.equal(parsePlanReply('  f(x) -> int  '), 'f(x) -> int');
});

test('multi-file replies split into safe relative paths', async () => {
  const { parseFileBlocks, safeRelativePath } = await import('../core');
  const reply = [
    '### templates.py', '```python', 'def render(t, c):', '    return t', '```', '',
    '**channels.py**', '```python', 'class Channel: ...', '```',
    '```python path=dispatcher.py', 'from .channels import Channel', '```',
    '```python', '# __init__.py', 'from .dispatcher import *', '```',
    '### ../evil.py', '```python', 'import os', '```',
  ].join('\n');
  const files = parseFileBlocks(reply);
  assert.deepEqual(files.map((f) => f.path), ['templates.py', 'channels.py', 'dispatcher.py', '__init__.py']);
  assert.equal(files[3].code, 'from .dispatcher import *\n');
  assert.equal(safeRelativePath('/etc/passwd.py'), undefined);
  assert.equal(safeRelativePath('a/../b.py'), undefined);
  assert.equal(safeRelativePath('.hidden.py'), undefined);
  assert.equal(safeRelativePath('sub/x.py'), 'sub/x.py');
  assert.equal(safeRelativePath('`x.py`'), 'x.py');
});

test('package tests may import from submodules', () => {
  assert.deepEqual(
    testImportedNames('from blog.lab.notify import Dispatcher\nfrom blog.lab.notify.channels import SmsChannel, EmailChannel', 'blog.lab.notify', 'python'),
    ['Dispatcher', 'SmsChannel', 'EmailChannel'],
  );
});

test('folder prompts ask for one block per file', async () => {
  const { soloFeaturePrompt, managerPrompt } = await import('../core');
  const ctx = { languageId: 'python', fileName: 'notify/', importPath: 'blog.notify', framework: 'pytest', testFileName: 'test_notify_feature.py', fileText: '### __init__.py\n```python\n"""x"""\n```', description: 'd', layout: 'folder' as const };
  const solo = soloFeaturePrompt({ ...ctx, failures: [] });
  assert.ok(solo.user.includes('### channels.py'));
  assert.ok(solo.user.includes('COMPLETE content of that file'));
  assert.ok(!solo.system.includes('exactly one fenced code block'));
  assert.ok(managerPrompt(ctx).user.includes('each file to create'));
});

test('imports for appended code land above it, even in a nearly empty file', async () => {
  const { appendWithImports, extractCode } = await import('../core');
  const doc = '"""Lab file."""\n';
  const out = appendWithImports(doc, ['from dataclasses import dataclass'], '@dataclass\nclass A:\n    x: int');
  assert.equal(out, '"""Lab file."""\nfrom dataclasses import dataclass\n\n\n@dataclass\nclass A:\n    x: int\n');
  assert.ok(out.indexOf('import dataclass') < out.indexOf('@dataclass'));
  // a cut-off answer: opening fence, no closing one
  assert.equal(extractCode('```python\ndef f():\n    return 1'), 'def f():\n    return 1');
});

test('retries can differ per tier (paid tiers get none)', async () => {
  const calls: string[] = [];
  await runLadder(
    ['free', 'openai'],
    { attempt: async (tier) => (calls.push(tier), { tier, describe: 'x', revert: async () => undefined }), verify: async () => ({ ok: false, detail: 'no' }) },
    10,
    (t) => (t === 'openai' ? 0 : 1),
  );
  assert.deepEqual(calls, ['free', 'free', 'openai']);
});

test('rate limits and busy replies get one wait, using the time the provider asks for', async () => {
  const { retryDelayMs } = await import('../core');
  assert.equal(retryDelayMs('429 Rate limit reached ... Please try again in 14.114999999s. Need more tokens?'), 15114.999999);
  assert.equal(retryDelayMs('429 Rate limit reached ... Please try again in 2m10s.'), undefined); // too long to wait
  assert.equal(retryDelayMs('429 Too many requests'), 10000);
  assert.equal(retryDelayMs('503 [{"error":{"code":503,"message":"This model is currently experiencing high demand.","status":"UNAVAILABLE"}}]'), 5000);
  assert.equal(retryDelayMs('400 bad request'), undefined);
});

test('key tests prompt asks for a few tests aimed at the hard parts, and exact wording in the plan', async () => {
  const { keyTestsPrompt } = await import('../core');
  const ctx = { languageId: 'python', fileName: 'f.py', importPath: 'blog.f', framework: 'pytest', testFileName: 'test_f_key.py', fileText: '', description: 'cron' };
  const u = keyTestsPrompt(ctx).user;
  assert.ok(u.includes('AT MOST 6 test functions'));
  assert.ok(u.includes('exact wording'));
  assert.ok(u.includes('test_f_key.py'));
  const sum = featureSummary({ approach: 'keytests', feature: 'cron', file: 'f.py', manager: 'openai', keyTests: 5, winner: 'free', added: 200, testsPassed: 40, testsTotal: 44, graded: true, triedTiers: ['free'], seconds: 30, totals: { paidIn: 400, paidOut: 1500, freeIn: 2000, freeOut: 4000 } });
  assert.equal(sum, 'Built "cron" in f.py (plan + key tests + workers): openai wrote the plan and 5 key tests, free implemented it (+200 lines); graded by the hidden tests: 40/44 tests pass. Paid tokens 400 in / 1500 out. 30 s.');
});

test('self-test replies split into code and the model\'s own tests', async () => {
  const { splitSelfTests, selfTestFeaturePrompt } = await import('../core');
  const file = splitSelfTests('```python\ndef f():\n    return 1\n```\n\n```python\nfrom m import f\n\ndef test_f():\n    assert f() == 1\n```', 'file', 'test_m_self.py');
  assert.ok(file.code.includes('def f()'));
  assert.ok(file.tests!.includes('def test_f'));
  const folder = splitSelfTests('### a.py\n```python\nX = 1\n```\n### test_pkg_self.py\n```python\ndef test_x():\n    pass\n```', 'folder', 'test_pkg_self.py');
  assert.ok(folder.code.includes('### a.py') && !folder.code.includes('test_x'));
  assert.ok(folder.tests!.includes('def test_x'));
  assert.equal(splitSelfTests('```python\nX = 1\n```', 'file', 't.py').tests, undefined);
  const ctx = { languageId: 'python', fileName: 'f.py', importPath: 'blog.f', framework: 'pytest', testFileName: 'x', fileText: '', description: 'cron', selfTestName: 'test_f_self.py', failures: [] };
  const p = selfTestFeaturePrompt({ ...ctx, testOutput: 'FAILED test_a' });
  assert.ok(p.user.includes('test_f_self.py') && p.user.includes('failed its own tests') && p.user.includes('two fenced code blocks'));
});
