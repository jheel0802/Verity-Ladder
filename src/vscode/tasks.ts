import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { exec } from 'child_process';
import {
  AttemptRecord,
  Candidate,
  CheckResult,
  estimateTokens,
  explain,
  extractCode,
  fixPrompt,
  functionPrompt,
  importHeader,
  matchIndent,
  pickSnippetRange,
  providerFor,
  RequestType,
  route,
  runLadder,
  Savings,
  Signals,
  splitImports,
  testsPrompt,
  TierConfig,
  LadderConfig,
  testCommandFor,
  findCaseIds,
  Decision,
  RunRecord,
  categorize,
  lineDiff,
  suspicion,
  unfixableByRule,
  unfixableReply,
  summarize,
  Unfixable,
  djangoFalseAlarm,
  docExamples,
  describeExampleFailures,
  importInsertLine,
  scoreText,
  describeMissed,
  blocksResult,
  docsPrompt,
  docFromReply,
  projectOutline,
} from '../core';
import { runExamples } from './examples';
import { scoreTests, strengthSettings } from './mutation';
import {
  applyCodeAction,
  builtinQuickFixes,
  diagCode,
  diagKey,
  editAndSettle,
  errorsOf,
  linesRange,
  referenceCount,
  relatedDefinitions,
  enclosingSymbolName,
  snapshot,
  symbolRanges,
} from './editor';
import { workspaceRoot } from './setup';

/** Where progress and results go: the chat stream, or a notification plus the output channel. */
export interface Reporter {
  progress(msg: string): void;
  markdown(md: string): void;
  code(languageId: string, code: string): void;
  /** Offer to undo the kept change. */
  offerUndo(id: string, summary: string): Promise<void>;
  cancelled(): boolean;
  /** Ask before a paid model is used. Without it, paid models are used only when the setting says "auto". */
  confirmPaid?(q: PaidQuestion): Promise<boolean>;
}

export interface PaidQuestion {
  /** Tier name and what it runs, e.g. "openai (gpt-5.6-terra on api.openai.com)". */
  tier: string;
  /** What the free models did, one line each; empty when the request starts at a paid model. */
  tried: string[];
}

export type PaidMode = 'ask' | 'never' | 'auto';
export const paidMode = (): PaidMode => vscode.workspace.getConfiguration('verityLadder').get<PaidMode>('paidModels', 'ask');

/** One line per failed or skipped attempt, for the paid question. */
export function triedLines(previous: AttemptRecord[]): string[] {
  return previous.map((a) => `${a.tier}: ${a.produced ? a.detail : a.detail.replace(/^error: /, 'could not run: ')}`.slice(0, 160));
}

export interface Deps {
  getConfig(): Promise<LadderConfig>;
  resolveKey(name: string): Promise<string | undefined>;
  savings: Savings;
  log: vscode.OutputChannel;
  /** Undo handles for kept changes, keyed by id. */
  undo: Map<string, (userFacing?: boolean) => Promise<void>>;
  /** Append one record to this project's run log. */
  writeLog(record: object): void;
  /** Recent one-line summaries for a file in this project (from .verity/history). */
  historyFor(relativeFile: string): string;
  /** The person's notes for this project (.verity/context.md), sent with every request. Empty when none. */
  projectNotes?(): string;
}

export function tierOf(config: LadderConfig, name: string): TierConfig {
  const t = config.tiers.find((x) => x.name === name);
  if (!t) throw new Error(`unknown tier ${name}`);
  return t;
}

/** Human-readable name of what a tier runs, e.g. "qwen2.5-coder:3b on Ollama". */
export function tierLabel(tier: TierConfig): string {
  if (tier.provider === 'builtin') return 'VS Code quick fixes';
  if (tier.provider === 'claude-cli') return 'Claude Code';
  const url = tier.baseUrl ?? '';
  const host = url.includes(':11434') ? 'Ollama' : url.includes('groq.com') ? 'Groq' : url.includes('openrouter') ? 'OpenRouter' : tier.provider === 'anthropic' ? 'Anthropic API' : url;
  return `${tier.model} on ${host}`;
}

export async function askModel(deps: Deps, rep: Reporter, config: LadderConfig, tierName: string, req: { system: string; user: string }) {
  const tier = tierOf(config, tierName);
  const label = tierLabel(tier);
  const provider = await providerFor(tier, deps.resolveKey, workspaceRoot() ?? process.cwd());
  const timeout = tier.timeoutMs ?? 120_000;
  // The person's project notes go with every request, to every model, so conventions are followed everywhere.
  const notes = deps.projectNotes?.() ?? '';
  if (notes) req = { ...req, user: `Project notes from the developer (follow them):\n${notes}\n\n---\n\n${req.user}` };
  rep.progress(`Asking ${tierName}: ${label}…`);
  deps.log.appendLine(`[${tierName}] asking ${label} (timeout ${Math.round(timeout / 1000)} s)`);
  const t0 = Date.now();
  let res;
  try {
    res = await provider.complete(req, AbortSignal.timeout(timeout));
  } catch (e) {
    const err = e as Error;
    if (err.name === 'TimeoutError' || err.name === 'AbortError') {
      throw new Error(`${label} took longer than ${Math.round(timeout / 1000)} s (set "timeoutMs" on this tier, or use a smaller model)`);
    }
    throw err;
  }
  // Real counts come from the provider; when it reports none, estimate so every call is still counted.
  if (res.tokensIn === undefined || res.tokensOut === undefined) {
    res = { ...res, tokensIn: res.tokensIn ?? estimateTokens(req.system + req.user), tokensOut: res.tokensOut ?? estimateTokens(res.text), estimated: true };
  }
  if (res.truncated) {
    deps.log.appendLine(`[${tierName}] answer stopped at the output limit (${res.tokensOut} tokens), so it is incomplete`);
    throw new Error(`the answer was cut off at ${res.tokensOut} tokens (raise "maxOutputTokens" on this tier)`);
  }
  const cannot = unfixableReply(res.text);
  if (cannot) {
    deps.log.appendLine(`[${tierName}] says it cannot be fixed in code: ${cannot}`);
    throw Object.assign(new Error(cannot), { stopLadder: true });
  }
  if (res.note) {
    deps.log.appendLine(`[${tierName}] note: ${res.note}`);
    rep.markdown(`\n\n_${tierName}: ${res.note}._\n\n`);
  }
  deps.log.appendLine(
    `[${tierName}] ${res.model ?? label} answered in ${((Date.now() - t0) / 1000).toFixed(1)} s: ${res.tokensIn ?? estimateTokens(req.user)} tokens in, ${res.tokensOut ?? estimateTokens(res.text)} out`,
  );
  return res;
}

