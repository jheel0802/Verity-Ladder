import * as vscode from 'vscode';
import * as fs from 'fs';
import { classify, providerFor, RequestType, Savings, toFileConfig, configFromProfile, buildReport, buildHistory, parseLog, routeSummary } from '../core';
import * as os from 'os';
import * as path from 'path';
import { errorsOf } from './editor';
import { ConfigManager, COMMON_KEYS, KEYS_FILE, makeKeyResolver, workspaceRoot } from './setup';
import { Deps, PaidQuestion, Reporter, runDocs, runFix, runFunction, runTests, tierLabel } from './tasks';
import { Approach, FeatureOptions, runFeature } from './feature';
import { fileTarget, folderTarget } from './target';
import { APPROACH_LABEL } from '../core';
import { fixFiles, pickFiles, scanForErrors } from './batch';
import { runSetup } from './onboard';
import { openNotes, projectSettings, readProjectNotes } from './project';

const PARTICIPANT_ID = 'verity-ladder.verity';

export function activate(context: vscode.ExtensionContext) {
  const log = vscode.window.createOutputChannel('Verity Ladder');
  const resolveKey = makeKeyResolver(context.secrets);
  const configs = new ConfigManager(resolveKey);
  // Per project: counters and escalation memory live with the workspace, not the whole extension.
  const savings = new Savings(context.workspaceState);
  const undo = new Map<string, (userFacing?: boolean) => Promise<void>>();
  /** Run ids from the most recent folder batch, so they can be undone later from the command palette. */
  let lastBatch: string[] = [];

  // Each project keeps its own .verity folder: run log, history (shared context) and report.
  const projectDir = () => {
    const root = workspaceRoot();
    return root ? path.join(root, '.verity') : path.join(os.homedir(), '.verity', 'no-folder');
  };
  const logFile = () => vscode.workspace.getConfiguration('verityLadder').get<string>('logFile') || path.join(projectDir(), 'runs.jsonl');
  const historyFile = () => path.join(projectDir(), 'history.md');
  const readLog = (): string => {
    try {
      return fs.readFileSync(logFile(), 'utf8');
    } catch {
      return '';
    }
  };
  const ensureProjectDir = () => {
    const dir = projectDir();
    fs.mkdirSync(dir, { recursive: true });
    const ignore = path.join(dir, '.gitignore');
    // The raw log and report stay local; history.md is meant to be shared with teammates and other tools.
    if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, 'runs.jsonl\nreport.md\n');
  };
  const writeHistory = () => {
    const { runs, outcomes } = parseLog(readLog());
    const entries = runs
      .filter((r) => r.summary)
      .map((r) => ({
        time: r.time,
        file: r.file,
        summary: r.summary!,
        open: !r.winner || !!r.flag || !!r.skipped?.length,
        outcome: outcomes.get(r.id),
      }));
    fs.writeFileSync(historyFile(), buildHistory(entries, vscode.workspace.workspaceFolders?.[0]?.name ?? 'this project'));
  };
  const writeLog = (record: object) => {
    try {
      ensureProjectDir();
      fs.appendFileSync(logFile(), JSON.stringify(record) + '\n');
      writeHistory();
    } catch (e) {
      log.appendLine(`could not write run log: ${(e as Error).message}`);
    }
  };
  /** The last few summaries for one file, handed to models so they know what was already tried. */
  const historyFor = (relativeFile: string): string => {
    const { runs, outcomes } = parseLog(readLog());
    return runs
      .filter((r) => r.file === relativeFile && r.summary)
      .slice(-5)
      .map((r) => `- ${r.summary}${outcomes.get(r.id) === 'undone' ? ' (the person undid this change)' : ''}`)
      .join('\n');
  };
  const logOutcome = (id: string, outcome: 'kept' | 'undone') =>
    writeLog({ event: 'outcome', id, time: new Date().toISOString(), outcome });

  const deps: Deps = {
    async getConfig() {
      const { config, errors } = await configs.load();
      if (errors.length) {
        vscode.window.showWarningMessage(`Verity Ladder: problems in .verity.json, using defaults for those parts. ${errors.join(' · ')}`);
        configs.invalidate();
      }
      return config;
    },
    resolveKey,
    savings,
    log,
    undo,
    writeLog,
    historyFor,
    projectNotes: readProjectNotes,
  };

  // ------------------------------------------------ reporters

  /** The one question before money is spent: what free models did, and which paid model would be used. */
  async function askPaid(q: PaidQuestion, forMany = false): Promise<'yes' | 'all' | 'no'> {
    const detail =
      (q.tried.length ? `Free models tried:\n${q.tried.map((t) => `• ${t}`).join('\n')}` : 'This request starts at a paid model: no free model is set up or rated for it.') +
      `\n\nNext: ${q.tier}, one paid call (paid models never retry).` +
      '\n\nTo stop being asked, change "Verity Ladder: Paid Models" in Settings.';
    const buttons = forMany ? ['Use paid', 'Use paid for all remaining files'] : ['Use paid'];
    const pick = await vscode.window.showWarningMessage(
      q.tried.length ? 'Verity Ladder: free models could not do this. Use a paid model?' : 'Verity Ladder: use a paid model for this?',
      { modal: true, detail },
      ...buttons,
    );
    log.appendLine(`paid model ${q.tier}: ${pick ? 'allowed' : 'declined'}`);
    return pick === 'Use paid for all remaining files' ? 'all' : pick ? 'yes' : 'no';
  }

  function notificationReporter(title: string, progress: vscode.Progress<{ message?: string }>, token: vscode.CancellationToken): Reporter {
    const lines: string[] = [];
    return {
      progress: (m) => progress.report({ message: m.replace(/\*\*/g, '') }),
      markdown: (md) => {
        lines.push(md.trim());
        log.appendLine(md.trim().replace(/\*\*/g, ''));
      },
      code: () => undefined,
      cancelled: () => token.isCancellationRequested,
      confirmPaid: async (q) => (await askPaid(q)) !== 'no',
      offerUndo: async (id, summary) => {
        // Fire and forget so the progress notification can close.
        vscode.window.showInformationMessage(`Verity Ladder · ${summary}. Keep the change?`, 'Keep', 'Undo').then(async (choice) => {
          if (choice === 'Undo') await vscode.commands.executeCommand('verityLadder.undo', id);
          else {
            undo.delete(id);
            if (choice === 'Keep') logOutcome(id, 'kept');
          }
        });
      },
    };
  }

  function chatReporter(stream: vscode.ChatResponseStream, token: vscode.CancellationToken): Reporter {
    return {
      progress: (m) => stream.progress(m.replace(/\*\*/g, '')),
      markdown: (md) => stream.markdown(md),
      code: (lang, code) => stream.markdown(`\n\`\`\`${lang}\n${code}\n\`\`\`\n`),
      cancelled: () => token.isCancellationRequested,
      confirmPaid: async (q) => (await askPaid(q)) !== 'no',
      offerUndo: async (id) => {
        stream.button({ command: 'verityLadder.undo', title: 'Undo this change', arguments: [id] });
        stream.button({ command: 'verityLadder.keep', title: 'Keep', arguments: [id] });
      },
    };
  }

  async function withNotification(title: string, fn: (rep: Reporter) => Promise<unknown>) {
    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `Verity Ladder: ${title}`, cancellable: true },
      async (progress, token) => {
        log.show(true);
        log.appendLine(`--- ${new Date().toLocaleTimeString()} ${title} ---`);
        try {
          await fn(notificationReporter(title, progress, token));
        } catch (e) {
          vscode.window.showErrorMessage(`Verity Ladder: ${(e as Error).message}`);
        }
      },
    );
  }

  function activeEditor(): vscode.TextEditor | undefined {
    const ed = vscode.window.activeTextEditor;
    if (!ed) vscode.window.showWarningMessage('Verity Ladder: open a file first.');
    return ed;
  }

  async function runType(type: RequestType, rep: Reporter, editor: vscode.TextEditor, prompt: string, diags?: vscode.Diagnostic[]) {
    if (type === 'fix') return runFix(deps, rep, editor, prompt, diags);
    if (type === 'function') return runFunction(deps, rep, editor, prompt);
    if (type === 'docs') return runDocs(deps, rep, isDocFile(editor.document) ? editor.document.uri : readmeUri()!, prompt);
    if (type === 'feature') {
      const approach = await pickApproach();
      if (!approach) return;
      const files = await pickTestFiles(approach);
      if (!files) return;
      const description = prompt.trim() || (await vscode.window.showInputBox({ prompt: 'Describe the feature to build', ignoreFocusOut: true }));
      if (!description) return;
      return runFeature(deps, rep, fileTarget(editor.document), description, approach, files);
    }
    return runTests(deps, rep, editor, prompt);
  }

  async function pickApproach(): Promise<Approach[] | undefined> {
    const items: (vscode.QuickPickItem & { value: Approach[] | 'choose' })[] = [
      { label: 'Compare with project tests', description: 'direct, free + project tests, + self-tests, plan + free; you pick the tests', value: ['direct', 'known', 'knownself', 'knownplan'] },
      { label: 'Compare all (frontier writes the grading tests)', description: 'older experiment', value: ['direct', 'manager', 'keytests', 'plan', 'selftest', 'ladder'] },
      { label: 'Compare: frontier direct vs plan + tests + workers', value: ['direct', 'manager'] },
      { label: 'Compare: choose approaches…', value: 'choose' },
      { label: 'Frontier direct', description: 'the paid model writes it, as you would normally ask', value: ['direct'] },
      { label: 'Plan + tests + workers', description: 'paid model plans and writes tests, free models implement, tests decide', value: ['manager'] },
      { label: 'Plan + key tests + workers', description: 'paid model writes a plan and up to 6 tests for the hard parts, free models implement until they pass', value: ['keytests'] },
      { label: 'Plan + workers', description: 'paid model writes a short plan only, free models implement', value: ['plan'] },
      { label: 'Cheapest first + self-tests', description: 'a free model writes the code and its own tests; failures and hangs go back to it', value: ['selftest'] },
      { label: 'Cheapest first', description: 'free models write it from the description', value: ['ladder'] },
    ];
    const pick = await vscode.window.showQuickPick(items, { title: 'Verity Ladder: how should this feature be built?', ignoreFocusOut: true });
    if (!pick) return undefined;
    if (pick.value !== 'choose') return pick.value;
    const all: (vscode.QuickPickItem & { value: Approach })[] = (['direct', 'known', 'knownself', 'knownplan', 'manager', 'keytests', 'plan', 'selftest', 'ladder'] as Approach[]).map((a) => ({ label: APPROACH_LABEL[a], value: a, picked: true }));
    const chosen = await vscode.window.showQuickPick(all, { canPickMany: true, title: 'Approaches to compare', ignoreFocusOut: true });
    return chosen?.length ? chosen.map((c) => c.value) : undefined;
  }

  /** For approaches that use the project's tests: pick that file, and optionally hidden grading tests. */
  async function pickTestFiles(approaches: Approach[]): Promise<FeatureOptions | undefined> {
    const needsKnown = approaches.some((a) => a === 'known' || a === 'knownself' || a === 'knownplan');
    if (!needsKnown) return {};
    const root = workspaceRoot();
    const evalDir = root && fs.existsSync(path.join(root, 'eval')) ? vscode.Uri.file(path.join(root, 'eval')) : root ? vscode.Uri.file(root) : undefined;
    const known = await vscode.window.showOpenDialog({
      title: "Verity Ladder: pick the project's tests (every model sees these)",
      openLabel: 'Use as project tests',
      defaultUri: evalDir,
      canSelectMany: false,
      filters: { Tests: ['py', 'js', 'ts', 'mjs'] },
    });
    if (!known?.[0]) return undefined;
    const grader = await vscode.window.showOpenDialog({
      title: 'Verity Ladder: pick hidden grading tests (no model sees these). Cancel to skip grading.',
      openLabel: 'Use as hidden grading tests',
      defaultUri: evalDir,
      canSelectMany: false,
      filters: { Tests: ['py', 'js', 'ts', 'mjs'] },
    });
    return { knownTestsPath: known[0].fsPath, graderPath: grader?.[0]?.fsPath };
  }

  // ------------------------------------------------ setup

  async function testSetup(out: (md: string) => void) {
    const detected = await configs.detect(true);
    configs.invalidate();
    const { config, fromFile, errors } = await configs.load();
    out(`**Detected:** Ollama ${detected.ollama ? `running (${detected.ollama.models.length} models)` : 'not found'} · ` +
      `Claude Code CLI ${detected.claudeCli ? 'found' : 'not found'} · keys: ${detected.keys.length ? detected.keys.join(', ') : 'none'}\n\n`);
    out(`**Config:** ${fromFile ? '.verity.json' : 'auto-detected defaults (no .verity.json yet)'}\n\n`);
    if (errors.length) out(`⚠️ ${errors.join('; ')}\n\n`);
    out('| Tier | Runs | Status |\n| --- | --- | --- |\n');
    for (const t of config.tiers) {
      let status = '✅ always available';
      if (t.provider !== 'builtin') {
        const t0 = Date.now();
        try {
          const p = await providerFor(t, resolveKey, workspaceRoot() ?? process.cwd());
          const r = await p.complete({ system: 'Reply with the single word: ok', user: 'ping' }, AbortSignal.timeout(t.timeoutMs ?? 60_000));
          status = r.text.trim() ? `✅ ${Date.now() - t0} ms${r.note ? ` (${r.note})` : ''}` : '⚠️ empty reply';
        } catch (e) {
          status = `❌ ${(e as Error).message}`;
        }
      }
      out(`| ${t.name} | ${tierLabel(t)} | ${status} |\n`);
    }
    return fromFile;
  }

  // ------------------------------------------------ chat participant

  const participant = vscode.chat.createChatParticipant(PARTICIPANT_ID, async (request, _ctx, stream, token) => {
    try {
      if (request.command === 'setup') {
        const fromFile = await testSetup((md) => stream.markdown(md));
        if (!fromFile) stream.button({ command: 'verityLadder.createConfig', title: 'Create .verity.json' });
        stream.button({ command: 'verityLadder.setKey', title: 'Set an API key' });
        return;
      }
      if (request.command === 'savings') {
        stream.markdown(savings.summary());
        return;
      }
      const editor = vscode.window.activeTextEditor;
      if (!editor) {
        stream.markdown('Open the file you want help with, then ask again.');
        return;
      }
      const cursor = editor.selection.active;
      const errs = errorsOf(editor.document.uri);
      const c = classify({
        command: request.command,
        prompt: request.prompt,
        hasDiagnosticAtCursor: errs.some((d) => d.range.contains(cursor) || d.range.start.line === cursor.line),
        fileHasErrors: errs.length > 0,
        hasSelection: !editor.selection.isEmpty,
      });
      if (!c.type) {
        stream.markdown(
          `I can't tell which kind of request this is (${c.reason}). This version handles three kinds; pick one:\n\n` +
            '`/fix` an error · `/function` write a function · `/tests` write tests · `/feature` build a feature\n\n',
        );
        for (const t of c.suggestions) {
          stream.button({ command: 'verityLadder.runType', title: `/${t}`, arguments: [t, request.prompt] });
        }
        return;
      }
      stream.markdown(`*Request type: **${c.type}** (${c.reason}).* `);
      await runType(c.type, chatReporter(stream, token), editor, request.prompt);
    } catch (e) {
      stream.markdown(`\n\n❌ ${(e as Error).message}`);
    }
  });
  participant.iconPath = new vscode.ThemeIcon('filter');

  // ------------------------------------------------ lightbulb

  const codeActions = vscode.languages.registerCodeActionsProvider(
    { scheme: 'file' },
    {
      provideCodeActions(document, _range, ctx) {
        const errs = ctx.diagnostics.filter((d) => d.severity === vscode.DiagnosticSeverity.Error);
        if (!errs.length) return [];
        const action = new vscode.CodeAction('Fix with Verity Ladder (free first)', vscode.CodeActionKind.QuickFix);
        action.diagnostics = errs;
        action.command = { command: 'verityLadder.fixDiagnostic', title: action.title, arguments: [document.uri, errs] };
        return [action];
      },
    },
    { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] },
  );

  // ------------------------------------------------ commands

  const setupDeps = { secrets: context.secrets, resolveKey, configs, log };

  /** One place to start: the three jobs, plus setup, report and undo. Each job says which model it starts with. */
  async function openMenu() {
    const editor = vscode.window.activeTextEditor;
    const { config } = await configs.load();
    const starts = new Map(routeSummary(config.tiers).map((r) => [r.type, r.first]));
    const startText = (type: string) => {
      const first = starts.get(type);
      const t = config.tiers.find((x) => x.name === first);
      return first ? `starts with ${first}${t?.paid ? ' (paid)' : ' (free)'}` : 'no model available: run setup';
    };
    const errs = editor ? errorsOf(editor.document.uri) : [];
    const cursor = editor?.selection.active;
    const atCursor = cursor ? errs.filter((d) => d.range.contains(cursor) || d.range.start.line === cursor.line) : [];
    type MenuItem = vscode.QuickPickItem & { run?: () => Thenable<unknown> | Promise<unknown> };
    const items: MenuItem[] = [
      {
        label: '$(wrench) Fix bug',
        description: !editor ? 'open a file first' : atCursor.length ? `the error on this line · ${startText('Fix bug')}` : errs.length ? `${errs.length} error${errs.length === 1 ? '' : 's'} in this file · ${startText('Fix bug')}` : 'no errors in this file',
        run: () => fixBug(),
      },
      {
        label: '$(package) Build feature',
        description: `a function, a feature, a package, or docs · ${startText('Build a feature')}`,
        run: () => buildMenu(),
      },
      {
        label: '$(beaker) Make test cases',
        description: `for the selection or the function at the cursor · ${startText('Make test cases')}`,
        run: () => vscode.commands.executeCommand('verityLadder.writeTests'),
      },
      { label: '', kind: vscode.QuickPickItemKind.Separator },
      { label: '$(settings) Project settings and notes', description: 'test command, models, paid on or off, notes for every request', run: () => projectSettings(configs) },
      { label: '$(gear) Set up AI tools', description: 'find models on this computer, add free ones, rate them', run: () => runSetup(setupDeps) },
      { label: '$(graph) Report and history', run: () => vscode.commands.executeCommand('verityLadder.showReport') },
      { label: '$(discard) Undo last change', run: () => vscode.commands.executeCommand('verityLadder.undoLast') },
    ];
    const pick = await vscode.window.showQuickPick(items, { title: 'Verity Ladder', placeHolder: 'What do you want to do?' });
    await pick?.run?.();
  }

  async function fixBug() {
    const editor = activeEditor();
    if (!editor) return;
    if (errorsOf(editor.document.uri).length) {
      // The error under the cursor if there is one, else every error in the file.
      return withNotification('fixing', (rep) => runFix(deps, rep, editor, ''));
    }
    const choice = await vscode.window.showInformationMessage(
      'Verity Ladder: no errors in this file. Look for errors in a folder instead?',
      'Scan a folder',
    );
    if (choice) await vscode.commands.executeCommand('verityLadder.fixFolder');
  }

  const isDocFile = (d: vscode.TextDocument) => ['markdown', 'plaintext', 'restructuredtext', 'asciidoc'].includes(d.languageId) || /\.(md|markdown|txt|rst|adoc)$/i.test(d.fileName);
  const readmeUri = () => {
    const root = workspaceRoot();
    if (!root) return undefined;
    const found = ['README.md', 'readme.md', 'Readme.md', 'README.rst', 'README.txt', 'README'].find((n) => fs.existsSync(path.join(root, n)));
    return vscode.Uri.file(path.join(root, found ?? 'README.md'));
  };

  /** Docs: no tests to ask about. Which file, then optionally what to cover. */
  async function docsFlow(file?: vscode.Uri) {
    if (!file) {
      const readme = readmeUri();
      if (!readme) return vscode.window.showWarningMessage('Verity Ladder: open a project folder first.');
      const editor = vscode.window.activeTextEditor;
      const items = [
        { label: `$(book) ${path.basename(readme.fsPath)}`, description: fs.existsSync(readme.fsPath) ? 'update the project README' : 'write a README for this project', uri: readme as vscode.Uri | undefined },
        ...(editor && isDocFile(editor.document) && editor.document.uri.fsPath !== readme.fsPath
          ? [{ label: `$(file) ${path.basename(editor.document.fileName)}`, description: 'the open file', uri: editor.document.uri as vscode.Uri | undefined }]
          : []),
        { label: '$(new-file) Another file…', description: 'e.g. docs/setup.md', uri: undefined as vscode.Uri | undefined },
      ];
      const pick = await vscode.window.showQuickPick(items, { title: 'Verity Ladder: which document?' });
      if (!pick) return;
      file = pick.uri ?? (await vscode.window.showSaveDialog({ defaultUri: vscode.Uri.file(path.join(workspaceRoot()!, 'docs', 'guide.md')), filters: { Markdown: ['md'], Text: ['txt', 'rst'] }, saveLabel: 'Write it here' }));
      if (!file) return;
    }
    const description = await vscode.window.showInputBox({
      prompt: `What should ${path.basename(file.fsPath)} cover? Leave empty for the usual: what it is, setup, running, tests, layout.`,
      ignoreFocusOut: true,
    });
    if (description === undefined) return;
    await withNotification('writing docs', (rep) => runDocs(deps, rep, file!, description));
  }

  async function buildMenu() {
    const editor = vscode.window.activeTextEditor;
    // A doc open: nothing to test, so straight to the docs flow.
    if (editor && isDocFile(editor.document)) return docsFlow(editor.document.uri);
    const pick = await vscode.window.showQuickPick(
      [
        { label: '$(symbol-method) A function at the cursor', description: editor && !editor.selection.isEmpty ? 'from the selected stub' : 'describe it', value: 'function' },
        { label: '$(file-code) A feature in this file', description: editor ? editor.document.fileName.split(/[\\/]/).pop() : 'open a file first', value: 'file' },
        { label: '$(folder) A feature across several files', description: 'a package folder', value: 'folder' },
        { label: '$(book) Docs: a README or another document', description: 'no tests; you review it', value: 'docs' },
      ],
      { title: 'Verity Ladder: build what?' },
    );
    if (!pick) return;
    if (pick.value === 'function') return vscode.commands.executeCommand('verityLadder.writeFunction');
    if (pick.value === 'folder') return buildDefault(undefined);
    if (pick.value === 'docs') return docsFlow();
    if (!editor) return vscode.window.showWarningMessage('Verity Ladder: open the file to build in first.');
    return buildDefault(editor);
  }

  /**
   * The default way to build a feature, no approach to choose: with the project's tests a free model works
   * until they pass (best in our tests); without them, a free model writes its own tests and must pass them.
   */
  async function buildDefault(editor: vscode.TextEditor | undefined, folder?: vscode.Uri) {
    if (!editor && !folder) {
      const picked = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, defaultUri: workspaceRoot() ? vscode.Uri.file(workspaceRoot()!) : undefined, openLabel: 'Build feature in this package' });
      folder = picked?.[0];
      if (!folder) return;
    }
    const description = await vscode.window.showInputBox({
      prompt: 'Describe the feature',
      placeHolder: 'e.g. a sliding window rate limiter class with allow(key) -> bool',
      ignoreFocusOut: true,
    });
    if (!description) return;
    const tests = await vscode.window.showQuickPick(
      [
        { label: '$(file) Use my tests for this feature', description: 'recommended: a free model works until your tests pass', value: 'known' },
        { label: '$(beaker) No tests: the model writes its own', description: 'it must pass them; less reliable than your tests', value: 'self' },
      ],
      { title: 'Verity Ladder: what decides that the feature works?', ignoreFocusOut: true },
    );
    if (!tests) return;
    let opts: FeatureOptions = { quiet: true };
    if (tests.value === 'known') {
      const root = workspaceRoot();
      const file = await vscode.window.showOpenDialog({
        title: 'Verity Ladder: pick the test file for this feature',
        openLabel: 'Use these tests',
        defaultUri: root ? vscode.Uri.file(root) : undefined,
        canSelectMany: false,
        filters: { Tests: ['py', 'js', 'ts', 'mjs'] },
      });
      if (!file?.[0]) return;
      opts = { ...opts, knownTestsPath: file[0].fsPath };
    }
    const approach: Approach[] = [tests.value === 'known' ? 'known' : 'selftest'];
    const target = editor ? fileTarget(editor.document) : folderTarget(folder!);
    await withNotification('building feature', (rep) => runFeature(deps, rep, target, description, approach, opts));
  }

  const commands = [
    vscode.commands.registerCommand('verityLadder.menu', openMenu),
    vscode.commands.registerCommand('verityLadder.setup', () => runSetup(setupDeps)),
    vscode.commands.registerCommand('verityLadder.rateModels', () => runSetup(setupDeps, { forceRating: true })),
    vscode.commands.registerCommand('verityLadder.fixBug', fixBug),
    vscode.commands.registerCommand('verityLadder.projectSettings', () => projectSettings(configs)),
    vscode.commands.registerCommand('verityLadder.projectNotes', openNotes),
    vscode.commands.registerCommand('verityLadder.buildMenu', buildMenu),
    vscode.commands.registerCommand('verityLadder.writeDocs', () => docsFlow()),
    vscode.commands.registerCommand('verityLadder.buildInFolder', (folder?: vscode.Uri) => buildDefault(undefined, folder)),
    vscode.commands.registerCommand('verityLadder.fixDiagnostic', async (uri: vscode.Uri, diags: vscode.Diagnostic[]) => {
      const editor = vscode.window.visibleTextEditors.find((e) => e.document.uri.toString() === uri.toString()) ?? activeEditor();
      if (editor) await withNotification('fixing', (rep) => runFix(deps, rep, editor, '', diags));
    }),
    vscode.commands.registerCommand('verityLadder.fixFile', async () => {
      const editor = activeEditor();
      if (editor) await withNotification('fixing file', (rep) => runFix(deps, rep, editor, '', errorsOf(editor.document.uri)));
    }),
    vscode.commands.registerCommand('verityLadder.writeFunction', async () => {
      const editor = activeEditor();
      if (!editor) return;
      const prompt = editor.selection.isEmpty
        ? await vscode.window.showInputBox({ prompt: 'Describe the function to write at the cursor' })
        : '';
      if (prompt === undefined) return;
      await withNotification('writing function', (rep) => runFunction(deps, rep, editor, prompt));
    }),
    vscode.commands.registerCommand('verityLadder.buildFeature', async () => {
      const editor = activeEditor();
      if (!editor) return;
      const approach = await pickApproach();
      if (!approach) return;
      const files = await pickTestFiles(approach);
      if (!files) return;
      const description = await vscode.window.showInputBox({
        prompt: 'Describe the feature to build in this file',
        placeHolder: 'e.g. a thread-safe sliding window rate limiter class with allow(key) -> bool',
        ignoreFocusOut: true,
      });
      if (!description) return;
      await withNotification('building feature', (rep) => runFeature(deps, rep, fileTarget(editor.document), description, approach, files));
    }),
    vscode.commands.registerCommand('verityLadder.buildFeatureFolder', async (folder?: vscode.Uri) => {
      if (!folder) {
        const picked = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, openLabel: 'Build feature in this package' });
        folder = picked?.[0];
      }
      if (!folder) return;
      const approach = await pickApproach();
      if (!approach) return;
      const files = await pickTestFiles(approach);
      if (!files) return;
      const description = await vscode.window.showInputBox({
        prompt: `Describe the feature to build across files in ${path.basename(folder.fsPath)}/`,
        placeHolder: 'e.g. a notifications package with templates.py, channels.py, dispatcher.py ...',
        ignoreFocusOut: true,
      });
      if (!description) return;
      const target = folderTarget(folder);
      await withNotification('building feature (several files)', (rep) => runFeature(deps, rep, target, description, approach, files));
    }),
    vscode.commands.registerCommand('verityLadder.writeTests', async () => {
      const editor = activeEditor();
      if (editor) await withNotification('writing tests', (rep) => runTests(deps, rep, editor, ''));
    }),
    vscode.commands.registerCommand('verityLadder.runType', async (type: RequestType, prompt = '') => {
      const editor = activeEditor();
      if (editor) await withNotification(type, (rep) => runType(type, rep, editor, prompt));
    }),
    vscode.commands.registerCommand('verityLadder.undo', async (id: string) => {
      const fn = undo.get(id);
      if (!fn) return vscode.window.showInformationMessage('Verity Ladder: nothing to undo (already undone or kept).');
      try {
        await fn(true);
      } catch (e) {
        log.appendLine(`undo failed: ${(e as Error).message}`);
        return vscode.window.showErrorMessage(`Verity Ladder: ${(e as Error).message}`);
      }
      undo.delete(id);
      logOutcome(id, 'undone');
      vscode.window.showInformationMessage('Verity Ladder: change undone.');
    }),
    vscode.commands.registerCommand('verityLadder.testSetup', async () => {
      log.show(true);
      log.appendLine('--- Test setup ---');
      await testSetup((md) => log.append(md.replace(/\*\*/g, '')));
    }),
    vscode.commands.registerCommand('verityLadder.createConfig', async () => {
      const p = configs.configPath();
      if (!p) return vscode.window.showWarningMessage('Verity Ladder: open a folder first.');
      if (!fs.existsSync(p)) {
        const config = configFromProfile(await configs.profile());
        fs.writeFileSync(p, JSON.stringify(toFileConfig(config), null, 2) + '\n');
      }
      configs.invalidate();
      await vscode.window.showTextDocument(vscode.Uri.file(p));
    }),
    vscode.commands.registerCommand('verityLadder.setKey', async () => {
      const { config } = await configs.load();
      const names = [...new Set([...config.tiers.map((t) => t.key).filter((k): k is string => !!k), ...COMMON_KEYS])];
      const name = await vscode.window.showQuickPick(names, { placeHolder: 'Which key? (only the name goes in .verity.json)' });
      if (!name) return;
      const value = await vscode.window.showInputBox({ prompt: `Value for ${name}`, password: true, ignoreFocusOut: true });
      if (!value) return;
      await context.secrets.store(`verityLadder.${name}`, value.trim());
      configs.invalidate();
      vscode.window.showInformationMessage(`Verity Ladder: ${name} saved in VS Code secret storage. (You can also use ${KEYS_FILE}.)`);
    }),
    vscode.commands.registerCommand('verityLadder.fixFolder', async (folder?: vscode.Uri) => {
      const roots = vscode.workspace.workspaceFolders ?? [];
      if (!roots.length) return vscode.window.showWarningMessage('Verity Ladder: open a folder first.');
      let base = folder;
      if (!base) {
        const pick = await vscode.window.showQuickPick(
          [
            ...roots.map((r) => ({ label: `$(root-folder) ${r.name}`, description: 'whole workspace folder', uri: r.uri })),
            { label: '$(folder) Choose a folder…', description: 'pick a subfolder', uri: undefined as vscode.Uri | undefined },
          ],
          { title: 'Verity Ladder: fix errors in…' },
        );
        if (!pick) return;
        base = pick.uri;
        if (!base) {
          const chosen = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, defaultUri: roots[0].uri, openLabel: 'Scan this folder' });
          if (!chosen?.length) return;
          base = chosen[0];
        }
      }
      const where = vscode.workspace.asRelativePath(base) || roots[0].name;
      log.show(true);
      log.appendLine(`--- ${new Date().toLocaleTimeString()} scanning ${where} ---`);

      const scan = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: `Verity Ladder: scanning ${where}`, cancellable: true },
        (progress, token) => scanForErrors(base!, (m) => progress.report({ message: m }), () => token.isCancellationRequested),
      );
      log.appendLine(`scanned ${scan.scanned} files, ${scan.files.length} with errors${scan.truncated ? ' (stopped at 400 files)' : ''}`);
      if (!scan.files.length) {
        return vscode.window.showInformationMessage(`Verity Ladder: no errors found in ${scan.scanned} files under ${where}.`);
      }
      const chosen = await pickFiles(scan.files);
      if (!chosen?.length) return;

      // Asked per file, unless the person says yes (or no) for all remaining files.
      let paidForAll: boolean | undefined;
      const result = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: `Verity Ladder: fixing ${chosen.length} files`, cancellable: true },
        (progress, token) =>
          fixFiles(deps, {
            progress: (m) => progress.report({ message: m }),
            markdown: () => undefined,
            code: () => undefined,
            cancelled: () => token.isCancellationRequested,
            offerUndo: async () => undefined,
            confirmPaid: async (q) => {
              if (paidForAll !== undefined) return paidForAll;
              const a = await askPaid(q, chosen.length > 1);
              if (a === 'all') paidForAll = true;
              return a !== 'no';
            },
          }, chosen),
      );

      lastBatch = result.fixed.map((f) => f.runId);
      const byTier = new Map<string, number>();
      for (const f of result.fixed) byTier.set(f.tier, (byTier.get(f.tier) ?? 0) + 1);
      const tierText = [...byTier].map(([t, n]) => `${t}: ${n}`).join(', ');
      const summary = `Fixed ${result.fixed.length} of ${chosen.length} files${tierText ? ` (${tierText})` : ''}.` +
        (result.failed.length ? ` ${result.failed.length} could not be fixed and are unchanged.` : '') +
        (result.fixed.some((f) => f.flag) ? ` ⚠️ ${result.fixed.filter((f) => f.flag).length} look like they hid the error instead of fixing it; check those before keeping.` : '');
      log.appendLine(`\n${summary}`);
      for (const u of result.failed) log.appendLine(`  not fixed: ${vscode.workspace.asRelativePath(u)}`);
      for (const f of result.fixed.filter((x) => x.flag)) log.appendLine(`  ⚠️ review: ${vscode.workspace.asRelativePath(f.uri)}: ${f.flag}`);
      if (!result.fixed.length) return vscode.window.showWarningMessage(`Verity Ladder: ${summary}`);

      const choice = await vscode.window.showInformationMessage(
        `Verity Ladder: ${summary} Changes are unsaved so you can review them first.`,
        { modal: false },
        'Keep all and save',
        'Undo all',
        'Show report',
      );
      if (choice === 'Keep all and save') {
        for (const f of result.fixed) {
          if (undo.delete(f.runId)) logOutcome(f.runId, 'kept');
          const d = vscode.workspace.textDocuments.find((t) => t.uri.toString() === f.uri.toString());
          await d?.save();
        }
        vscode.window.showInformationMessage(`Verity Ladder: kept and saved ${result.fixed.length} files.`);
      } else if (choice === 'Undo all') {
        await vscode.commands.executeCommand('verityLadder.undoBatch');
      } else if (choice === 'Show report') {
        await vscode.commands.executeCommand('verityLadder.showReport');
        vscode.window.showInformationMessage('Verity Ladder: changes are still unsaved. Review them, then save or use Undo on each file.');
      }
    }),
    vscode.commands.registerCommand('verityLadder.undoBatch', async () => {
      const ids = lastBatch.filter((id) => undo.has(id));
      if (!ids.length) return vscode.window.showInformationMessage('Verity Ladder: nothing left to undo from the last folder run.');
      let ok = 0;
      const failed: string[] = [];
      // Newest first; one failure must not stop the rest.
      for (const id of [...ids].reverse()) {
        try {
          await undo.get(id)!(true);
          undo.delete(id);
          logOutcome(id, 'undone');
          ok++;
        } catch (e) {
          failed.push((e as Error).message);
          log.appendLine(`undo failed: ${(e as Error).message}`);
        }
      }
      if (failed.length) {
        vscode.window.showWarningMessage(`Verity Ladder: undid ${ok} of ${ids.length}. ${failed.length} failed (see Output). Use File: Revert File on those.`);
      } else {
        vscode.window.showInformationMessage(`Verity Ladder: undid all ${ok} changes.`);
      }
    }),
    vscode.commands.registerCommand('verityLadder.undoLast', async () => {
      const ids = [...undo.keys()];
      if (!ids.length) return vscode.window.showInformationMessage('Verity Ladder: nothing to undo.');
      await vscode.commands.executeCommand('verityLadder.undo', ids[ids.length - 1]);
    }),
    vscode.commands.registerCommand('verityLadder.keep', (id: string) => {
      if (undo.delete(id)) logOutcome(id, 'kept');
    }),
    vscode.commands.registerCommand('verityLadder.showReport', async () => {
      const text = readLog();
      ensureProjectDir();
      const reportPath = path.join(projectDir(), 'report.md');
      try {
        fs.mkdirSync(path.dirname(reportPath), { recursive: true });
        fs.writeFileSync(reportPath, buildReport(text));
      } catch (e) {
        return vscode.window.showErrorMessage(`Verity Ladder: could not write report: ${(e as Error).message}`);
      }
      await vscode.commands.executeCommand('markdown.showPreview', vscode.Uri.file(reportPath));
    }),
    vscode.commands.registerCommand('verityLadder.openHistory', async () => {
      if (!fs.existsSync(historyFile())) return vscode.window.showInformationMessage('Verity Ladder: no history in this project yet.');
      await vscode.commands.executeCommand('markdown.showPreview', vscode.Uri.file(historyFile()));
    }),
    vscode.commands.registerCommand('verityLadder.shareHistory', async () => {
      const root = workspaceRoot();
      if (!root) return vscode.window.showWarningMessage('Verity Ladder: open a folder first.');
      const marker = '<!-- verity-ladder -->';
      const legacyMarker = '<!-- ai-triage -->';
      const note = `\n${marker}\n## Verity Ladder history\n\nRecent automated fixes and open issues for this project are in \`.verity/history.md\`. Read it before changing a file it mentions, and do not repeat an approach it lists as undone or failed.\n`;
      const targets = ['AGENTS.md', 'CLAUDE.md'].map((f) => path.join(root, f));
      const existing = targets.filter((f) => fs.existsSync(f));
      const files = existing.length ? existing : [targets[0]];
      const changed: string[] = [];
      for (const f of files) {
        const text = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
        if (text.includes(marker) || text.includes(legacyMarker)) continue;
        fs.writeFileSync(f, text + note);
        changed.push(path.basename(f));
      }
      vscode.window.showInformationMessage(
        changed.length
          ? `Verity Ladder: added a pointer to .verity/history.md in ${changed.join(' and ')}. Claude Code, Codex and others read these files.`
          : 'Verity Ladder: AGENTS.md / CLAUDE.md already point to the history.',
      );
    }),
    vscode.commands.registerCommand('verityLadder.openLog', async () => {
      if (!fs.existsSync(logFile())) return vscode.window.showInformationMessage('Verity Ladder: no runs logged yet.');
      await vscode.window.showTextDocument(vscode.Uri.file(logFile()));
    }),
    vscode.commands.registerCommand('verityLadder.resetHistory', async () => {
      await savings.resetEscalations();
      vscode.window.showInformationMessage('Verity Ladder: escalation history cleared. Requests start at their normal tier again.');
    }),
    vscode.commands.registerCommand('verityLadder.showSavings', () => {
      vscode.window.showInformationMessage(`Verity Ladder: ${savings.summary().replace(/\*\*/g, '')}`);
    }),
  ];

  // First run: point people at setup once.
  if (!context.globalState.get('verityLadder.welcomed')) {
    context.globalState.update('verityLadder.welcomed', true);
    vscode.window
      .showInformationMessage('Verity Ladder is installed. Find the AI tools on this computer and rate the free ones?', 'Set up', 'Later')
      .then((c) => c === 'Set up' && vscode.commands.executeCommand('verityLadder.setup'));
  }

  context.subscriptions.push(log, participant, codeActions, ...commands);
}

export function deactivate() {}

