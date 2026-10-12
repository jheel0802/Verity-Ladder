import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findCaseIds, buildReport, parseLog, RunRecord } from '../core';

test('finds lab case IDs and ignores look-alikes', () => {
  assert.deepEqual(findCaseIds('return txt  # P-08\nfoo()  # R2-03 and U-05, again P-08'), ['P-08', 'R2-03', 'U-05']);
  assert.deepEqual(findCaseIds('UTF-8 and ISO-8601 and A-12'), []);
});

function run(over: Partial<RunRecord>): RunRecord {
  return {
    event: 'run', id: 'x', time: '2026-10-09T20:00:00.000Z', workspace: 'bug-hunt-practice', file: 'blog/triage_lab/p1_typos.py',
    lines: [8], cases: ['P-08'], type: 'fix', startTier: 'local', ladder: ['local', 'free'], reasons: ['default starting tier'],
    contextTokens: 134, attempts: [], totalMs: 1000, ...over,
  };
}

test('report counts tiers, escalations, outcomes and latest per case', () => {
  const lines = [
    run({ id: 'a', cases: ['P-08'], winner: 'local', winnerPaid: false,
      attempts: [{ tier: 'local', produced: true, ok: true, detail: 'ok', ms: 15000, model: 'qwen2.5-coder:3b', tokensIn: 352, tokensOut: 166 }] }),
    run({ id: 'b', cases: ['U-03'], winner: 'free', winnerPaid: false,
      attempts: [
        { tier: 'local', produced: true, ok: false, detail: 'still', ms: 30000, model: 'qwen2.5-coder:3b' },
        { tier: 'free', produced: true, ok: true, detail: 'ok', ms: 2000, model: 'openai/gpt-oss-120b' },
      ] }),
    run({ id: 'c', cases: [], stoppedReason: 'no tier passed the check',
      attempts: [{ tier: 'frontier', produced: false, ok: false, detail: 'error: no value for ANTHROPIC_API_KEY', ms: 2 }] }),
  ].map((r) => JSON.stringify(r));
  lines.push(JSON.stringify({ event: 'outcome', id: 'a', time: '', outcome: 'kept' }));
  lines.push(JSON.stringify({ event: 'outcome', id: 'b', time: '', outcome: 'undone' }));
  lines.push('{broken json');
  const md = buildReport(lines.join('\n'));
  assert.equal(parseLog(lines.join('\n')).runs.length, 3);
  assert.match(md, /\| Runs \| 3 \|/);
  assert.match(md, /\| Needed escalation \| 1 \|/);
  assert.match(md, /possible false pass\) \| 1 \|/);
  assert.match(md, /\| local \| qwen2.5-coder:3b \| 2 \| 1 \| 50% \|/);
  assert.match(md, /\| U-03 \| local \| local ✗ → free ✓ \| passed at free \| undone \|/);
  assert.match(md, /frontier ⚠/);
});

test('empty log gives a friendly report', () => {
  assert.match(buildReport(''), /No runs logged yet/);
});