/**
 * Run the ladder. If no tier in it could even run (missing key, offline, CLI not found),
 * fall back to the lower model tiers instead of giving up.
 */
export async function climb(
  config: LadderConfig,
  ladder: string[],
  hooks: Parameters<typeof runLadder>[1],
  rep: Reporter,
  sameTierRetries: number | ((tier: string) => number) = 0,
): Promise<Awaited<ReturnType<typeof runLadder>>> {
  // A model's "cannot be fixed in code" stops the climb only when two tiers agree, or a paid tier says it.
  hooks = { shouldStopOnUnfixable: (tier, votes) => votes >= 2 || !!tierOf(config, tier).paid, ...hooks };
  // Paid models only with the person's say-so: asked once, at the moment one would be used.
  const mode = paidMode();
  let paidAnswer: boolean | undefined;
  const attempt = hooks.attempt;
  hooks = {
    ...hooks,
    // Free models and their retries must not use up the limit before the paid model gets its one try.
    reserveAttemptFor: (tier) => !!tierOf(config, tier).paid,
    attempt: async (tier, previous) => {
      const t = tierOf(config, tier);
      if (t.paid) {
        if (mode === 'never') throw new Error('not used: paid models are off (setting "Verity Ladder: Paid Models")');
        if (mode === 'ask') {
          if (paidAnswer === undefined) {
            paidAnswer = rep.confirmPaid ? await rep.confirmPaid({ tier: `${tier} (${tierLabel(t)})`, tried: triedLines(previous) }) : false;
          }
          if (!paidAnswer) throw new Error('not used: you chose not to use a paid model');
        }
      }
      return attempt(tier, previous);
    },
  };
  const first = await runLadder(ladder, hooks, config.maxAttempts, sameTierRetries);
  if (first.winner || first.attempts.some((a) => a.produced)) return first;
  const names = config.tiers.map((t) => t.name);
  const startIdx = names.indexOf(ladder[0]);
  const lower = names.slice(0, startIdx).filter((n) => tierOf(config, n).provider !== 'builtin');
  if (!lower.length) return first;
  rep.markdown(
    paidAnswer === false || mode === 'never'
      ? `\n\nNo paid model, as you chose, so trying the free tiers: ${lower.join(', ')}.\n\n`
      : `\n\n**${ladder.join(', ')}** could not run, so trying lower tiers: ${lower.join(', ')}.\n\n`,
  );
  const second = await runLadder(lower, hooks, config.maxAttempts, sameTierRetries);
  return { ...second, attempts: [...first.attempts, ...second.attempts] };
}

export function describeLadder(config: LadderConfig, ladder: string[]): string {
  return 'Tiers: ' + ladder.map((n) => `${n} = ${tierLabel(tierOf(config, n))}`).join(' → ');
}

let modelCache: { at: number; sources: string[] } | undefined;
/** Text of the project's Django models files (cached briefly so a folder run reads them once). */
async function projectModelSources(): Promise<string[]> {
  if (modelCache && Date.now() - modelCache.at < 30_000) return modelCache.sources;
  const uris = await vscode.workspace.findFiles('**/models{.py,/*.py}', '{**/venv/**,**/.venv/**,**/site-packages/**,**/node_modules/**}', 100);
  const sources: string[] = [];
  for (const u of uris) {
    try {
      sources.push(fs.readFileSync(u.fsPath, 'utf8'));
    } catch {
      /* unreadable, skip */
    }
  }
  modelCache = { at: Date.now(), sources };
  return sources;
}

/**
 * An UPPER_CASE name that is undefined here and defined nowhere in the project is a value only a
 * person can decide (a limit, a rate, a policy). Models would just invent a number, so never ask them.
 */
async function undefinedConstant(doc: vscode.TextDocument, d: vscode.Diagnostic): Promise<Unfixable | undefined> {
  if (categorize(diagCode(d), d.message) !== 'unknown name') return undefined;
  const name = doc.getText(d.range).trim();
  if (!/^[A-Z][A-Z0-9_]{2,}$/.test(name)) return undefined;
  let found: vscode.SymbolInformation[] = [];
  try {
    found = (await vscode.commands.executeCommand<vscode.SymbolInformation[]>('vscode.executeWorkspaceSymbolProvider', name)) ?? [];
  } catch {
    return undefined; // cannot search, so do not guess
  }
  if (found.some((s) => s.name === name)) return undefined; // defined somewhere: a model can import it
  return {
    reason: `\`${name}\` is a constant that is not defined anywhere in this project`,
    advice: 'decide its value and define it yourself (a model would only invent one)',
  };
}

