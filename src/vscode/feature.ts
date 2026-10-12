import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import {
  AttemptRecord,
  Candidate,
  CheckResult,
  FeatureContext,
  RunRecord,
  LadderConfig,
  extractCode,
  featureSummary,
  findCaseIds,
  importHeader,
  importInsertLine,
  lineDiff,
  managerPrompt,
  parseManagerReply,
  parseTestCounts,
  soloFeaturePrompt,
  splitImports,
  testImportedNames,
  tokenTotals,
  tokensByModel,
  ModelTokens,
  workerFeaturePrompt,
  planOnlyPrompt,
  keyTestsPrompt,
  selfTestFeaturePrompt,
  splitSelfTests,
  parsePlanReply,
  FeatureApproach,
  APPROACH_LABEL,
} from '../core';
import { diagKey, editAndSettle, errorsOf } from './editor';
import { workspaceRoot } from './setup';
import { Snapshot, Target } from './target';
import { Deps, Reporter, askModel, climb, describeLadder, lastLines, planTests, runCommand, tierLabel, tierOf } from './tasks';

/** Workers: every model tier up to maxTier, cheapest first (the order in .verity.json). */
function workerLadder(config: LadderConfig): string[] {
  const names = config.tiers.filter((t) => t.provider !== 'builtin').map((t) => t.name);
  const max = config.maxTier && names.includes(config.maxTier) ? names.indexOf(config.maxTier) : names.length - 1;
  return names.slice(0, max + 1);
}

/** Manager candidates: the configured one, else paid tiers from the top down, else the highest model tier. */
function managerCandidates(config: LadderConfig): string[] {
  if (config.manager) return [config.manager];
  const models = workerLadder(config);
  const paid = models.filter((n) => tierOf(config, n).paid).reverse();
  return paid.length ? paid : models.slice(-1);
}

export type Approach = FeatureApproach;

interface RunOut {
  record: RunRecord;
  /** File it was saved to under .verity/features/, for reading or diffing later. */
  savedAs?: string;
  winner?: Candidate;
  /** The code when this approach finished, so it can be chosen at the end. */
  text?: Snapshot;
}

interface ManagerCall {
  tier: string;
  model?: string;
  tokensIn?: number;
  tokensOut?: number;
  ms: number;
}

const INTRO: Record<FeatureApproach, string> = {
  direct: 'the frontier model writes the whole feature itself, the way you would normally ask it',
  manager: 'the frontier model wrote a plan and tests; free workers implement until the tests pass',
  plan: 'the frontier model writes only a short plan (no tests); free workers implement it',
  keytests: 'the frontier model writes a plan and a few tests for the hardest parts only; free workers implement until those pass',
  selftest: 'a free model writes the feature and its own tests; the extension runs them and sends failures and hangs back to it',
  known: 'a free model writes the feature against the project\'s tests and retries until they pass',
  knownself: 'a free model writes the feature and extra tests of its own; the project\'s tests and its own must pass',
  knownplan: 'the frontier model writes a short plan; a free model implements it against the project\'s tests',
  ladder: 'free models write the feature from the description alone, escalating (free tiers only, unless "workersCanUsePaid") on compile errors',
};

/**
 * Build a feature with one approach, or compare several. In a comparison the frontier model writes
 * tests once; every approach is graded by them, but only "plan + tests + workers" sees them while it works.
 */
export interface FeatureOptions {
  /** The project's own tests: every approach sees them, and free workers retry until they pass. */
  knownTestsPath?: string;
  /** Tests that only grade (no model sees them), e.g. hidden tests written before the run. */
  graderPath?: string;
  /** The everyday route from the menu: no pickers, free models rated for features do the work. */
  quiet?: boolean;
}

const KNOWN: FeatureApproach[] = ['known', 'knownself', 'knownplan'];

