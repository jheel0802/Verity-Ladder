// Pure helpers for "Build feature" (manager + workers vs cheapest first). No vscode imports.
import { AttemptRecord, TierConfig } from './types';
import { APPROACH_LABEL, FeatureApproach } from './runlog';

/** Names a test file imports from the module under test, e.g. ["RateLimiter", "slugify"]. */
export function testImportedNames(tests: string, importPath: string, languageId: string): string[] {
  const names = new Set<string>();
  const esc = importPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (languageId === 'python') {
    // Names imported from the module itself or, for a package, from any of its submodules.
    const re = new RegExp(`^\\s*from\\s+${esc}(?:\\.\\w+)*\\s+import\\s+\\(?([^)\\n#]+)`, 'gm');
    for (const m of tests.matchAll(re)) for (const n of m[1].split(',')) if (n.trim()) names.add(n.trim().split(/\s+as\s+/)[0]);
  } else {
    const base = importPath.replace(/^\.\//, '');
    const re = new RegExp(`import\\s*\\{([^}]+)\\}\\s*from\\s*['"]\\.?\\/?${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\.[jt]sx?)?['"]`, 'g');
    for (const m of tests.matchAll(re)) for (const n of m[1].split(',')) if (n.trim()) names.add(n.trim().split(/\s+as\s+/)[0]);
  }
  return [...names];
}

export interface TokenTotals {
  paidIn: number;
  paidOut: number;
  freeIn: number;
  freeOut: number;
  costUsd?: number;
}

/** Add up tokens by paid/free tier, and the cost when the paid tiers have a price. */
export function tokenTotals(attempts: AttemptRecord[], tiers: TierConfig[], extra: { tier: string; tokensIn?: number; tokensOut?: number }[] = []): TokenTotals {
  const t: TokenTotals = { paidIn: 0, paidOut: 0, freeIn: 0, freeOut: 0 };
  let cost = 0;
  let priced = false;
  for (const a of [...attempts.filter((x) => x.produced), ...extra]) {
    const tier = tiers.find((x) => x.name === a.tier);
    const tin = a.tokensIn ?? 0;
    const tout = a.tokensOut ?? 0;
    if (tier?.paid) {
      t.paidIn += tin;
      t.paidOut += tout;
      if (tier.price) {
        priced = true;
        cost += (tin * tier.price.input + tout * tier.price.output) / 1_000_000;
      }
    } else {
      t.freeIn += tin;
      t.freeOut += tout;
    }
  }
  if (priced) t.costUsd = cost;
  return t;
}

export interface FeatureFacts {
  approach: FeatureApproach;
  feature: string;
  file: string;
  manager?: string;
  testCount?: number;
  /** Plan + key tests: how many key tests the planner wrote. */
  keyTests?: number;
  winner?: string;
  added?: number;
  testsPassed?: number;
  testsTotal?: number;
  /** For cheapest first: whether the tests were hidden from it (graded afterwards). */
  graded?: boolean;
  triedTiers: string[];
  seconds: number;
  totals: TokenTotals;
}

/** One plain sentence for the history file and the report, built from facts only. */
export function featureSummary(f: FeatureFacts): string {
  const name = `"${f.feature.length > 50 ? f.feature.slice(0, 47) + '...' : f.feature}"`;
  const where = f.file.split(/[\\/]/).pop();
  const tests = f.testsTotal ? `${f.testsPassed}/${f.testsTotal} tests pass` : undefined;
  const paid = f.totals.paidIn || f.totals.paidOut ? ` Paid tokens ${f.totals.paidIn} in / ${f.totals.paidOut} out${f.totals.costUsd !== undefined ? ` (about $${f.totals.costUsd.toFixed(4)})` : ''}.` : ' No paid tokens.';
  const secs = ` ${f.seconds.toFixed(0)} s.`;
  const graded = f.graded ? (tests ? `; graded by the hidden tests: ${tests}` : '; the hidden tests could not run') : '; only checked that it compiles';
  const label = APPROACH_LABEL[f.approach].toLowerCase();
  const fail = (what: string) => `Could not build ${name} in ${where} (${label}): ${what}.${paid}${secs}`;
  const tried = f.triedTiers.length ? `tried ${f.triedTiers.join(', ')}` : 'no tier could run';
  if (f.approach === 'manager') {
    const plan = f.manager ? `${f.manager} wrote the plan and ${f.testCount ?? '?'} tests` : 'no manager could run';
    if (!f.winner) return fail(`${plan}; ${f.triedTiers.length ? `${f.triedTiers.join(', ')} could not make them pass` : 'no worker could run'}${tests ? ` (best: ${tests})` : ''}`);
    return `Built ${name} in ${where} (${label}): ${plan}, ${f.winner} implemented it${f.added ? ` (+${f.added} lines)` : ''}, ${tests ?? 'tests passed'}.${paid}${secs}`;
  }
  if (f.approach === 'plan' || f.approach === 'keytests') {
    const plan = f.manager ? `${f.manager} wrote the plan${f.approach === 'keytests' ? ` and ${f.keyTests ?? '?'} key tests` : ''}` : 'no planner could run';
    if (!f.winner) return fail(`${plan}; ${tried}`);
    return `Built ${name} in ${where} (${label}): ${plan}, ${f.winner} implemented it${f.added ? ` (+${f.added} lines)` : ''}${graded}.${paid}${secs}`;
  }
  if (!f.winner) return fail(tried);
  return `Built ${name} in ${where} (${label}): ${f.winner} wrote it${f.added ? ` (+${f.added} lines)` : ''}${graded}.${paid}${secs}`;
}

export interface ModelTokens {
  tier: string;
  model: string;
  paid: boolean;
  role: 'manager' | 'worker';
  calls: number;
  tokensIn: number;
  tokensOut: number;
  costUsd?: number;
}

/** Tokens per model (failed attempts included, since they are billed too), with the manager on its own row. */
export function tokensByModel(
  attempts: AttemptRecord[],
  tiers: TierConfig[],
  manager?: { tier: string; model?: string; tokensIn?: number; tokensOut?: number },
): ModelTokens[] {
  const rows = new Map<string, ModelTokens>();
  const add = (role: 'manager' | 'worker', tierName: string, model: string | undefined, tin = 0, tout = 0) => {
    const tier = tiers.find((t) => t.name === tierName);
    const m = model ?? tier?.model ?? tierName;
    const key = `${role}|${tierName}|${m}`;
    const row = rows.get(key) ?? { tier: tierName, model: m, paid: !!tier?.paid, role, calls: 0, tokensIn: 0, tokensOut: 0 };
    row.calls++;
    row.tokensIn += tin;
    row.tokensOut += tout;
    if (tier?.paid && tier.price) row.costUsd = (row.costUsd ?? 0) + (tin * tier.price.input + tout * tier.price.output) / 1_000_000;
    rows.set(key, row);
  };
  if (manager) add('manager', manager.tier, manager.model, manager.tokensIn, manager.tokensOut);
  for (const a of attempts) if (a.produced) add('worker', a.tier, a.model, a.tokensIn, a.tokensOut);
  return [...rows.values()];
}