/** First function or class name defined in a piece of code (Python or JS/TS). */
export function definedName(code: string): string | undefined {
  const m = code.match(/^\s*(?:async\s+)?(?:def|class|function)\s+([A-Za-z_][A-Za-z0-9_]*)|^\s*(?:export\s+)?(?:const|let)\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(?:async\s*)?\(/m);
  return m ? m[1] ?? m[2] : undefined;
}

/** New errors that stop a result, and the rest (type-checker notes) to mention without failing it. */
function splitNewErrors(errs: vscode.Diagnostic[], languageId: string, testsWillRun: boolean) {
  const blocking = errs.filter((d) => blocksResult(diagCode(d), d.message, languageId, testsWillRun));
  const notes = errs.filter((d) => !blocking.includes(d));
  return { blocking, notes };
}

const noteText = (notes: vscode.Diagnostic[]) =>
  notes.length ? `; ${notes.length} type-checker note${notes.length === 1 ? '' : 's'} left that do not stop the code running (${notes.slice(0, 2).map((d) => `line ${d.range.start.line + 1}: ${d.message.slice(0, 80)}`).join('; ')})` : '';

export interface RunInfo {
  doc: vscode.TextDocument;
  lines: number[];
  /** Text to scan for lab case IDs (target lines or the selection). */
  scanText: string;
  decision: Decision;
  contextTokens: number;
  startedAt: number;
  categories?: string[];
  symbol?: string;
  skipped?: Unfixable[];
  outputFile?: string;
  testStrength?: string;
}

async function finish(
  deps: Deps,
  rep: Reporter,
  config: LadderConfig,
  type: RequestType,
  signature: string,
  result: { winner?: Candidate; attempts: AttemptRecord[]; stoppedReason?: string },
  shownCode: { languageId: string; code: string } | undefined,
  info: RunInfo,
): Promise<RunOutcome> {
  const winnerTier = result.winner ? tierOf(config, result.winner.tier) : undefined;
  const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const record: RunRecord = {
    event: 'run',
    id: runId,
    time: new Date().toISOString(),
    workspace: vscode.workspace.workspaceFolders?.[0]?.name ?? '',
    file: vscode.workspace.asRelativePath(info.doc.uri),
    lines: info.lines,
    cases: findCaseIds(info.scanText),
    type,
    startTier: info.decision.startTier,
    ladder: info.decision.ladder,
    reasons: info.decision.reasons,
    contextTokens: info.contextTokens,
    attempts: result.attempts,
    winner: result.winner?.tier,
    winnerPaid: winnerTier ? !!winnerTier.paid : undefined,
    stoppedReason: result.winner ? undefined : result.stoppedReason,
    totalMs: Date.now() - info.startedAt,
    symbol: info.symbol,
    categories: info.categories,
    added: result.winner?.added,
    removed: result.winner?.removed,
    flag: result.winner?.flag,
    skipped: info.skipped?.length ? info.skipped : undefined,
    testStrength: info.testStrength,
  };
  record.summary = summarize({
    type,
    file: record.file,
    symbol: info.symbol,
    categories: info.categories ?? [],
    errorCount: type === 'fix' ? info.lines.length : 0,
    winner: result.winner?.tier,
    seconds: record.totalMs / 1000,
    added: result.winner?.added,
    removed: result.winner?.removed,
    flag: result.winner?.flag,
    skipped: info.skipped,
    triedTiers: result.attempts.filter((a) => a.produced).map((a) => a.tier),
    unfixableReason: result.stoppedReason?.startsWith('unfixable: ') ? result.stoppedReason.slice(11) : undefined,
    outputFile: info.outputFile,
  });
  deps.writeLog(record);
  deps.log.appendLine(`summary: ${record.summary}`);
  await deps.savings.record(winnerTier, type, signature, result.attempts);
  for (const a of result.attempts) {
    deps.log.appendLine(`  ${a.tier}: ${a.produced ? (a.ok ? 'PASS' : 'FAIL') : 'skipped'} (${a.ms} ms) ${a.detail}`);
  }

  if (!result.winner) {
    const tried = result.attempts.map((a) => `- **${a.tier}**: ${a.detail}`).join('\n');
    const ranAny = result.attempts.some((a) => a.produced);
    const headline = result.stoppedReason?.startsWith('unfixable: ')
      ? `Stopped: a model says this cannot be fixed in code (${result.stoppedReason.slice(11)}), so no more tiers were tried`
      : !ranAny
      ? 'No tier could run'
      : result.stoppedReason && result.stoppedReason !== 'no tier passed the check'
        ? `No tier passed the check (${result.stoppedReason})`
        : 'No tier passed the check';
    rep.markdown(`\n\n${headline}. Your file is unchanged.\n\n${tried}\n`);
    return { runId, errors: info.lines.length, summary: record.summary };
  }
  const w = result.winner;
  if (shownCode && w.tier !== 'builtin') rep.code(shownCode.languageId, shownCode.code);
  const cost = winnerTier?.paid ? 'used your paid model' : 'cost nothing';
  if (w.warning) {
    rep.markdown(`\n\n⚠️ **${w.tier}** wrote tests that pass, but ${w.warning}. Review before keeping.\n\n`);
  } else if (w.flag) {
    rep.markdown(`\n\n⚠️ **${w.tier}** passed the check, but it ${w.flag}. That usually hides the problem instead of fixing it. Review before keeping.\n\n`);
  } else {
    rep.markdown(`\n\n✅ **${w.tier}** passed the check and ${cost}: ${w.describe}.\n\n`);
  }
  rep.markdown(`${deps.savings.summary()}\n`);

  const autoKeep = w.tier === 'builtin' && vscode.workspace.getConfiguration('verityLadder').get<boolean>('autoApplyBuiltinFixes', false);
  if (!autoKeep) {
    const id = runId;
    deps.undo.set(id, w.revert);
    await rep.offerUndo(id, `${w.tier}: ${w.describe}`);
  }
  return { runId, winner: w.tier, errors: info.lines.length, flag: w.flag, summary: record.summary };
}

// ---------------------------------------------------------------- fix

export interface RunOutcome {
  runId?: string;
  winner?: string;
  errors: number;
  /** Passed but looked like it hid the problem. */
  flag?: string;
  summary?: string;
}

export async function runFix(
  deps: Deps,
  rep: Reporter,
  editor: Pick<vscode.TextEditor, 'document' | 'selection'>,
  prompt: string,
  targets?: vscode.Diagnostic[],
): Promise<RunOutcome> {
  const startedAt = Date.now();
  const doc = editor.document;
  const config = await deps.getConfig();
  const before = errorsOf(doc.uri);
  if (!targets || targets.length === 0) {
    const cursor = editor.selection.active;
    const atCursor = before.filter((d) => d.range.contains(cursor) || d.range.start.line === cursor.line);
    targets = atCursor.length ? atCursor : before;
  }
  if (targets.length === 0) {
    rep.markdown('There are no errors in this file to fix. For wrong behavior without an error, try `/function` or describe the change.');
    return { errors: 0 };
  }

  // Rules first, no AI: some errors cannot be fixed by editing code. Never send those to a model.
  const skipped: Unfixable[] = [];
  const fixable: vscode.Diagnostic[] = [];
  for (const t of targets) {
    const u =
      unfixableByRule(diagCode(t), t.message, doc.languageId) ??
      (doc.languageId === 'python' ? djangoFalseAlarm(t.message, await projectModelSources()) : undefined) ??
      (await undefinedConstant(doc, t));
    if (u) skipped.push(u);
    else fixable.push(t);
  }
  const symbol = await enclosingSymbolName(doc.uri, targets[0].range.start.line).catch(() => undefined);
  if (skipped.length) {
    rep.markdown(skipped.map((u) => `🛑 Not sent to any model: ${u.reason}. To fix it, ${u.advice}.`).join('\n\n') + '\n\n');
  }
  if (!fixable.length) {
    const fakeDecision: Decision = { requestType: 'fix', startTier: 'rules', ladder: [], score: 0, reasons: ['needs a person, not a code edit'] };
    return finish(deps, rep, config, 'fix', 'rules', { attempts: [], stoppedReason: 'needs a person' }, undefined, {
      doc,
      lines: [],
      scanText: targets.map((t) => doc.lineAt(t.range.start.line).text).join('\n'),
      decision: fakeDecision,
      contextTokens: 0,
      startedAt,
      categories: [],
      symbol,
      skipped,
    });
  }
  targets = fixable;
  const targetKeys = new Set(targets.map(diagKey));
  const beforeKeys = new Set(before.map(diagKey));

  // Tier 0 signal: does VS Code or a linter already have a fix for every target?
  const quickFixes = await Promise.all(targets.map((t) => builtinQuickFixes(doc.uri, t)));
  const quickFixAvailable = quickFixes.every((q) => q.length > 0);

  const lines = doc.getText().split('\n');
  const snippetRange = pickSnippetRange(targets.map((t) => t.range.start.line), await symbolRanges(doc.uri), doc.lineCount);
  const snippet = doc.getText(linesRange(doc, snippetRange));
  const header = importHeader(lines);
  // Escalation memory is per error code AND file, so one bad run does not bias every similar error.
  const signature = `${diagCode(targets[0]) || 'none'}@${path.basename(doc.fileName)}`;
  // Definitions from other project files that the broken lines use (no AI: VS Code's Go to Definition).
  const related = await relatedDefinitions(doc, targets.map((t) => t.range.start.line)).catch(() => '');
  if (related) deps.log.appendLine(`context: added definitions from ${(related.match(/^File /gm) ?? []).length} other file(s)`);

  const signals: Signals = {
    requestType: 'fix',
    prompt,
    quickFixAvailable,
    diagnosticCount: targets.length,
    snippetLines: snippetRange.end - snippetRange.start + 1,
    crossFileRefs: 0,
    contextTokens: estimateTokens(snippet + header + related),
    pastEscalations: deps.savings.pastEscalations('fix', signature),
  };
  const decision = route(signals, config);
  rep.markdown(explain(decision, signals) + '\n\n' + describeLadder(config, decision.ladder) + '\n\n');
  deps.log.appendLine(`fix ${doc.fileName}: ${decision.ladder.join(' > ')} | ${decision.reasons.join('; ')}`);

  let lastCode = '';
  const result = await climb(
    config,
    decision.ladder,
    {
      onProgress: (m) => rep.progress(m),
      isCancelled: () => rep.cancelled(),
      attempt: async (tier, previous) => {
        const revert = snapshot(doc);
        if (tierOf(config, tier).provider === 'builtin') {
          if (!quickFixAvailable) return null;
          rep.progress(`Applying built-in fix: ${quickFixes[0][0].title}`);
          // Apply bottom-up so earlier ranges do not shift.
          const order = targets!.map((t, i) => ({ t, q: quickFixes[i] })).sort((a, b) => b.t.range.start.line - a.t.range.start.line);
          await editAndSettle(doc.uri, async () => {
            for (const { q } of order) await applyCodeAction(q[0]);
          });
          const titles = [...new Set(order.map((o) => `"${o.q[0].title}"`))].join(', ');
          const d = lineDiff(lines.join('\n'), doc.getText());
          return { tier, describe: `applied ${titles}`, model: 'VS Code quick fix', revert, added: d.added, removed: d.removed };
        }
        const req = fixPrompt({
          history: deps.historyFor(vscode.workspace.asRelativePath(doc.uri)),
          languageId: doc.languageId,
          fileName: path.basename(doc.fileName),
          imports: snippetRange.start > 0 ? header : '',
          snippet,
          startLine: snippetRange.start + 1,
          errors: targets!.map((t) => ({ line: t.range.start.line + 1, message: t.message, code: diagCode(t) })),
          failures: previous,
          related,
        });
        const res = await askModel(deps, rep, config, tier, req);
        const code = matchIndent(extractCode(res.text).replace(/\n$/, ''), lines[snippetRange.start] ?? '');
        if (!code.trim()) throw new Error('empty answer');
        lastCode = code;
        const we = new vscode.WorkspaceEdit();
        we.replace(doc.uri, linesRange(doc, snippetRange), code);
        await editAndSettle(doc.uri, () => vscode.workspace.applyEdit(we));
        const d = lineDiff(snippet, code);
        return {
          tier,
          added: d.added,
          removed: d.removed,
          flag: suspicion(
            snippet,
            code,
            targets!.map((t) => lines[t.range.start.line] ?? ''),
            targets!.map((t) => doc.getText(t.range)),
          ),
          describe: `rewrote lines ${snippetRange.start + 1}-${snippetRange.end + 1}`,
          tokensIn: res.tokensIn,
          tokensOut: res.tokensOut,
          model: res.model ?? tierOf(config, tier).model ?? tierOf(config, tier).provider,
          revert,
        };
      },
      verify: async (): Promise<CheckResult> => {
        const now = errorsOf(doc.uri);
        // The errors asked about must be gone, whatever kind they are. New ones only count if they stop the code running.
        const remaining = now.filter((d) => targetKeys.has(diagKey(d)));
        const { blocking: introduced, notes } = splitNewErrors(now.filter((d) => !beforeKeys.has(diagKey(d))), doc.languageId, false);
        if (!remaining.length && !introduced.length) return { ok: true, detail: `target errors gone, no new errors${noteText(notes)}` };
        const parts = [
          ...remaining.map((d) => `still: line ${d.range.start.line + 1} ${d.message}`),
          ...introduced.map((d) => `new: line ${d.range.start.line + 1} ${d.message}`),
        ];
        return { ok: false, detail: parts.slice(0, 4).join('; ') };
      },
    },
    rep,
  );
  return finish(deps, rep, config, 'fix', signature, result, lastCode ? { languageId: doc.languageId, code: lastCode } : undefined, {
    doc,
    lines: targets.map((t) => t.range.start.line + 1),
    scanText: targets.map((t) => lines[t.range.start.line] ?? '').join('\n'),
    decision,
    contextTokens: signals.contextTokens,
    startedAt,
    categories: targets.map((t) => categorize(diagCode(t), t.message)),
    symbol,
    skipped,
  });
}

// ---------------------------------------------------------------- function

export async function runFunction(deps: Deps, rep: Reporter, editor: vscode.TextEditor, prompt: string) {
  const startedAt = Date.now();
  const doc = editor.document;
  const config = await deps.getConfig();
  const sel = editor.selection;
  const selection = doc.getText(sel);
  if (!selection.trim() && !prompt.trim()) {
    rep.markdown('Select a stub, signature or comment describing the function, or describe it in your message.');
    return;
  }
  const lines = doc.getText().split('\n');
  const header = importHeader(lines);
  const headerLines = header ? header.split('\n').length : 0;
  // New imports go below the module docstring and existing imports, never above them.
  const importAt = importInsertLine(lines);
  const lo = Math.max(headerLines, sel.start.line - 20);
  const hi = Math.min(doc.lineCount - 1, sel.end.line + 20);
  const surrounding = [...lines.slice(lo, sel.start.line), ...lines.slice(sel.end.line + 1, hi + 1)].join('\n').trim();
  const beforeKeys = new Set(errorsOf(doc.uri).map(diagKey));

  const signals: Signals = {
    requestType: 'function',
    prompt,
    quickFixAvailable: false,
    diagnosticCount: 0,
    snippetLines: selection.split('\n').length,
    crossFileRefs: await referenceCount(doc.uri, sel.start),
    contextTokens: estimateTokens(header + surrounding + selection + prompt),
    pastEscalations: deps.savings.pastEscalations('function', doc.languageId),
  };
  const decision = route(signals, config);
  rep.markdown(explain(decision, signals) + '\n\n' + describeLadder(config, decision.ladder) + '\n\n');
  deps.log.appendLine(`function ${doc.fileName}: ${decision.ladder.join(' > ')} | ${decision.reasons.join('; ')}`);

  const indentLine = selection.trim() ? doc.lineAt(sel.start.line).text : doc.lineAt(sel.active.line).text;
  // Examples a person wrote in the docstring ("Hello, World!" -> "hello-world") are run against every answer.
  const fname = definedName(selection);
  const examples = docExamples(selection + '\n' + prompt, fname, doc.languageId);
  rep.markdown(
    examples.length
      ? `Check: compiles, and ${examples.length} example${examples.length === 1 ? '' : 's'} from the docstring must give the documented result.\n\n`
      : 'Check: compiles only (no examples like `f("a b") -> "a-b"` in the docstring to run). Add a few to get a real check.\n\n',
  );
  deps.log.appendLine(`examples: ${examples.length ? examples.map((e) => `${e.call} -> ${e.expected}`).join('; ') : 'none'}`);
  let lastCode = '';
  let lastBody = '';
  const result = await climb(
    config,
    decision.ladder.filter((t) => tierOf(config, t).provider !== 'builtin'),
    {
      onProgress: (m) => rep.progress(m),
      isCancelled: () => rep.cancelled(),
      attempt: async (tier, previous) => {
        const revert = snapshot(doc);
        const res = await askModel(
          deps,
          rep,
          config,
          tier,
          functionPrompt({
            history: deps.historyFor(vscode.workspace.asRelativePath(doc.uri)),
            languageId: doc.languageId,
            fileName: path.basename(doc.fileName),
            imports: header,
            selection,
            instruction: prompt,
            surrounding,
            failures: previous,
          }),
        );
        const { imports, body } = splitImports(extractCode(res.text).replace(/\n$/, ''), doc.getText());
        if (!body.trim()) throw new Error('empty answer');
        const code = matchIndent(body, indentLine);
        lastBody = code;
        lastCode = (imports.length ? imports.join('\n') + '\n\n' : '') + code;
        const we = new vscode.WorkspaceEdit();
        const cursorLine = doc.lineAt(sel.active.line);
        if (selection.trim()) {
          we.replace(doc.uri, new vscode.Range(sel.start.line, 0, sel.end.line, doc.lineAt(sel.end.line).text.length), code);
        } else if (cursorLine.isEmptyOrWhitespace) {
          we.replace(doc.uri, cursorLine.range, code);
        } else {
          // Never overwrite code the user did not select: insert below the cursor line.
          we.insert(doc.uri, cursorLine.range.end, '\n\n' + code);
        }
        if (imports.length) {
          const editLine = selection.trim() ? sel.start.line : sel.active.line;
          // When the stub sits right where imports go, a separate insert at the same spot can land in the wrong order.
          if (importAt >= editLine) we.insert(doc.uri, new vscode.Position(editLine, 0), imports.join('\n') + '\n\n');
          else we.insert(doc.uri, new vscode.Position(importAt, 0), imports.join('\n') + '\n');
        }
        await editAndSettle(doc.uri, () => vscode.workspace.applyEdit(we));
        const d = lineDiff(selection, lastCode);
        return { tier, added: d.added, removed: d.removed, describe: `wrote ${code.split('\n').length} lines`, tokensIn: res.tokensIn, tokensOut: res.tokensOut,
          model: res.model ?? tierOf(config, tier).model ?? tierOf(config, tier).provider, revert };
      },
      verify: async () => {
        const { blocking: introduced, notes } = splitNewErrors(errorsOf(doc.uri).filter((d) => !beforeKeys.has(diagKey(d))), doc.languageId, false);
        if (introduced.length) return { ok: false, detail: introduced.slice(0, 4).map((d) => `line ${d.range.start.line + 1}: ${d.message}`).join('; ') };
        const extra = noteText(notes);
        if (!examples.length) return { ok: true, detail: `compiles with no new errors (no docstring examples to run)${extra}` };
        const run = await runExamples(doc, doc.getText(), header, lastBody, examples);
        if (!run.ran) return { ok: true, detail: `compiles with no new errors; examples not run: ${run.note}${extra}` };
        const bad = run.results.filter((r) => !r.ok);
        return bad.length
          ? { ok: false, detail: `${bad.length} of ${run.results.length} docstring examples wrong: ${describeExampleFailures(run.results)}` }
          : { ok: true, detail: `compiles, and all ${run.results.length} docstring examples give the documented result${extra}` };
      },
    },
    rep,
    (t: string) => (tierOf(config, t).paid ? 0 : config.sameTierRetries ?? 1),
  );
  await finish(deps, rep, config, 'function', doc.languageId, result, lastCode ? { languageId: doc.languageId, code: lastCode } : undefined, {
    doc,
    lines: [sel.start.line + 1],
    scanText: selection + '\n' + doc.lineAt(sel.start.line).text + '\n' + (sel.start.line > 0 ? doc.lineAt(sel.start.line - 1).text : ''),
    decision,
    contextTokens: signals.contextTokens,
    startedAt,
    symbol: definedName(lastCode) ?? definedName(selection) ?? (prompt.trim() ? `"${prompt.trim().slice(0, 40)}"` : undefined),
  });
}

// ---------------------------------------------------------------- tests

export interface TestPlan {
  testUri: vscode.Uri;
  importPath: string;
  framework: string;
  command?: string;
  /** Folder the test command runs in. */
  cwd: string;
}

/** Nearest package.json at or above the file's folder, stopping at the workspace root. */
function nearestPackage(dir: string, root: string): { dir: string; pkg: any } {
  let cur = dir;
  for (;;) {
    const p = path.join(cur, 'package.json');
    if (fs.existsSync(p)) {
      try {
        return { dir: cur, pkg: JSON.parse(fs.readFileSync(p, 'utf8')) };
      } catch {
        return { dir: cur, pkg: {} };
      }
    }
    const up = path.dirname(cur);
    if (cur === root || up === cur) return { dir: root, pkg: {} };
    cur = up;
  }
}

/** Dotted import path for a Python file: walks up through folders that have __init__.py (events/services.py -> events.services). */
export function pythonModulePath(fileName: string): string {
  const parts = [path.basename(fileName, '.py')];
  let dir = path.dirname(fileName);
  while (fs.existsSync(path.join(dir, '__init__.py'))) {
    parts.unshift(path.basename(dir));
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return parts.join('.');
}

export function planTests(doc: vscode.TextDocument, config: LadderConfig): TestPlan | string {
  const dir = path.dirname(doc.fileName);
  const ext = path.extname(doc.fileName);
  const base = path.basename(doc.fileName, ext);
  const root = workspaceRoot() ?? dir;
  // Never overwrite a test file the user already has.
  const pick = (name: string, alt: string) => {
    if (!fs.existsSync(path.join(dir, name))) return name;
    if (!fs.existsSync(path.join(dir, alt))) return alt;
    const e = path.extname(alt);
    return `${path.basename(alt, e)}-${Date.now()}${e}`;
  };

  if (doc.languageId === 'python') {
    const file = pick(`test_${base}.py`, `test_${base}_verity.py`);
    return {
      testUri: vscode.Uri.file(path.join(dir, file)),
      importPath: pythonModulePath(doc.fileName),
      framework: 'pytest',
      command: testCommandFor(config, 'python') ?? 'python -m pytest ${file} -q',
      cwd: root,
    };
  }
  if (['typescript', 'javascript', 'typescriptreact', 'javascriptreact'].includes(doc.languageId)) {
    const { dir: pkgDir, pkg } = nearestPackage(dir, root);
    const configured = testCommandFor(config, doc.languageId);
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    const framework = deps.vitest ? 'vitest' : deps.jest ? 'jest' : deps.mocha ? 'mocha with node:assert' : 'node:test with node:assert';
    const defaultCmd = deps.vitest
      ? 'npx vitest run ${file}'
      : deps.jest
        ? 'npx jest ${file}'
        : ext === '.js' || ext === '.mjs' || ext === '.cjs'
          ? 'node --test ${file}'
          : undefined;
    const file = pick(`${base}.test${ext}`, `${base}.verity.test${ext}`);
    return {
      testUri: vscode.Uri.file(path.join(dir, file)),
      importPath: `./${base}`,
      framework,
      command: configured ?? defaultCmd,
      // A configured command runs from the workspace root; a default one runs where package.json is.
      cwd: configured ? root : pkgDir,
    };
  }
  return `Writing tests is supported for Python, TypeScript and JavaScript in this version (this file is ${doc.languageId}).`;
}

// A tiny pytest plugin: any single test running longer than the limit fails with a clear message,
// so code with an endless loop fails that test instead of hanging the whole run. Nothing to install.
const PYTEST_TIMER = `
import os, signal
import pytest

_LIMIT = int(os.environ.get("VERITY_TEST_TIMEOUT", "10"))

@pytest.hookimpl(hookwrapper=True)
def pytest_runtest_call(item):
    if not hasattr(signal, "SIGALRM"):
        yield
        return
    def _stop(signum, frame):
        raise TimeoutError("test took longer than %d s (an endless loop?)" % _LIMIT)
    old = signal.signal(signal.SIGALRM, _stop)
    signal.alarm(_LIMIT)
    try:
        yield
    finally:
        signal.alarm(0)
        signal.signal(signal.SIGALRM, old)
`;

let timerDir: string | undefined;
function pytestTimerDir(): string {
  if (timerDir && fs.existsSync(path.join(timerDir, 'verity_timer.py'))) return timerDir;
  timerDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'verity-timer-'));
  fs.writeFileSync(path.join(timerDir, 'verity_timer.py'), PYTEST_TIMER);
  return timerDir;
}

