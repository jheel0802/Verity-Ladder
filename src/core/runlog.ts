import { AttemptRecord, RequestType } from './types';

/** ladder = cheapest first, direct = frontier writes it, plan = frontier plan + free workers, keytests = plan + a few tests for the hard parts + free workers, manager = plan + full tests + free workers. */
export type FeatureApproach = 'ladder' | 'selftest' | 'direct' | 'plan' | 'keytests' | 'manager' | 'known' | 'knownself' | 'knownplan';

export const APPROACH_LABEL: Record<FeatureApproach, string> = {
  ladder: 'Cheapest first',
  selftest: 'Cheapest first + self-tests',
  known: 'Free + project tests',
  knownself: 'Free + project tests + self-tests',
  knownplan: 'Plan + free + project tests',
  direct: 'Frontier direct',
  plan: 'Plan + workers',
  keytests: 'Plan + key tests + workers',
  manager: 'Plan + tests + workers',
};

/** One line in ~/.verity/runs.jsonl per request. */
export interface RunRecord {
  event: 'run';
  id: string;
  time: string;
  workspace: string;
  file: string;
  lines: number[];
  /** Lab case IDs found on the targeted lines or selection, e.g. ["P-08", "P-09"]. */
  cases: string[];
  type: RequestType;
  startTier: string;
  ladder: string[];
  reasons: string[];
  contextTokens: number;
  attempts: (AttemptRecord & { model?: string })[];
  winner?: string;
  winnerPaid?: boolean;
  stoppedReason?: string;
  totalMs: number;
  /** One plain sentence built from the facts above (no AI). */
  summary?: string;
  symbol?: string;
  categories?: string[];
  added?: number;
  removed?: number;
  /** Passed the check but looked like it hid the problem. */
  flag?: string;
  /** Write tests: how many deliberate bugs the kept tests caught, e.g. "9/12". */
  testStrength?: string;
  /** Errors skipped by rules because no code edit can fix them. */
  skipped?: { reason: string; advice: string }[];
  /** Build feature only: which approach ran, how the tests went, and what it cost. */
  approach?: FeatureApproach;
  /** Feature name or description, so runs of the same feature can be compared. */
  feature?: string;
  testsPassed?: number;
  testsTotal?: number;
  /** The project's own tests (the ones the models could see). */
  knownPassed?: number;
  knownTotal?: number;
  paidTokensIn?: number;
  paidTokensOut?: number;
  freeTokensIn?: number;
  freeTokensOut?: number;
  /** Estimated cost in US dollars, when the paid tiers have a "price". */
  costUsd?: number;
  /** Tokens per model for this run (manager and every worker call, failed ones included). */
  byModel?: { tier: string; model: string; paid: boolean; role: 'manager' | 'worker'; calls: number; tokensIn: number; tokensOut: number; costUsd?: number }[];
  /** Tokens the manager spent writing the plan and tests. */
  managerTokensIn?: number;
  managerTokensOut?: number;
}

/** Written later when the person presses Keep or Undo on a passing change. */
export interface OutcomeRecord {
  event: 'outcome';
  id: string;
  time: string;
  outcome: 'kept' | 'undone';
}

export type LogRecord = RunRecord | OutcomeRecord;

/** Case IDs used in the error lab: P-01, R2-03, U-05, X-02, J-07, F-01, T-04. */
export function findCaseIds(text: string): string[] {
  const ids = text.match(/\b(?:R2|[PUXJFT])-\d{2}\b/g) ?? [];
  return [...new Set(ids)].sort();
}

export function parseLog(text: string): { runs: RunRecord[]; outcomes: Map<string, OutcomeRecord['outcome']> } {
  const runs: RunRecord[] = [];
  const outcomes = new Map<string, OutcomeRecord['outcome']>();
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line) as LogRecord;
      if (r.event === 'run') runs.push(r);
      else if (r.event === 'outcome') outcomes.set(r.id, r.outcome);
    } catch {
      /* skip a damaged line rather than failing the whole report */
    }
  }
  return { runs, outcomes };
}

