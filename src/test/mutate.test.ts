import { test } from 'node:test';
import assert from 'node:assert/strict';
import { maskCode, makeMutants, describeMissed, scoreText } from '../core';

test('maskCode blanks strings and comments, keeps positions', () => {
  const py = 'x = "a < b"  # if a < b\nif a < b:\n    """doc a < b"""\n';
  const m = maskCode(py, 'python');
  assert.equal(m.length, py.length);
  assert.ok(!m.split('\n')[0].includes('<'));
  assert.ok(m.split('\n')[1].includes(' < '));
  assert.ok(!m.split('\n')[2].includes('<'));
  const js = 'const s = `a < b`; // a < b\nif (a < b) {}\n/* a < b */';
  const mj = maskCode(js, 'javascript');
  assert.equal(mj.split('\n')[0].includes('<'), false);
  assert.equal(mj.split('\n')[1].includes(' < '), true);
  assert.equal(mj.split('\n')[2].includes('<'), false);
});

test('makeMutants: python operators, booleans, numbers; skips defs, imports, strings', () => {
  const code = [
    'import os',
    'def clamp(n, lo=0, hi=10):',
    '    """Return n within lo..hi, e.g. 5 < 7."""',
    '    if n < lo and lo is not None:',
    '        return lo',
    '    return min(n, hi) + 0',
  ].join('\n');
  const ms = makeMutants(code, 'python', 1, 99, 50);
  const changes = ms.map((m) => `${m.line}:${m.change}`);
  assert.ok(changes.includes('4:`<` changed to `<=`'));
  assert.ok(changes.includes('4:`and` changed to `or`'));
  assert.ok(changes.includes('4:`not` removed'));
  assert.ok(changes.includes('6:`+` changed to `-`'));
  assert.ok(changes.includes('6:`0` changed to `1`'));
  assert.ok(!ms.some((m) => m.line <= 3), 'no mutants in import, def or docstring lines');
  for (const m of ms) assert.notEqual(m.text, code);
  assert.equal(ms.find((m) => m.change === '`<` changed to `<=`')!.text.split('\n')[3], '    if n <= lo and lo is not None:');
});

test('makeMutants: js, no generics or arrows, === handled once', () => {
  const code = 'export function f(a: Array<number>, b: number): boolean {\n  const g = (x) => x;\n  return a.length === b && !a.includes(1);\n}';
  const ms = makeMutants(code, 'typescript', 1, 99, 50);
  const changes = ms.map((m) => m.change);
  assert.ok(changes.includes('`===` changed to `!==`'));
  assert.ok(!changes.some((c) => c.includes('`==`')));
  assert.ok(changes.includes('`&&` changed to `||`'));
  assert.ok(changes.includes('`!` removed'));
  assert.ok(changes.includes('`1` changed to `2`'));
  assert.ok(!ms.some((m) => m.line === 1 || m.line === 2));
});

test('makeMutants: respects the line range and the cap, spread across lines', () => {
  const lines = Array.from({ length: 30 }, (_, i) => `x${i} = a${i} + ${i} - 1 if a < b else 2`);
  const all = makeMutants(lines.join('\n'), 'python', 5, 9, 1000);
  assert.ok(all.every((m) => m.line >= 5 && m.line <= 9));
  const capped = makeMutants(lines.join('\n'), 'python', 1, 30, 10);
  assert.equal(capped.length, 10);
  assert.ok(new Set(capped.map((m) => m.line)).size >= 8, 'spread over many lines');
});

test('scoreText and describeMissed', () => {
  const ms = makeMutants('def f(a):\n    return a > 1\n', 'python');
  assert.equal(scoreText({ total: 4, caught: 3, missed: [] }), 'tests catch 3 of 4 deliberate bugs (75%)');
  assert.equal(scoreText({ total: 0, caught: 0, missed: [] }), 'no code to mutate');
  assert.match(describeMissed({ total: 2, caught: 0, missed: ms }), /line 2: `>` changed to `>=` \(`return a >= 1`\)/);
});