/** Add the per-test timer to a pytest command (other commands are returned unchanged). */
export function withTestTimer(cmd: string): { cmd: string; env?: NodeJS.ProcessEnv } {
  if (!/\bpytest\b/.test(cmd) || /-p\s+verity_timer/.test(cmd)) return { cmd };
  const dir = pytestTimerDir();
  return {
    cmd: `${cmd} -p verity_timer`,
    env: { ...process.env, PYTHONPATH: [dir, process.env.PYTHONPATH].filter(Boolean).join(path.delimiter), VERITY_TEST_TIMEOUT: '10' },
  };
}

export function runCommand(cmd: string, cwd: string, opts: { env?: NodeJS.ProcessEnv; timeoutMs?: number } = {}): Promise<{ code: number; output: string; timedOut?: boolean }> {
  const timed = withTestTimer(cmd);
  const env = opts.env ? { ...(timed.env ?? process.env), ...opts.env } : timed.env;
  return new Promise((resolve) => {
    exec(timed.cmd, { cwd, timeout: opts.timeoutMs ?? 180_000, maxBuffer: 4 * 1024 * 1024, env }, (err, stdout, stderr) => {
      const code = err ? ((err as any).code ?? 1) : 0;
      resolve({ code: typeof code === 'number' ? code : 1, output: `${stdout}\n${stderr}`, timedOut: !!(err as any)?.killed });
    });
  });
}