function cell(s: string): string {
  return s.replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

function secs(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`;
}

/** Markdown report over every logged run: totals, per tier, per lab case, and every run. */
export function buildReport(text: string, now = new Date()): string {
  const { runs, outcomes } = parseLog(text);
  if (!runs.length) return '# Verity Ladder report\n\nNo runs logged yet.\n';
  const outcomeOf = (r: RunRecord) => (r.winner ? outcomes.get(r.id) ?? 'pending' : 'n/a');

  const solved = runs.filter((r) => r.winner);
  const free = solved.filter((r) => !r.winnerPaid);
  const escalated = runs.filter((r) => r.attempts.some((a) => a.produced && !a.ok));
  const undone = solved.filter((r) => outcomeOf(r) === 'undone');
  const out: string[] = [];

  out.push('# Verity Ladder report', '', `Generated ${now.toLocaleString()} from ${runs.length} runs.`, '');
  out.push('## Totals', '', '| Measure | Value |', '| --- | --- |');
  out.push(`| Runs | ${runs.length} |`);
  out.push(`| Passed the check | ${solved.length} (${Math.round((solved.length / runs.length) * 100)}%) |`);
  out.push(`| Solved for free | ${free.length} of ${solved.length} |`);
  out.push(`| Needed escalation | ${escalated.length} |`);
  out.push(`| Passed but you pressed Undo (possible false pass) | ${undone.length} |`);
  out.push(`| Passed but flagged for review (looked like it hid the error) | ${solved.filter((r) => r.flag).length} |`);
  out.push(`| Skipped by rules, no model called (needs a person) | ${runs.filter((r) => r.skipped?.length && !r.attempts.length).length} |`);
  out.push(`| No tier passed or could run | ${runs.length - solved.length} |`, '');

  // Per tier
  const tiers = new Map<string, { tries: number; pass: number; ms: number; tin: number; tout: number; models: Set<string> }>();
  for (const r of runs) {
    for (const a of r.attempts) {
      if (!a.produced) continue;
      const t = tiers.get(a.tier) ?? { tries: 0, pass: 0, ms: 0, tin: 0, tout: 0, models: new Set<string>() };
      t.tries++;
      if (a.ok) t.pass++;
      t.ms += a.ms;
      t.tin += a.tokensIn ?? 0;
      t.tout += a.tokensOut ?? 0;
      if (a.model) t.models.add(a.model);
      tiers.set(a.tier, t);
    }
  }
  out.push('## By tier', '', '| Tier | Model | Attempts | Passed | Pass rate | Avg time | Tokens in / out |', '| --- | --- | --- | --- | --- | --- | --- |');
  for (const [name, t] of tiers) {
    out.push(
      `| ${name} | ${cell([...t.models].join(', ') || '-')} | ${t.tries} | ${t.pass} | ${Math.round((t.pass / t.tries) * 100)}% | ${secs(t.ms / t.tries)} | ${t.tin} / ${t.tout} |`,
    );
  }
  out.push('');

  const features = runs.filter((r) => r.type === 'feature' && r.approach);
  if (features.length) out.push(...featureSection(features, outcomeOf), '');

  // Per lab case: latest run that mentions it
  const latest = new Map<string, RunRecord>();
  for (const r of runs) for (const c of r.cases) latest.set(c, r);
  if (latest.size) {
    out.push('## Lab cases (latest run of each)', '', 'Compare with the "Expected" column in TRIAGE_ERRORS.md.', '');
    out.push('| Case | Started at | Tried | Result | Your call |', '| --- | --- | --- | --- | --- |');
    for (const c of [...latest.keys()].sort()) {
      const r = latest.get(c)!;
      const tried = r.attempts.filter((a) => a.produced || a.detail.startsWith('error')).map((a) => `${a.tier} ${a.produced ? (a.ok ? '✓' : '✗') : '⚠'}`).join(' → ');
      out.push(`| ${c} | ${r.startTier} | ${tried || '-'} | ${r.winner ? `passed at ${r.winner}` : cell(r.stoppedReason ?? 'failed')} | ${outcomeOf(r)} |`);
    }
    out.push('');
  }

  // Every run, newest first
  out.push('## All runs (newest first)', '', '| Time | Summary | Cases | Tried | Your call |', '| --- | --- | --- | --- | --- |');
  for (const r of [...runs].reverse()) {
    const tried = r.attempts.filter((a) => a.produced || a.detail.startsWith('error')).map((a) => `${a.tier} ${a.produced ? (a.ok ? '✓' : '✗') : '⚠'}`).join(' → ');
    const file = r.file.split(/[\\/]/).slice(-2).join('/');
    const summary = r.summary ?? `${r.type} in ${file}${r.winner ? `, passed at ${r.winner}` : ''}`;
    out.push(`| ${new Date(r.time).toLocaleString()} | ${cell(summary)} | ${r.cases.join(', ') || '-'} | ${tried || '-'} | ${outcomeOf(r)} |`);
  }
  out.push('', '✓ passed the check · ✗ failed the check and was undone · ⚠ could not run (missing key, offline, timeout)', '');
  return out.join('\n');
}

function money(n?: number): string {
  return n === undefined ? '-' : `$${n < 0.01 ? n.toFixed(4) : n.toFixed(3)}`;
}

/** Side-by-side view of the two "Build feature" approaches. */
export function featureSection(runs: RunRecord[], outcomeOf: (r: RunRecord) => string): string[] {
  const out: string[] = ['## Build feature: approaches compared', ''];
  out.push('In a comparison, the same tests grade every approach. Only "Plan + tests + workers" sees them while it works; the cost of writing them is counted there. "Plan + key tests + workers" writes its own few tests.', '');
  out.push('| Approach | Runs | All tests passed | Tests passed | Paid tokens in / out | Free tokens in / out | Est. cost | Avg time |');
  out.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const a of ['direct', 'known', 'knownself', 'knownplan', 'manager', 'keytests', 'plan', 'selftest', 'ladder'] as const) {
    const rs = runs.filter((r) => r.approach === a);
    if (!rs.length) continue;
    const graded = rs.filter((r) => r.testsTotal);
    const all = graded.filter((r) => r.testsPassed === r.testsTotal).length;
    const tp = graded.reduce((n, r) => n + (r.testsPassed ?? 0), 0);
    const tt = graded.reduce((n, r) => n + (r.testsTotal ?? 0), 0);
    const sum = (k: keyof RunRecord) => rs.reduce((n, r) => n + ((r[k] as number | undefined) ?? 0), 0);
    const costs = rs.filter((r) => r.costUsd !== undefined);
    out.push(
      `| ${APPROACH_LABEL[a]} | ${rs.length} | ${graded.length ? `${all} of ${graded.length}` : 'not graded'} | ${tt ? `${tp}/${tt}` : '-'} | ` +
        `${sum('paidTokensIn')} / ${sum('paidTokensOut')} | ${sum('freeTokensIn')} / ${sum('freeTokensOut')} | ${costs.length ? money(costs.reduce((n, r) => n + r.costUsd!, 0)) : '-'} | ${secs(sum('totalMs') / rs.length)} |`,
    );
  }
  // Per model, per approach: who actually spent the tokens.
  const byModel = new Map<string, { approach: string; role: string; model: string; tier: string; paid: boolean; calls: number; tin: number; tout: number; cost?: number }>();
  for (const r of runs) {
    for (const m of r.byModel ?? []) {
      const key = `${r.approach}|${m.role}|${m.tier}|${m.model}`;
      const row = byModel.get(key) ?? { approach: r.approach!, role: m.role, model: m.model, tier: m.tier, paid: m.paid, calls: 0, tin: 0, tout: 0 };
      row.calls += m.calls;
      row.tin += m.tokensIn;
      row.tout += m.tokensOut;
      if (m.costUsd !== undefined) row.cost = (row.cost ?? 0) + m.costUsd;
      byModel.set(key, row);
    }
  }
  if (byModel.size) {
    out.push('', '### Tokens by model', '', '| Approach | Role | Tier | Model | Paid | Calls | Tokens in | Tokens out | Est. cost |', '| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
    const order = ['direct', 'known', 'knownself', 'knownplan', 'manager', 'keytests', 'plan', 'selftest', 'ladder'];
    const rows = [...byModel.values()].sort((a, b) => order.indexOf(a.approach) - order.indexOf(b.approach) || (a.role === 'manager' ? -1 : 1) - (b.role === 'manager' ? -1 : 1));
    for (const r of rows) {
      out.push(
        `| ${APPROACH_LABEL[r.approach as FeatureApproach] ?? r.approach} | ${r.role} | ${r.tier} | ${cell(r.model)} | ${r.paid ? 'yes' : 'no'} | ${r.calls} | ${r.tin} | ${r.tout} | ${money(r.cost)} |`,
      );
    }
  }
  out.push('', '| Time | Feature | Approach | Result | Tests | Paid in / out | Free in / out | Cost | Time | Your call |', '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const r of [...runs].reverse()) {
    out.push(
      `| ${new Date(r.time).toLocaleString()} | ${cell((r.feature ?? '').slice(0, 50))} | ${APPROACH_LABEL[r.approach!] ?? r.approach} | ` +
        `${r.winner ? `done at ${r.winner}` : 'not done'} | ${r.testsTotal ? `${r.testsPassed}/${r.testsTotal}` : '-'} | ` +
        `${r.paidTokensIn ?? 0} / ${r.paidTokensOut ?? 0} | ${r.freeTokensIn ?? 0} / ${r.freeTokensOut ?? 0} | ${money(r.costUsd)} | ${secs(r.totalMs)} | ${outcomeOf(r)} |`,
    );
  }
  return out;
}
