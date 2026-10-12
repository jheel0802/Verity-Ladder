import { test } from 'node:test';
import assert from 'node:assert/strict';
import { categorize, lineDiff, suspicion, unfixableByRule, summarize, buildHistory } from '../core';

test('categorize maps checker codes and messages to plain words', () => {
  assert.equal(categorize('reportUndefinedVariable', '"txt" is not defined'), 'unknown name');
  assert.equal(categorize('2339', "Property 'maxx' does not exist on type 'Math'"), 'unknown attribute');
  assert.equal(categorize('', 'Expected ":"'), 'syntax error');
});

test('lineDiff counts changed lines', () => {
  assert.deepEqual(lineDiff('a\nb\nc', 'a\nB\nc\nd'), { added: 2, removed: 1 });
  assert.deepEqual(lineDiff('x', 'x'), { added: 0, removed: 0 });
});

test('suspicion flags hidden or deleted errors but not real fixes', () => {
  const before = 'import expense_ocr\n\ndef read(p):\n    return expense_ocr.scan(p)';
  assert.match(suspicion(before, 'def read(p):\n    return {}', ['import expense_ocr']) ?? '', /deleted the line/);
  assert.match(suspicion(before, 'try:\n    import expense_ocr\nexcept ImportError:\n    expense_ocr = None\n\ndef read(p):\n    return expense_ocr.scan(p)', ['import expense_ocr']) ?? '', /try\/except/);
  assert.match(suspicion('x = 1', 'x = foo()  # type: ignore', ['x = 1']) ?? '', /ignore comment/);
  // a real typo fix keeps the line
  assert.equal(suspicion('    return txt[:limit]', '    return text[:limit]', ['    return txt[:limit]']), undefined);
});

test('rules catch errors no edit can fix', () => {
  assert.match(unfixableByRule('reportMissingImports', 'Import "expense_ocr" could not be resolved', 'python')!.advice, /pip install expense_ocr/);
  assert.match(unfixableByRule('reportMissingImports', 'Import ".reporting" could not be resolved', 'python')!.reason, /does not exist in this project/);
  assert.match(unfixableByRule('2307', "Cannot find module 'lodash/fp' or its corresponding type declarations.", 'javascript')!.advice, /npm install lodash/);
  assert.equal(unfixableByRule('reportUndefinedVariable', '"x" is not defined', 'python'), undefined);
});

test('summaries read as plain sentences', () => {
  assert.equal(
    summarize({ type: 'fix', file: 'blog/triage_lab/p1_typos.py', symbol: 'card', categories: ['unknown name', 'wrong call', 'wrong call'], errorCount: 3, winner: 'local', seconds: 14.9, added: 3, removed: 3, triedTiers: ['local'] }),
    'Fixed 3 errors in `card` (p1_typos.py): unknown name, wrong call. local, 15 s, +3/−3 lines.',
  );
  assert.match(
    summarize({ type: 'fix', file: 'u_missing_package.py', categories: [], errorCount: 0, seconds: 0, triedTiers: [], skipped: [{ reason: 'package `expense_ocr` is not installed', advice: 'run `pip install expense_ocr`' }] }),
    /^Skipped in u_missing_package.py: package `expense_ocr` is not installed; run `pip install expense_ocr`\.$/,
  );
  assert.match(
    summarize({ type: 'fix', file: 'u.py', symbol: 'header', categories: ['unknown attribute'], errorCount: 1, seconds: 30, triedTiers: ['local', 'free', 'openai'] }),
    /Could not fix 1 error \(unknown attribute\) in `header` \(u.py\)\. Tried local, free, openai\./,
  );
  assert.match(summarize({ type: 'fix', file: 'a.py', categories: ['missing import'], errorCount: 1, winner: 'free', seconds: 2, added: 0, removed: 1, flag: 'deleted the line with the error', triedTiers: ['free'] }), /^⚠️ review: deleted the line/);
});

test('history lists open issues first', () => {
  const md = buildHistory(
    [
      { time: '2026-10-09T20:00:00Z', file: 'a.py', summary: 'Fixed 1 error in a.py', open: false, outcome: 'kept' },
      { time: '2026-10-09T20:05:00Z', file: 'b.py', summary: 'Could not fix 1 error in b.py', open: true },
    ],
    'round-3',
  );
  assert.match(md, /## Open issues\n\n- 2026-10-09 20:05 · Could not fix 1 error in b.py/);
  assert.match(md, /Recent work[\s\S]*b\.py[\s\S]*a\.py \(kept\)|Recent work[\s\S]*Could not fix[\s\S]*Fixed 1 error in a.py \(kept\)/);
});

test('inventing a value for an undefined constant is flagged', () => {
  const before = 'def needs(amount):\n    return amount > APPROVAL_LIMIT';
  const after = 'APPROVAL_LIMIT = Decimal("500")\n\ndef needs(amount):\n    return amount > APPROVAL_LIMIT';
  assert.match(suspicion(before, after, ['    return amount > APPROVAL_LIMIT'], ['APPROVAL_LIMIT']) ?? '', /made up a value for `APPROVAL_LIMIT`/);
  // a lowercase typo fix is not flagged
  assert.equal(suspicion('return txt', 'return text', ['return txt'], ['txt']), undefined);
});

test('Django and DRF checker false alarms are recognised', async () => {
  const { djangoFalseAlarm } = await import('../core');
  const models = ['class Post(models.Model):\n    title = models.CharField()\n\nclass Comment(models.Model):\n    post = models.ForeignKey(Post, related_name="comments")'];
  assert.match(djangoFalseAlarm('Cannot access attribute "id" for class "Post*"', models)!.reason, /Django adds `id`/);
  assert.match(djangoFalseAlarm('Cannot access attribute "comments" for class "Post"', models)!.reason, /Django adds `comments`/);
  assert.match(djangoFalseAlarm('Cannot access attribute "post_id" for class "Comment*"', models)!.reason, /false alarm/);
  assert.match(djangoFalseAlarm('Cannot access attribute "query_params" for class "HttpRequest"', [])!.reason, /REST Framework/);
  // a real typo on a model is NOT excused
  assert.equal(djangoFalseAlarm('Cannot access attribute "titel" for class "Post"', models), undefined);
  // a class that is not a model is NOT excused
  assert.equal(djangoFalseAlarm('Cannot access attribute "id" for class "Member"', models), undefined);
});

test('inventing a function for an undefined name is flagged', () => {
  const before = 'SETTINGS = load_lab_settings()';
  const after = 'def load_lab_settings():\n    return {}\n\nSETTINGS = load_lab_settings()';
  assert.match(suspicion(before, after, [before], ['load_lab_settings']) ?? '', /made up a definition for `load_lab_settings`/);
  // adding an import is a real fix, not invention
  assert.equal(suspicion('x = datetime.now()', 'from datetime import datetime\nx = datetime.now()', ['x = datetime.now()'], ['datetime']), undefined);
});