export function lastLines(text: string, n: number): string {
  return text.trim().split('\n').filter((l) => l.trim()).slice(-n).join(' | ').slice(0, 400);
}

export async function runTests(deps: Deps, rep: Reporter, editor: vscode.TextEditor, prompt: string) {
  const startedAt = Date.now();
  const doc = editor.document;
  const config = await deps.getConfig();
  const plan = planTests(doc, config);
  if (typeof plan === 'string') {
    rep.markdown(plan);
    return;
  }
  // The tests run against the file on disk, so unsaved edits would be tested (and mutated) wrongly.
  if (doc.isDirty) await doc.save();
  let code = doc.getText(editor.selection);
  // Lines of the code under test (1-based), for the test-strength check.
  let codeLines = { start: editor.selection.start.line + 1, end: editor.selection.end.line + 1 };
  if (!code.trim()) {
    const syms = await symbolRanges(doc.uri);
    const line = editor.selection.active.line;
    const enclosing = syms.filter((r) => r.start <= line && r.end >= line).sort((a, b) => a.end - a.start - (b.end - b.start))[0];
    code = enclosing ? doc.getText(linesRange(doc, enclosing)) : doc.getText();
    codeLines = enclosing ? { start: enclosing.start + 1, end: enclosing.end + 1 } : { start: 1, end: doc.lineCount };
  }
  const strength = strengthSettings();
  // Best test file that passed but was too weak, kept in case no tier does better.
  let best: { text: string; caught: number; total: number; candidate: Candidate; missed: string } | undefined;
  let lastStrength: string | undefined;

  const signals: Signals = {
    requestType: 'tests',
    prompt,
    quickFixAvailable: false,
    diagnosticCount: 0,
    snippetLines: code.split('\n').length,
    crossFileRefs: 0,
    contextTokens: estimateTokens(code + prompt),
    pastEscalations: deps.savings.pastEscalations('tests', doc.languageId),
  };
  const decision = route(signals, config);
  const checkNote = plan.command
    ? `Check: \`${plan.command.replace('${file}', path.basename(plan.testUri.fsPath))}\``
    : 'Check: no test command found, so only compile errors are checked. Add `"testCommand"` to `.verity.json` to run the tests.';
  rep.markdown(explain(decision, signals) + '\n\n' + describeLadder(config, decision.ladder) + `\n\n${checkNote}\n\n`);
  deps.log.appendLine(`tests ${doc.fileName}: ${decision.ladder.join(' > ')} | ${decision.reasons.join('; ')}`);

  let lastCode = '';
  const result = await climb(
    config,
    decision.ladder.filter((t) => tierOf(config, t).provider !== 'builtin'),
    {
      onProgress: (m) => rep.progress(m),
      isCancelled: () => rep.cancelled(),
      attempt: async (tier, previous) => {
        const res = await askModel(
          deps,
          rep,
          config,
          tier,
          testsPrompt({
            history: deps.historyFor(vscode.workspace.asRelativePath(doc.uri)),
            languageId: doc.languageId,
            sourceFileName: path.basename(doc.fileName),
            testFileName: path.basename(plan.testUri.fsPath),
            importPath: plan.importPath,
            framework: plan.framework,
            code,
            instruction: prompt,
            failures: previous,
            previousTests: best ? { text: best.text, missed: best.missed } : undefined,
          }),
        );
        const text = extractCode(res.text);
        if (!text.trim()) throw new Error('empty answer');
        lastCode = text;
        await editAndSettle(plan.testUri, async () => {
          fs.writeFileSync(plan.testUri.fsPath, text);
          const testDoc = await vscode.workspace.openTextDocument(plan.testUri);
          await vscode.window.showTextDocument(testDoc, { preview: false, preserveFocus: true, viewColumn: vscode.ViewColumn.Beside });
        });
        return {
          tier,
          describe: `wrote ${path.basename(plan.testUri.fsPath)}`,
          added: text.split('\n').length,
          removed: 0,
          tokensIn: res.tokensIn,
          tokensOut: res.tokensOut,
          model: res.model ?? tierOf(config, tier).model ?? tierOf(config, tier).provider,
          revert: async () => {
            try {
              fs.unlinkSync(plan.testUri.fsPath);
            } catch {
              /* already gone */
            }
          },
        };
      },
      verify: async (candidate) => {
        // When the tests will run, they decide; before that only problems that stop the file loading count.
        const { blocking: errs } = splitNewErrors(errorsOf(plan.testUri), doc.languageId, !!plan.command);
        if (errs.length) {
          return { ok: false, detail: errs.slice(0, 3).map((d) => `line ${d.range.start.line + 1}: ${d.message}`).join('; ') };
        }
        if (!plan.command) return { ok: true, detail: 'test file has no compile errors (tests not run)' };
        const cmd = plan.command.split('${file}').join(JSON.stringify(plan.testUri.fsPath));
        const t0 = Date.now();
        const r = await runCommand(cmd, plan.cwd);
        if (r.code !== 0) return { ok: false, detail: `tests failed (exit ${r.code}): ${lastLines(r.output, 6)}` };
        if (!strength.mutants) return { ok: true, detail: 'tests ran and passed' };

        // Passing is not enough: tests that check nothing also pass. Put small bugs in the code and see if they notice.
        const score = await scoreTests({
          sourceFile: doc.fileName,
          languageId: doc.languageId,
          startLine: codeLines.start,
          endLine: codeLines.end,
          command: cmd,
          cwd: plan.cwd,
          max: strength.mutants,
          baselineMs: Date.now() - t0,
          onProgress: (m) => rep.progress(m),
          isCancelled: () => rep.cancelled(),
        });
        if (!score.total) return { ok: true, detail: 'tests ran and passed (no code to put deliberate bugs in)' };
        lastStrength = `${score.caught}/${score.total}`;
        const pct = (100 * score.caught) / score.total;
        deps.log.appendLine(`[${candidate.tier}] ${scoreText(score)}${score.missed.length ? `; missed: ${describeMissed(score, 12)}` : ''}`);
        if (pct >= strength.minimum) return { ok: true, detail: `tests pass, and ${scoreText(score)}` };
        if (!best || score.caught / score.total > best.caught / best.total) {
          best = { text: lastCode, caught: score.caught, total: score.total, candidate, missed: describeMissed(score) };
        }
        // A paid model gets no second try just for strength; keep its tests with a warning instead.
        if (tierOf(config, candidate.tier).paid) {
          candidate.warning = `they ${scoreText(score)}, below your ${strength.minimum}% minimum. Missed: ${describeMissed(score, 3)}`;
          return { ok: true, detail: `tests pass, but ${scoreText(score)}` };
        }
        return { ok: false, detail: `tests pass, but ${scoreText(score)} (minimum ${strength.minimum}%). Not caught: ${describeMissed(score)}` };
      },
    },
    rep,
    (t: string) => (tierOf(config, t).paid ? 0 : config.sameTierRetries ?? 1),
  );
  // No tier reached the minimum: keep the strongest passing tests rather than nothing, and say so.
  if (!result.winner && best && !rep.cancelled()) {
    fs.writeFileSync(plan.testUri.fsPath, best.text);
    lastCode = best.text;
    lastStrength = `${best.caught}/${best.total}`;
    best.candidate.warning = `they catch only ${best.caught} of ${best.total} deliberate bugs, below your ${strength.minimum}% minimum. Missed: ${best.missed}`;
    result.winner = best.candidate;
  }
  await finish(deps, rep, config, 'tests', doc.languageId, result, lastCode ? { languageId: doc.languageId, code: lastCode } : undefined, {
    testStrength: result.winner ? lastStrength : undefined,
    doc,
    lines: [editor.selection.start.line + 1],
    scanText: code,
    decision,
    contextTokens: signals.contextTokens,
    startedAt,
    symbol: definedName(code),
    outputFile: path.basename(plan.testUri.fsPath),
  });
}

