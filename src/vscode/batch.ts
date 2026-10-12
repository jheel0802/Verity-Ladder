import * as vscode from 'vscode';
import * as path from 'path';
import { errorsOf } from './editor';
import { Deps, Reporter, runFix } from './tasks';

const SOURCE_GLOB = '**/*.{py,js,jsx,ts,tsx,mjs,cjs}';
// Never scan installed packages, build output, caches or backup copies.
const EXCLUDE_GLOB =
  '{**/node_modules/**,**/venv/**,**/.venv/**,**/env/**,**/site-packages/**,**/__pycache__/**,**/dist/**,**/build/**,**/.git/**,**/_originals/**,**/_to_delete/**,**/migrations/**,**/*.min.js}';
const MAX_FILES = 400;

export interface FileErrors {
  uri: vscode.Uri;
  errors: vscode.Diagnostic[];
}

/** Wait until the language server has reported on this file (or give up after timeoutMs). */
function diagnosticsReady(uri: vscode.Uri, timeoutMs: number): Promise<void> {
  if (vscode.languages.getDiagnostics(uri).length) return Promise.resolve();
  return new Promise((resolve) => {
    let quiet: NodeJS.Timeout | undefined;
    const done = () => {
      sub.dispose();
      clearTimeout(hard);
      if (quiet) clearTimeout(quiet);
      resolve();
    };
    const hard = setTimeout(done, timeoutMs);
    const sub = vscode.languages.onDidChangeDiagnostics((e) => {
      if (!e.uris.some((u) => u.toString() === uri.toString())) return;
      if (quiet) clearTimeout(quiet);
      quiet = setTimeout(done, 300);
    });
  });
}

/**
 * Find every source file under `base` and collect its errors. Files are opened in the background
 * (not shown) because many language servers only check files that are open.
 */
export async function scanForErrors(
  base: vscode.Uri,
  progress: (msg: string) => void,
  cancelled: () => boolean,
): Promise<{ files: FileErrors[]; scanned: number; truncated: boolean }> {
  const pattern = new vscode.RelativePattern(base, SOURCE_GLOB);
  const uris = await vscode.workspace.findFiles(pattern, EXCLUDE_GLOB, MAX_FILES + 1);
  const truncated = uris.length > MAX_FILES;
  const list = uris.slice(0, MAX_FILES).sort((a, b) => a.fsPath.localeCompare(b.fsPath));
  const files: FileErrors[] = [];
  let i = 0;
  for (const uri of list) {
    if (cancelled()) break;
    i++;
    progress(`Scanning ${i}/${list.length}: ${vscode.workspace.asRelativePath(uri)}`);
    const doc = await vscode.workspace.openTextDocument(uri);
    const isJs = /\.(js|jsx|ts|tsx|mjs|cjs)$/.test(uri.fsPath);
    if (isJs) {
      // The JavaScript/TypeScript checker only reports on files shown in an editor, and starts slower.
      // A preview tab is reused for each file, so this leaves one tab, not dozens.
      await vscode.window.showTextDocument(doc, { preview: true, preserveFocus: true });
    }
    await diagnosticsReady(uri, isJs ? 7000 : 2500);
    const errors = errorsOf(uri);
    if (errors.length) files.push({ uri, errors });
  }
  return { files, scanned: i, truncated };
}

/** Let the person untick files before anything changes. */
export async function pickFiles(files: FileErrors[]): Promise<FileErrors[] | undefined> {
  const items = files.map((f) => ({
    label: vscode.workspace.asRelativePath(f.uri),
    description: `${f.errors.length} error${f.errors.length === 1 ? '' : 's'}`,
    detail: f.errors
      .slice(0, 2)
      .map((d) => `line ${d.range.start.line + 1}: ${d.message.split('\n')[0]}`)
      .join(' · '),
    picked: true,
    file: f,
  }));
  const chosen = await vscode.window.showQuickPick(items, {
    canPickMany: true,
    ignoreFocusOut: true,
    title: `Verity Ladder: ${files.length} files with errors. Untick any you do not want changed.`,
    placeHolder: 'Some errors may be false alarms in correct code (e.g. Django models). Untick those files.',
  });
  return chosen?.map((c) => c.file);
}

export interface BatchResult {
  fixed: { uri: vscode.Uri; runId: string; tier: string; flag?: string }[];
  failed: vscode.Uri[];
}

/** Fix each file in turn. Changes stay unsaved until the person chooses Keep all or Undo all. */
export async function fixFiles(deps: Deps, base: Reporter, files: FileErrors[]): Promise<BatchResult> {
  const result: BatchResult = { fixed: [], failed: [] };
  let n = 0;
  for (const f of files) {
    if (base.cancelled()) break;
    n++;
    const name = vscode.workspace.asRelativePath(f.uri);
    const prefix = `File ${n}/${files.length} (${path.basename(f.uri.fsPath)})`;
    deps.log.appendLine(`\n=== ${prefix}: ${name} ===`);
    // Per-file reporter: progress goes to the notification, details to the log, and Undo is collected for the end.
    const rep: Reporter = {
      progress: (m) => base.progress(`${prefix}: ${m.replace(/\*\*/g, '')}`),
      markdown: (md) => deps.log.appendLine(md.trim().replace(/\*\*/g, '')),
      code: () => undefined,
      cancelled: base.cancelled,
      offerUndo: async () => undefined,
      confirmPaid: base.confirmPaid ? (q) => base.confirmPaid!({ ...q, tier: `${q.tier} for ${path.basename(f.uri.fsPath)}` }) : undefined,
    };
    const doc = await vscode.workspace.openTextDocument(f.uri);
    const current = errorsOf(f.uri);
    if (!current.length) {
      deps.log.appendLine('no errors left in this file (an earlier change in this run already resolved them)');
      continue;
    }
    const out = await runFix(deps, rep, { document: doc, selection: new vscode.Selection(0, 0, 0, 0) }, '', current);
    if (out.winner && out.runId) result.fixed.push({ uri: f.uri, runId: out.runId, tier: out.winner, flag: out.flag });
    else result.failed.push(f.uri);
  }
  return result;
}