export async function runFeature(deps: Deps, rep: Reporter, target: Target, description: string, approaches: FeatureApproach[], opts: FeatureOptions = {}): Promise<void> {
  const config = await deps.getConfig();
  if (!description.trim()) {
    rep.markdown('Describe the feature to build, e.g. "a thread-safe sliding window rate limiter class with allow(key)".');
    return;
  }
  if (!approaches.length) return;
  const comparing = approaches.length > 1;
  const plan = target.testPlan(config);
  if (typeof plan === 'string') {
    rep.markdown(plan);
    return;
  }
  const knownTests = opts.knownTestsPath ? fs.readFileSync(opts.knownTestsPath, 'utf8') : undefined;
  const graderTests = opts.graderPath ? fs.readFileSync(opts.graderPath, 'utf8') : undefined;
  if (approaches.some((a) => KNOWN.includes(a)) && !knownTests) {
    rep.markdown('These approaches need the project\'s tests: pick a known-tests file.');
    return;
  }
  // The frontier only writes grading tests when no grader was given.
  const needTests = (comparing && !graderTests) || approaches.includes('manager');
  if ((needTests || knownTests || graderTests || approaches.includes('keytests') || approaches.includes('selftest')) && !plan.command) {
    rep.markdown('This needs a way to run tests. Add `"testCommand"` to `.verity.json` (for example `"python -m pytest ${file} -q"`).');
    return;
  }
  await target.prepare(); // tests read the saved files
  const dir = target.dir;
  const ext = target.ext;
  let testName = target.languageId === 'python' ? `test_${target.testBase}_feature.py` : `${target.testBase}.feature.test${ext}`;
  if (fs.existsSync(path.join(dir, testName))) testName = testName.replace(/(\.test)?(\.\w+)$/, `-${Date.now()}$1$2`);
  const testUri = vscode.Uri.file(path.join(dir, testName));
  const keyName = target.languageId === 'python' ? `test_${target.testBase}_key.py` : `${target.testBase}.key.test${ext}`;
  const keyUri = vscode.Uri.file(path.join(dir, keyName));
  const selfName = target.languageId === 'python' ? `test_${target.testBase}_self.py` : `${target.testBase}.self.test${ext}`;
  const selfUri = vscode.Uri.file(path.join(dir, selfName));
  const knownName = target.languageId === 'python' ? `test_${target.testBase}_known.py` : `${target.testBase}.known.test${ext}`;
  const knownUri = vscode.Uri.file(path.join(dir, knownName));
  if (target.kind === 'folder') {
    target.ignore(testName);
    target.ignore(keyName);
    target.ignore(selfName);
    target.ignore(knownName);
  }
  const testCmd = (plan.command ?? '').split('${file}').join(JSON.stringify(testUri.fsPath));
  const keyCmd = (plan.command ?? '').split('${file}').join(JSON.stringify(keyUri.fsPath));
  const selfCmd = (plan.command ?? '').split('${file}').join(JSON.stringify(selfUri.fsPath));
  const knownCmd = (plan.command ?? '').split('${file}').join(JSON.stringify(knownUri.fsPath));
  const original = target.snapshot();
  // The project's tests live next to the code for the whole run, like a real test file.
  if (knownTests) fs.writeFileSync(knownUri.fsPath, knownTests);

  const ctx: FeatureContext = {
    languageId: target.languageId,
    fileName: target.label,
    importPath: plan.importPath,
    framework: plan.framework,
    testFileName: testName,
    fileText: target.promptText(),
    description,
    layout: target.kind,
    knownTests,
    knownTestsName: knownTests ? knownName : undefined,
  };
  // Every approach's output is saved here, so each version can be read and diffed after the run.
  const stamp = new Date().toISOString().slice(0, 16).replace('T', '_').replace(':', '');
  const slug = description.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'feature';
  const outDir = path.join(workspaceRoot() ?? dir, '.verity', 'features', `${stamp}-${slug}`);
  const save = (name: string, content: string): string => {
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, name), content);
    return name;
  };
  const relOut = vscode.workspace.asRelativePath(outDir);
  // Spending guardrails: workers stay on free tiers unless allowed, paid tiers never retry, and a run has a paid-token budget.
  const allTiers = workerLadder(config);
  // Free models rated below "feature" are skipped (unless that leaves none): they waste a try and the wait.
  const capable = (n: string) => {
    const lv = tierOf(config, n).level;
    return !lv || lv === 'feature';
  };
  const freeAll = allTiers.filter((n) => !tierOf(config, n).paid);
  const freeWorkers = freeAll.some(capable) ? freeAll.filter(capable) : freeAll;
  if (freeWorkers.length < freeAll.length) {
    rep.markdown(`Skipping ${freeAll.filter((n) => !freeWorkers.includes(n)).join(', ')}: rated below whole features.\n\n`);
  }
  const paidTiers = allTiers.filter((n) => tierOf(config, n).paid);
  // The everyday route ends with the paid models; the person is asked at that moment (see climb), not up front.
  let workers =
    opts.quiet || config.workersCanUsePaid || !freeWorkers.length ? [...freeWorkers, ...paidTiers] : freeWorkers;
  // With several free tiers, let the person pin one, so free models can be compared on the same feature.
  if (!opts.quiet && freeWorkers.length > 1 && approaches.some((a) => a !== 'direct')) {
    const items = [
      { label: 'All free tiers, cheapest first', description: freeWorkers.join(' → '), tiers: workers },
      ...freeWorkers.map((n) => ({ label: `Only ${n}`, description: tierLabel(tierOf(config, n)), tiers: [n] })),
    ];
    const pick = await vscode.window.showQuickPick(items, { title: 'Verity Ladder: which free model should do the implementing?', ignoreFocusOut: true });
    if (!pick) return;
    workers = pick.tiers;
  }
  const budget = config.maxPaidOutputTokens ?? 10000;
  let paidSpent = 0;
  const ask = async (tier: string, req: { system: string; user: string }) => {
    const paid = !!tierOf(config, tier).paid;
    if (paid && paidSpent >= budget) {
      throw new Error(`paid budget for this run is used up (${paidSpent} of ${budget} output tokens; raise "maxPaidOutputTokens" to allow more)`);
    }
    try {
      const res = await askModel(deps, rep, config, tier, req);
      if (paid) paidSpent += res.tokensOut ?? 0;
      return res;
    } catch (e) {
      // A cut-off answer is still billed.
      const m = (e as Error).message.match(/cut off at (\d+) tokens/);
      if (paid && m) paidSpent += Number(m[1]);
      throw e;
    }
  };
  const beforeKeys = target.errorKeys();
  const freeRetries = config.sameTierRetries ?? 1;
  const retries = (tier: string) => (tierOf(config, tier).paid ? 0 : freeRetries);
  rep.markdown(`Building **${description}** in ${ctx.fileName}${comparing ? `, comparing: ${approaches.map((a) => APPROACH_LABEL[a]).join(', ')}` : ''}.\n\n`);
  deps.log.appendLine(`feature "${description}" in ${target.relPath}: ${approaches.join(', ')}`);

  /** Ask the frontier (manager) tiers, top down, until one gives a usable answer. */
  const askFrontier = async <T,>(what: string, req: { system: string; user: string }, parse: (text: string) => T | undefined): Promise<{ value: T; call: ManagerCall } | undefined> => {
    for (const tier of managerCandidates(config)) {
      const t0 = Date.now();
      try {
        rep.progress(`${tier} is writing the ${what}…`);
        const res = await ask(tier, req);
        const value = parse(res.text);
        if (value === undefined) {
          deps.log.appendLine(`[${tier}] reply did not contain the ${what}`);
          continue;
        }
        return { value, call: { tier, model: res.model, tokensIn: res.tokensIn, tokensOut: res.tokensOut, ms: Date.now() - t0 } };
      } catch (e) {
        deps.log.appendLine(`[${tier}] could not write the ${what}: ${(e as Error).message}`);
      }
    }
    return undefined;
  };

  // Say up front what this may cost, and let the person back out before any paid call.
  // A single approach can be graded by the tests a comparison saved earlier for this same file, at no cost.
  let saved: { tests: string; from: string } | undefined;
  if (graderTests) saved = { tests: graderTests, from: path.basename(opts.graderPath!) };
  else if (!opts.quiet && !needTests && plan.command) {
    const featuresDir = path.join(workspaceRoot() ?? dir, '.verity', 'features');
    const runs = (fs.existsSync(featuresDir) ? fs.readdirSync(featuresDir) : [])
      .map((n) => path.join(featuresDir, n))
      .filter((d) => fs.existsSync(path.join(d, `tests${ext}`)) && (fs.existsSync(path.join(d, 'comparison.md')) ? fs.readFileSync(path.join(d, 'comparison.md'), 'utf8').includes(target.relPath) : false))
      .sort()
      .reverse();
    if (runs.length) {
      const items = [
        ...runs.map((d) => ({ label: `Grade with the tests saved in ${path.basename(d)}`, description: `${(fs.readFileSync(path.join(d, `tests${ext}`), 'utf8').match(/^\s*(async\s+)?def\s+test_|\b(it|test)\s*\(/gm) ?? []).length} test functions, no cost`, dir: d as string | undefined })),
        { label: "Don't grade", description: 'only the approach\'s own check', dir: undefined },
      ];
      const pick = await vscode.window.showQuickPick(items, { title: 'Verity Ladder: grade the result with tests from an earlier comparison?', ignoreFocusOut: true });
      if (!pick) return;
      if (pick.dir) saved = { tests: fs.readFileSync(path.join(pick.dir, `tests${ext}`), 'utf8'), from: path.basename(pick.dir) };
    }
  }
  const paidCalls =
    (needTests ? 1 : 0) + approaches.filter((a) => ['direct', 'plan', 'keytests', 'knownplan'].includes(a)).length + (workers.some((n) => tierOf(config, n).paid) ? approaches.length : 0);
  if (paidCalls > 0 && !opts.quiet) {
    const go = await vscode.window.showInformationMessage(
      `Verity Ladder: this run makes about ${paidCalls} paid call${paidCalls === 1 ? '' : 's'} (${managerCandidates(config)[0]}), capped at ${budget} paid output tokens.`,
      { modal: true, detail: `Workers use ${workers.some((n) => tierOf(config, n).paid) ? 'all tiers, including paid ones' : 'free tiers only'}. Paid tiers never retry. Change with "maxPaidOutputTokens" and "workersCanUsePaid" in .verity.json.` },
      'Start',
    );
    if (go !== 'Start') {
      rep.markdown('Cancelled before any model was called.');
      return;
    }
    // Already agreed to for this run: do not ask again for each paid call.
    rep = { ...rep, confirmPaid: async () => true };
  }

  // ---------------------------------------------------------- frontier writes plan + tests (also the grader)
  let mgr: { plan: string; tests: string; call: ManagerCall } | undefined;
  let testCount: number | undefined;
  if (needTests) {
    const got = await askFrontier('plan and tests', managerPrompt(ctx), parseManagerReply);
    if (!got) {
      rep.markdown('No frontier tier could write the plan and tests (check the paid tier keys with **Test setup**, or set `"manager"` in `.verity.json`). Nothing was changed.');
      return;
    }
    mgr = { ...got.value, call: got.call };
    fs.writeFileSync(testUri.fsPath, mgr.tests);
    const testDoc = await vscode.workspace.openTextDocument(testUri);
    await vscode.window.showTextDocument(testDoc, { preview: false, preserveFocus: true, viewColumn: vscode.ViewColumn.Beside });
    testCount = (mgr.tests.match(target.languageId === 'python' ? /^\s*(async\s+)?def\s+test_/gm : /\b(it|test)\s*\(/g) ?? []).length;
    rep.markdown(
      `**${got.call.tier}** (${got.call.model ?? tierLabel(tierOf(config, got.call.tier))}) wrote the plan and ${testCount} test functions in ${testName} ` +
        `(${got.call.tokensIn} tokens in, ${got.call.tokensOut} out, ${(got.call.ms / 1000).toFixed(0)} s).\n\n\`\`\`\n${mgr.plan}\n\`\`\`\n\n`,
    );
    deps.log.appendLine(`plan and tests by ${got.call.tier}: ${got.call.tokensIn} in, ${got.call.tokensOut} out, ${got.call.ms} ms\n${mgr.plan}`);
    save('plan (with tests).md', `# Plan written with the tests\n\nBy ${got.call.tier} (${got.call.model ?? ''}), ${got.call.tokensIn} tokens in, ${got.call.tokensOut} out.\n\n\`\`\`\n${mgr.plan}\n\`\`\`\n`);
    save(`tests${ext}`, mgr.tests);
  }
  // The tests that grade approaches which do not see them: the manager's, or ones saved by an earlier comparison.
  const grader = mgr ? { tests: mgr.tests, from: 'this run' } : saved;
  if (saved) {
    fs.writeFileSync(testUri.fsPath, saved.tests);
    testCount = (saved.tests.match(target.languageId === 'python' ? /^\s*(async\s+)?def\s+test_/gm : /\b(it|test)\s*\(/g) ?? []).length;
    save(`tests${ext}`, saved.tests);
    rep.markdown(`Grading with the ${testCount} test functions in ${saved.from} (no model sees them, no cost).\n\n`);
  }
  // Names come from the tests the models may see: the project's tests if given, never the hidden ones.
  const names = knownTests ? testImportedNames(knownTests, plan.importPath, target.languageId) : grader ? testImportedNames(grader.tests, plan.importPath, target.languageId) : [];
  if (knownTests) save(`known tests${ext}`, knownTests);
  const namedDescription = names.length ? `${description}\nName the new code exactly: ${names.join(', ')}.` : description;

  const compileCheck = (): CheckResult => {
    // Tests decide whether the code works, so only errors that stop it running fail here (not type-style findings).
    const introduced = target.newErrors(beforeKeys, true);
    return introduced.length ? { ok: false, detail: introduced.slice(0, 4).join('; ') } : { ok: true, detail: 'compiles with no new errors' };
  };
  const runTestsNow = async (cmd = testCmd) => {
    const r = await runCommand(cmd, plan.cwd);
    const c = parseTestCounts(r.output);
    return { ok: r.code === 0, code: r.code, output: r.output, counts: c ? { passed: c.passed, total: c.passed + c.failed } : undefined };
  };
  const candidate = (tier: string, applied: { added: number }, res: { tokensIn?: number; tokensOut?: number; model?: string }, before: Snapshot): Candidate => ({
    tier,
    describe: `added ${applied.added} lines`,
    added: applied.added,
    removed: 0,
    tokensIn: res.tokensIn,
    tokensOut: res.tokensOut,
    model: res.model ?? tierOf(config, tier).model,
    revert: () => target.restore(before),
  });

  const record = (
    a: FeatureApproach,
    startedAt: number,
    result: { winner?: Candidate; attempts: AttemptRecord[]; stoppedReason?: string },
    planner: ManagerCall | undefined,
    tests: { passed: number; total: number } | undefined,
    graded: boolean,
    keyTests?: number,
    known?: { passed: number; total: number },
  ): RunRecord => {
    const extra = planner ? [{ tier: planner.tier, tokensIn: planner.tokensIn, tokensOut: planner.tokensOut }] : [];
    const totals = tokenTotals(result.attempts, config.tiers, extra);
    const winnerTier = result.winner ? tierOf(config, result.winner.tier) : undefined;
    const rec: RunRecord = {
      event: 'run',
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      time: new Date().toISOString(),
      workspace: vscode.workspace.workspaceFolders?.[0]?.name ?? '',
      file: target.relPath,
      lines: [],
      cases: findCaseIds(description),
      type: 'feature',
      startTier: result.attempts[0]?.tier ?? workers[0],
      ladder: [...new Set(result.attempts.map((x) => x.tier))],
      reasons: [APPROACH_LABEL[a]],
      contextTokens: Math.ceil((ctx.fileText.length + description.length) / 4),
      attempts: result.attempts,
      winner: result.winner?.tier,
      winnerPaid: winnerTier ? !!winnerTier.paid : undefined,
      stoppedReason: result.winner ? undefined : result.stoppedReason,
      totalMs: Date.now() - startedAt + (planner?.ms ?? 0),
      added: result.winner?.added,
      removed: 0,
      approach: a,
      feature: description,
      testsPassed: tests?.passed,
      testsTotal: tests?.total,
      knownPassed: known?.passed,
      knownTotal: known?.total,
      paidTokensIn: totals.paidIn,
      paidTokensOut: totals.paidOut,
      freeTokensIn: totals.freeIn,
      freeTokensOut: totals.freeOut,
      costUsd: totals.costUsd,
      byModel: tokensByModel(result.attempts, config.tiers, planner),
      managerTokensIn: planner?.tokensIn,
      managerTokensOut: planner?.tokensOut,
    };
    rec.summary = featureSummary({
      approach: a,
      feature: description,
      file: rec.file,
      manager: planner?.tier,
      testCount,
      keyTests,
      winner: result.winner?.tier,
      added: result.winner?.added,
      testsPassed: tests?.passed,
      testsTotal: tests?.total,
      graded,
      triedTiers: [...new Set(result.attempts.filter((x) => x.produced).map((x) => x.tier))],
      seconds: rec.totalMs / 1000,
      totals,
    });
    deps.writeLog(rec);
    deps.log.appendLine(`summary: ${rec.summary}`);
    for (const x of result.attempts) deps.log.appendLine(`  ${x.tier}: ${x.produced ? (x.ok ? 'PASS' : 'FAIL') : 'skipped'} (${x.ms} ms) ${x.detail}`);
    for (const m of rec.byModel ?? []) deps.log.appendLine(`  tokens ${m.role} ${m.tier} (${m.model}): ${m.calls} call(s), ${m.tokensIn} in, ${m.tokensOut} out${m.paid ? ', paid' : ''}`);
    void deps.savings.record(winnerTier, 'feature', target.languageId, result.attempts);
    return rec;
  };

  // ---------------------------------------------------------- one approach
  const runApproach = async (a: FeatureApproach): Promise<RunOut> => {
    const startedAt = Date.now();
    const label = APPROACH_LABEL[a];
    rep.markdown(`\n\n**${label}:** ${INTRO[a]}${grader && a !== 'manager' ? '. The full tests grade it afterwards; it never sees them' : ''}.\n\n`);

    // Plan only: a separate, short frontier call, so its real cost is measured.
    let planner: ManagerCall | undefined = a === 'manager' ? mgr?.call : undefined;
    let planText = a === 'manager' ? mgr?.plan : undefined;
    if (a === 'plan' || a === 'knownplan') {
      const got = await askFrontier('plan', planOnlyPrompt({ ...ctx, description: namedDescription }), (t) => parsePlanReply(t) || undefined);
      if (!got) {
        const rec = record(a, startedAt, { attempts: [], stoppedReason: 'no frontier tier could write the plan' }, undefined, undefined, false);
        rep.markdown(`❌ ${rec.summary}\n\n`);
        return { record: rec };
      }
      planner = got.call;
      planText = got.value;
      rep.markdown(`${got.call.tier} wrote the plan (${got.call.tokensIn} in, ${got.call.tokensOut} out):\n\n\`\`\`\n${planText}\n\`\`\`\n\n`);
      save('plan (plan only).md', `# Plan only (no tests)\n\nBy ${got.call.tier} (${got.call.model ?? ''}), ${got.call.tokensIn} tokens in, ${got.call.tokensOut} out.\n\n\`\`\`\n${planText}\n\`\`\`\n`);
    }
    // Plan + key tests: one frontier call for a plan and a handful of tests aimed at the hard parts.
    let keyTests: string | undefined;
    let keyCount: number | undefined;
    let selfTests: string | undefined;
    if (a === 'keytests') {
      const got = await askFrontier('plan and key tests', keyTestsPrompt({ ...ctx, description: namedDescription, testFileName: keyName }), parseManagerReply);
      if (!got) {
        const rec = record(a, startedAt, { attempts: [], stoppedReason: 'no frontier tier could write the plan and key tests' }, undefined, undefined, false);
        rep.markdown(`❌ ${rec.summary}\n\n`);
        return { record: rec };
      }
      planner = got.call;
      planText = got.value.plan;
      keyTests = got.value.tests;
      keyCount = (keyTests.match(target.languageId === 'python' ? /^\s*(async\s+)?def\s+test_/gm : /\b(it|test)\s*\(/g) ?? []).length;
      fs.writeFileSync(keyUri.fsPath, keyTests);
      rep.markdown(`${got.call.tier} wrote the plan and ${keyCount} key tests (${got.call.tokensIn} in, ${got.call.tokensOut} out):\n\n\`\`\`\n${planText}\n\`\`\`\n\n`);
      save('plan (key tests).md', `# Plan written with the key tests\n\nBy ${got.call.tier} (${got.call.model ?? ''}), ${got.call.tokensIn} tokens in, ${got.call.tokensOut} out.\n\n\`\`\`\n${planText}\n\`\`\`\n`);
      save(`key tests${ext}`, keyTests);
    }

    const tiers = a === 'direct' ? managerCandidates(config) : workers;
    let lastOutput = '';
    let best: { passed: number; total: number } | undefined;
    let lastTry: { tier: string; text: Snapshot } | undefined;
    const result = await climb(
      config,
      tiers,
      {
        onProgress: (m) => rep.progress(`${label}: ${m}`),
        isCancelled: () => rep.cancelled(),
        attempt: async (tier, previous) => {
          const before = target.snapshot();
          const req =
            a === 'manager' || a === 'keytests'
              ? workerFeaturePrompt({
                  ...ctx,
                  testFileName: a === 'keytests' ? keyName : testName,
                  plan: planText!,
                  tests: a === 'keytests' ? keyTests : mgr!.tests,
                  failures: previous,
                  testOutput: previous.some((p) => p.produced && !p.ok) ? lastOutput : undefined,
                })
              : a === 'plan' || a === 'knownplan'
                ? workerFeaturePrompt({ ...ctx, plan: planText!, failures: previous, testOutput: a === 'knownplan' && previous.some((p) => p.produced && !p.ok) ? lastOutput : undefined })
                : soloFeaturePrompt({ ...ctx, description: namedDescription, failures: previous, testOutput: a === 'known' && previous.some((p) => p.produced && !p.ok) ? lastOutput : undefined });
          if (a === 'selftest' || a === 'knownself') {
            const failedBefore = previous.some((p) => p.produced && !p.ok);
            const res = await ask(tier, selfTestFeaturePrompt({ ...ctx, description: namedDescription, failures: previous, selfTestName: selfName, testOutput: failedBefore ? lastOutput : undefined }));
            const split = splitSelfTests(res.text, target.kind, selfName);
            selfTests = split.tests;
            if (selfTests) fs.writeFileSync(selfUri.fsPath, selfTests);
            else fs.rmSync(selfUri.fsPath, { force: true });
            const applied = await target.apply(split.code);
            lastTry = { tier, text: target.snapshot() };
            return candidate(tier, applied, res, before);
          }
          const res = await ask(tier, req);
          const applied = await target.apply(res.text);
          lastTry = { tier, text: target.snapshot() };
          return candidate(tier, applied, res, before);
        },
        verify: async () => {
          const compile = compileCheck();
          if (!compile.ok) {
            lastOutput = compile.detail;
            return compile;
          }
          if (KNOWN.includes(a)) {
            // The project's tests decide; for knownself the model's own tests must pass too.
            const kt = await runTestsNow(knownCmd);
            if (!kt.ok) {
              lastOutput = kt.output.trim().split('\n').slice(-40).join('\n').slice(-2500);
              return { ok: false, detail: `project tests failed${kt.counts ? ` (${kt.counts.passed}/${kt.counts.total} pass)` : ` (exit ${kt.code})`}: ${lastLines(kt.output, 4)}` };
            }
            if (a !== 'knownself' || !selfTests) return { ok: true, detail: `project tests pass (${kt.counts?.total ?? ''})` };
          }
          if (a === 'selftest' || a === 'knownself') {
            if (!selfTests) return { ok: true, detail: 'compiles; the model wrote no tests of its own' };
            const st = await runTestsNow(selfCmd);
            lastOutput = st.output.trim().split('\n').slice(-40).join('\n').slice(-2500);
            return st.ok
              ? { ok: true, detail: `compiles, and its own ${st.counts?.total ?? ''} tests pass` }
              : { ok: false, detail: `its own tests failed${st.counts ? ` (${st.counts.passed}/${st.counts.total} pass)` : ` (exit ${st.code})`}: ${lastLines(st.output, 4)}` };
          }
          if (a !== 'manager' && a !== 'keytests') return compile;
          const t = await runTestsNow(a === 'keytests' ? keyCmd : testCmd);
          if (t.counts && (!best || t.counts.passed > best.passed)) best = t.counts;
          lastOutput = t.output.trim().split('\n').slice(-40).join('\n').slice(-2500);
          if (t.ok) return { ok: true, detail: `all ${t.counts?.total ?? (a === 'keytests' ? keyCount : testCount) ?? ''} ${a === 'keytests' ? 'key ' : ''}tests pass` };
          return { ok: false, detail: `tests failed${t.counts ? ` (${t.counts.passed}/${t.counts.total} pass)` : ` (exit ${t.code})`}: ${lastLines(t.output, 4)}` };
        },
      },
      rep,
      retries,
    );

    let tests: { passed: number; total: number } | undefined;
    let known: { passed: number; total: number } | undefined;
    // With a grader given up front, grade whatever this approach ended with, even a last failed try.
    const gradeLastTry = !!graderTests && !result.winner && !!lastTry;
    if (gradeLastTry) await target.restore(lastTry!.text);
    if (knownTests && (result.winner || gradeLastTry)) {
      const kt = await runTestsNow(knownCmd);
      known = kt.counts ?? (kt.ok ? { passed: 0, total: 0 } : undefined);
    }
    if (a === 'manager') {
      const total = best?.total ?? testCount ?? 0;
      tests = result.winner ? { passed: total, total } : best; // exit 0 means every test passed
    } else if ((result.winner || gradeLastTry) && grader) {
      rep.progress(`${label}: grading with the full tests…`);
      const t = await runTestsNow();
      // Exit 0 means every test passed even when the counts could not be read.
      tests = t.counts ?? (t.ok ? { passed: testCount ?? 0, total: testCount ?? 0 } : undefined);
      deps.log.appendLine(`${label} graded: ${t.ok ? 'all passed' : `exit ${t.code}`}: ${lastLines(t.output, 4)}`);
    }
    if (gradeLastTry) await target.restore(original);
    if (a === 'keytests') fs.rmSync(keyUri.fsPath, { force: true }); // a copy is saved with the run
    if (a === 'selftest' || a === 'knownself') {
      if (selfTests) save(`self tests (${APPROACH_LABEL[a]})${ext}`, selfTests);
      fs.rmSync(selfUri.fsPath, { force: true });
    }
    const rec = record(a, startedAt, result, planner, tests, !!grader && a !== 'manager', keyCount, known);
    // Save what this approach produced: the passing version, or its last failed try.
    const finalText = result.winner ? target.snapshot() : lastTry?.text;
    const order = { direct: 1, known: 2, knownself: 3, knownplan: 4, manager: 5, keytests: 6, plan: 7, selftest: 8, ladder: 9 }[a];
    const fileLabel = APPROACH_LABEL[a].toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const savedAs = finalText ? target.saveSnapshot(finalText, outDir, `${order}-${fileLabel}${result.winner ? '' : '.last-failed-try'}`) : undefined;
    rep.markdown(`${rec.winner ? '✅' : '❌'} ${rec.summary}${savedAs ? ` Saved as ${relOut}/${savedAs}.` : ''}\n\n`);
    return { record: rec, winner: result.winner, text: result.winner ? finalText : undefined, savedAs };
  };

  const deleteTests = () => {
    try {
      fs.unlinkSync(testUri.fsPath);
    } catch {
      /* already gone */
    }
  };
  const modelTable = (outs: RunOut[]) =>
    '| Approach | Role | Model | Calls | Tokens in | Tokens out | Paid |\n| --- | --- | --- | --- | --- | --- | --- |\n' +
    outs
      .flatMap((o) =>
        (o.record.byModel ?? []).map(
          (m) =>
            `| ${APPROACH_LABEL[o.record.approach!]} | ${m.role === 'manager' ? 'planner' : 'writer'} | ${m.tier}: ${m.model} | ${m.calls} | ${m.tokensIn} | ${m.tokensOut} | ${m.paid ? (m.costUsd !== undefined ? `$${m.costUsd.toFixed(4)}` : 'yes') : 'free'} |`,
        ),
      )
      .join('\n') +
    '\n\n';

  // ---------------------------------------------------------- single approach
  const writeSummary = (outs: RunOut[], table: string) => {
    const files = outs.map((o) => `- **${APPROACH_LABEL[o.record.approach!]}**: ${o.savedAs ?? 'nothing produced'}. ${o.record.summary ?? ''}`).join('\n');
    save(
      'comparison.md',
      `# ${description}\n\n${target.kind === 'folder' ? 'Package' : 'File'}: ${target.relPath} · ${new Date().toLocaleString()}\n\n${table}\n## Files in this folder\n\n${files}\n` +
        (mgr ? `- **tests${ext}**: the tests every approach was graded by\n- **plan (with tests).md**: the plan written together with the tests\n` : '') +
        (outs.some((o) => o.record.approach === 'plan') ? '- **plan (plan only).md**: the short plan given to the plan + workers approach\n' : '') +
        (outs.some((o) => o.record.approach === 'keytests') ? `- **plan (key tests).md** and **key tests${ext}**: the plan and the few tests the key-tests approach worked against\n` : '') +
        (saved ? `- graded with tests saved in ${saved.from}\n` : '') +
        (target.kind === 'folder' ? '\nEach numbered folder holds every file of the package as that approach left it. To diff one file between approaches: select both copies in the Explorer, right-click, Compare Selected.\n' : '\nEach code file is the whole file as that approach left it, so two of them can be diffed directly (in VS Code: select both in the Explorer, right-click, Compare Selected).\n'),
    );
    rep.markdown(`Every version, the plan(s) and the tests are saved in **${relOut}/** (see comparison.md there).\n\n`);
    void vscode.commands.executeCommand('markdown.showPreview', vscode.Uri.file(path.join(outDir, 'comparison.md')));
  };

  if (!comparing) {
    const out = await runApproach(approaches[0]);
    if (saved) deleteTests(); // only a copy for grading; the original stays with the earlier run
    if (knownTests) fs.rmSync(knownUri.fsPath, { force: true });
    const table = '**Tokens by model** (failed attempts included)\n\n' + modelTable([out]);
    rep.markdown(table);
    writeSummary([out], table);
    deps.undo.set(out.record.id, async () => {
      await target.restore(original);
      if (mgr || saved) deleteTests();
    });
    if (out.winner) await rep.offerUndo(out.record.id, `${APPROACH_LABEL[approaches[0]]}: ${out.winner.tier} added ${out.winner.added} lines`);
    else if (mgr) rep.markdown(`The tests stay in ${testName} so you can implement it yourself, or undo to remove them.\n\n`);
    return;
  }

  // ---------------------------------------------------------- comparison: each approach starts from the original file
  const outs: RunOut[] = [];
  for (const a of approaches) {
    if (rep.cancelled()) break;
    await target.restore(original);
    outs.push(await runApproach(a));
  }
  await target.restore(original);
  // The project's tests and a given grader are copies (originals stay where they were picked from).
  if (knownTests) fs.rmSync(knownUri.fsPath, { force: true });
  if (graderTests) deleteTests();

  const row = (o: RunOut) => {
    const r = o.record;
    return (
      `| ${APPROACH_LABEL[r.approach!]} | ${r.winner ? `done at ${r.winner}` : 'not done'} | ${r.knownTotal ? `${r.knownPassed}/${r.knownTotal}` : '-'} | ${r.testsTotal ? `${r.testsPassed}/${r.testsTotal}` : '-'} | ` +
      `${r.paidTokensIn ?? 0} / **${r.paidTokensOut ?? 0}** | ${r.freeTokensIn ?? 0} / ${r.freeTokensOut ?? 0} | ${r.costUsd !== undefined ? `$${r.costUsd.toFixed(4)}` : '-'} | ${(r.totalMs / 1000).toFixed(0)} s |`
    );
  };
  const comparison =
    '\n\n**Comparison** (same hidden tests for all; paid output tokens in bold, since they cost the most)\n\n' +
      '| Approach | Result | Project tests | Hidden tests | Paid in / out | Free in / out | Cost | Time |\n| --- | --- | --- | --- | --- | --- | --- | --- |\n' +
      outs.map(row).join('\n') +
      (mgr
        ? `\n\nWriting the grading tests cost ${mgr.call.tokensIn} in / ${mgr.call.tokensOut} out. That is counted only in "Plan + tests + workers", the one approach that uses them as instructions.\n\n`
        : `\n\nGraded with ${saved?.from ?? 'saved tests'}, which no model saw.\n\n`) +
      '**Tokens by model** (failed attempts included)\n\n' +
      modelTable(outs) +
      `Paid output tokens this run: ${paidSpent} (budget ${budget}).\n\n` +
      'All runs: **Verity Ladder: Show run report**.\n\n';
  rep.markdown(comparison);
  writeSummary(outs, comparison);

  // Put the best version in place (most tests passed, then fewest paid output tokens), then let the person choose.
  const done = outs.filter((o) => o.winner && o.text);
  const ranked = [...done].sort((x, y) => (y.record.testsPassed ?? 0) - (x.record.testsPassed ?? 0) || (x.record.paidTokensOut ?? 0) - (y.record.paidTokensOut ?? 0));
  const undoAll = async () => {
    await target.restore(original);
    deleteTests();
  };
  for (const o of outs) deps.undo.set(o.record.id, undoAll);
  if (!ranked.length) {
    rep.markdown(`No approach finished. Your file is unchanged; the tests stay in ${testName}.\n\n`);
    await rep.offerUndo(outs[0].record.id, 'remove the tests file');
    return;
  }
  await target.restore(ranked[0].text!);
  const choices = ranked.map((o) => `Keep ${APPROACH_LABEL[o.record.approach!]}`);
  rep.progress('done: choose which version to keep in the dialog');
  const pick = await vscode.window.showInformationMessage(
    `Verity Ladder: comparison finished. "${APPROACH_LABEL[ranked[0].record.approach!]}" is in the file now (best result). Which version do you want to keep?`,
    { modal: true, detail: `Every version is saved in ${relOut}/ either way.` },
    ...choices,
    'Undo all',
  );
  if (pick === 'Undo all') {
    await vscode.commands.executeCommand('verityLadder.undo', ranked[0].record.id);
    for (const o of outs) deps.undo.delete(o.record.id);
    return;
  }
  const chosen = ranked.find((o) => pick === `Keep ${APPROACH_LABEL[o.record.approach!]}`);
  if (chosen) {
    await target.restore(chosen.text!);
    await vscode.commands.executeCommand('verityLadder.keep', chosen.record.id);
    for (const o of outs) deps.undo.delete(o.record.id);
  } else {
    await rep.offerUndo(ranked[0].record.id, 'feature comparison finished');
  }
}