// ---------------------------------------------------------------- docs

const DOC_EXCLUDE = '{**/node_modules/**,**/venv/**,**/.venv/**,**/env/**,**/.git/**,**/.verity/**,**/.triage/**,**/__pycache__/**,**/dist/**,**/build/**,**/out/**,**/.next/**,**/coverage/**,**/*.pyc,**/*.vsix,**/.DS_Store,**/_to_delete/**}';
const MANIFESTS = ['package.json', 'pyproject.toml', 'requirements.txt', 'setup.py', 'setup.cfg', 'Cargo.toml', 'go.mod', 'Makefile', 'setup.sh', 'docker-compose.yml', 'Dockerfile', 'manage.py', 'pytest.ini', '.verity.json', '.triage.json'];

/** What a doc writer needs to know about the project: its layout and the files that say what it is. */
async function docsContext(): Promise<{ outline: string; manifests: { name: string; text: string }[] }> {
  const uris = await vscode.workspace.findFiles('**/*', DOC_EXCLUDE, 1500);
  const rel = uris.map((u) => vscode.workspace.asRelativePath(u, false)).filter((r) => !r.startsWith('..'));
  const manifests: { name: string; text: string }[] = [];
  let budget = 12_000; // characters: enough to describe a project, small enough for a free model
  const byDepth = rel.filter((r) => MANIFESTS.includes(path.basename(r)) && r.split('/').length <= 2).sort((a, b) => a.split('/').length - b.split('/').length);
  for (const r of byDepth) {
    if (budget <= 0) break;
    try {
      const full = path.join(workspaceRoot() ?? '', r);
      let text = fs.readFileSync(full, 'utf8');
      if (path.basename(r) === 'package.json') {
        // Only what describes the project; full dependency versions add nothing for a README.
        const j = JSON.parse(text);
        text = JSON.stringify({ name: j.name, description: j.description, scripts: j.scripts, dependencies: Object.keys(j.dependencies ?? {}), devDependencies: Object.keys(j.devDependencies ?? {}) }, null, 1);
      }
      text = text.slice(0, Math.min(2500, budget));
      budget -= text.length;
      manifests.push({ name: r, text });
    } catch {
      /* unreadable, skip */
    }
  }
  return { outline: projectOutline(rel), manifests };
}

/**
 * Write or update a doc (README and the like). There is nothing to test, so the check is only that a complete
 * document came back; the person is the real check, with Keep or Undo.
 */
export async function runDocs(deps: Deps, rep: Reporter, file: vscode.Uri, description: string) {
  const startedAt = Date.now();
  const config = await deps.getConfig();
  const existed = fs.existsSync(file.fsPath);
  const original = existed ? fs.readFileSync(file.fsPath, 'utf8') : '';
  const relName = vscode.workspace.asRelativePath(file, false);
  rep.progress('Reading the project layout…');
  const ctx = await docsContext();
  const signals: Signals = {
    requestType: 'docs',
    prompt: description,
    quickFixAvailable: false,
    diagnosticCount: 0,
    snippetLines: original.split('\n').length,
    crossFileRefs: 0,
    contextTokens: estimateTokens(ctx.outline + ctx.manifests.map((m) => m.text).join('') + original),
    pastEscalations: 0,
  };
  const decision = route(signals, config);
  rep.markdown(explain(decision, signals) + '\n\n' + describeLadder(config, decision.ladder) + '\n\nCheck: none for docs; you review the result and keep it or undo it.\n\n');

  let doc: vscode.TextDocument | undefined;
  const write = async (text: string) => {
    if (!fs.existsSync(file.fsPath)) {
      fs.mkdirSync(path.dirname(file.fsPath), { recursive: true });
      fs.writeFileSync(file.fsPath, '');
    }
    doc = await vscode.workspace.openTextDocument(file);
    const we = new vscode.WorkspaceEdit();
    we.replace(file, new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length)), text);
    await vscode.workspace.applyEdit(we);
    await doc.save();
  };
  let lastText = '';
  const result = await climb(
    config,
    decision.ladder.filter((t) => tierOf(config, t).provider !== 'builtin'),
    {
      onProgress: (m) => rep.progress(m),
      isCancelled: () => rep.cancelled(),
      attempt: async (tier, previous) => {
        const res = await askModel(deps, rep, config, tier, docsPrompt({ fileName: relName, existing: original, description, failures: previous, ...ctx }));
        const text = docFromReply(res.text);
        lastText = text;
        await write(text);
        await vscode.window.showTextDocument(doc!, { preview: false });
        const d = lineDiff(original, text);
        return {
          tier,
          describe: `${existed ? 'updated' : 'wrote'} ${relName} (${text.split('\n').length} lines)`,
          added: d.added,
          removed: d.removed,
          tokensIn: res.tokensIn,
          tokensOut: res.tokensOut,
          model: res.model ?? tierOf(config, tier).model ?? tierOf(config, tier).provider,
          revert: async () => {
            if (existed) await write(original);
            else fs.rmSync(file.fsPath, { force: true });
          },
        };
      },
      verify: async () => {
        const lines = lastText.trim().split('\n').filter((l) => l.trim());
        if (lines.length < 3) return { ok: false, detail: 'the answer was empty or only a line or two' };
        if (/\.(md|markdown)$/i.test(file.fsPath) && !lines.some((l) => /^#{1,3}\s/.test(l))) return { ok: false, detail: 'no Markdown headings, so probably not a document' };
        return { ok: true, detail: `${lines.length} lines; review it, then keep or undo` };
      },
    },
    rep,
  );
  await finish(deps, rep, config, 'docs', 'docs', result, undefined, {
    // The log only needs where the doc is; it may not exist if no model could run.
    doc: doc ?? ({ uri: file } as vscode.TextDocument),
    lines: [],
    scanText: '',
    decision,
    contextTokens: signals.contextTokens,
    startedAt,
    outputFile: relName,
  });
}
