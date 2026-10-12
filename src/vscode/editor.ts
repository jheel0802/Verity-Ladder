import * as vscode from 'vscode';
import { LineRange } from '../core';

export function errorsOf(uri: vscode.Uri): vscode.Diagnostic[] {
  return vscode.languages.getDiagnostics(uri).filter((d) => d.severity === vscode.DiagnosticSeverity.Error);
}

export function diagKey(d: vscode.Diagnostic): string {
  const code = typeof d.code === 'object' ? d.code?.value : d.code;
  return `${code ?? ''}|${d.message}`;
}

export function diagCode(d: vscode.Diagnostic): string {
  const code = typeof d.code === 'object' ? d.code?.value : d.code;
  return code !== undefined ? String(code) : '';
}

function timeoutMs(): number {
  return vscode.workspace.getConfiguration('verityLadder').get<number>('diagnosticsTimeoutMs', 4000);
}

/**
 * Run an edit and wait until the language server has re-checked the file:
 * the first diagnostics update for this file, then a short quiet period. Falls back to the timeout.
 */
export async function editAndSettle(uri: vscode.Uri, edit: () => Thenable<unknown> | Promise<unknown>): Promise<void> {
  const quietMs = 400;
  let resolveFn!: () => void;
  const done = new Promise<void>((r) => (resolveFn = r));
  let quietTimer: NodeJS.Timeout | undefined;
  const hardTimer = setTimeout(() => resolveFn(), timeoutMs());
  const sub = vscode.languages.onDidChangeDiagnostics((e) => {
    if (!e.uris.some((u) => u.toString() === uri.toString())) return;
    if (quietTimer) clearTimeout(quietTimer);
    quietTimer = setTimeout(() => resolveFn(), quietMs);
  });
  try {
    await edit();
    await done;
  } finally {
    sub.dispose();
    clearTimeout(hardTimer);
    if (quietTimer) clearTimeout(quietTimer);
  }
}

/** Snapshot a document so any change can be undone exactly. */
function readDisk(uri: vscode.Uri): string | undefined {
  try {
    return require('fs').readFileSync(uri.fsPath, 'utf8');
  } catch {
    return undefined;
  }
}

/**
 * Snapshot a document so any change can be undone exactly.
 * The returned function restores the text. With userFacing=true (the person pressed Undo) and the
 * original matching the file on disk, it reverts the file from disk instead, which also clears the
 * "unsaved" dot, so it is obvious the change is gone. It throws if the text could not be restored.
 */
export function snapshot(doc: vscode.TextDocument): (userFacing?: boolean) => Promise<void> {
  const original = doc.getText();
  const uri = doc.uri;
  const matchesDisk = readDisk(uri) === original;
  return async (userFacing = false) => {
    const current = await vscode.workspace.openTextDocument(uri);
    if (current.getText() === original && !(userFacing && current.isDirty && matchesDisk)) return;

    if (userFacing && matchesDisk) {
      await vscode.window.showTextDocument(current, { preview: false, preserveFocus: false });
      await editAndSettle(uri, () => vscode.commands.executeCommand('workbench.action.files.revert'));
    } else {
      const all = new vscode.Range(current.positionAt(0), current.positionAt(current.getText().length));
      const we = new vscode.WorkspaceEdit();
      we.replace(uri, all, original);
      let applied = false;
      await editAndSettle(uri, async () => {
        applied = await vscode.workspace.applyEdit(we);
      });
      if (!applied) throw new Error(`VS Code refused the edit to ${vscode.workspace.asRelativePath(uri)}`);
    }
    const after = await vscode.workspace.openTextDocument(uri);
    if (after.getText() !== original) {
      throw new Error(`could not restore ${vscode.workspace.asRelativePath(uri)}; use File: Revert File`);
    }
  };
}

export async function symbolRanges(uri: vscode.Uri): Promise<LineRange[]> {
  const syms = await vscode.commands.executeCommand<(vscode.DocumentSymbol | vscode.SymbolInformation)[]>(
    'vscode.executeDocumentSymbolProvider',
    uri,
  );
  const kinds = new Set([
    vscode.SymbolKind.Function,
    vscode.SymbolKind.Method,
    vscode.SymbolKind.Constructor,
    vscode.SymbolKind.Class,
    vscode.SymbolKind.Interface,
  ]);
  const out: LineRange[] = [];
  const walk = (list: (vscode.DocumentSymbol | vscode.SymbolInformation)[]) => {
    for (const s of list ?? []) {
      const range = 'range' in s ? s.range : s.location.range;
      if (kinds.has(s.kind)) out.push({ start: range.start.line, end: range.end.line });
      if ('children' in s && s.children) walk(s.children);
    }
  };
  walk(syms ?? []);
  return out;
}

const SKIP_PATH = /[\\/](node_modules|venv|\.venv|site-packages|typeshed|stdlib|\.vscode)[\\/]/;
const KEYWORDS = new Set(['from', 'import', 'def', 'return', 'class', 'self', 'None', 'True', 'False', 'and', 'or', 'not', 'in', 'is', 'if', 'else', 'for', 'while', 'with', 'as', 'const', 'let', 'var', 'function', 'export', 'new', 'this', 'await', 'async']);

/**
 * Deterministic context gathering: for the identifiers on the broken lines, ask VS Code where they
 * are defined. For every other project file that turns up (or that an import line points at), send
 * the outline of that file (one line per function/class) plus the full definitions that were hit.
 */
export async function relatedDefinitions(doc: vscode.TextDocument, lineNumbers: number[], maxLines = 80): Promise<string> {
  const hits = new Map<string, Set<number>>(); // file -> definition start lines
  const seenWords = new Set<string>();
  for (const ln of [...new Set(lineNumbers)].slice(0, 10)) {
    const text = doc.lineAt(ln).text;
    for (const m of text.matchAll(/[A-Za-z_][A-Za-z0-9_]*/g)) {
      const word = m[0];
      if (word.length < 3 || KEYWORDS.has(word) || seenWords.has(word)) continue;
      seenWords.add(word);
      let defs: (vscode.Location | vscode.LocationLink)[] = [];
      const pos = new vscode.Position(ln, m.index! + 1);
      // Where the name is defined, and where its TYPE is defined (so `member.display_name()` brings in class Member).
      for (const cmd of ['vscode.executeDefinitionProvider', 'vscode.executeTypeDefinitionProvider']) {
        try {
          defs.push(...((await vscode.commands.executeCommand<(vscode.Location | vscode.LocationLink)[]>(cmd, doc.uri, pos)) ?? []));
        } catch {
          /* provider not available for this language */
        }
      }
      for (const d of defs) {
        const uri = 'targetUri' in d ? d.targetUri : d.uri;
        const range = 'targetRange' in d ? d.targetRange : d.range;
        if (uri.toString() === doc.uri.toString() || SKIP_PATH.test(uri.fsPath) || uri.scheme !== 'file') continue;
        if (!hits.has(uri.fsPath)) hits.set(uri.fsPath, new Set());
        // Module-level hits (line 0, e.g. the module name in an import) still pull in the outline.
        if (range.start.line > 0) hits.get(uri.fsPath)!.add(range.start.line);
      }
    }
  }
  if (!hits.size) return '';

  const parts: string[] = [];
  let budget = maxLines;
  for (const [file, starts] of hits) {
    if (budget <= 0) break;
    const other = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
    const syms =
      (await vscode.commands.executeCommand<vscode.DocumentSymbol[]>('vscode.executeDocumentSymbolProvider', other.uri)) ?? [];
    const top = syms.filter((s) => 'range' in s);
    const outline = top
      .filter((s) => [vscode.SymbolKind.Function, vscode.SymbolKind.Class, vscode.SymbolKind.Method, vscode.SymbolKind.Constant, vscode.SymbolKind.Variable].includes(s.kind))
      .map((s) => other.lineAt(s.range.start.line).text.trim())
      .slice(0, 30);
    const bodies: string[] = [];
    for (const start of starts) {
      const sym = top.find((s) => s.range.start.line <= start && s.range.end.line >= start);
      if (!sym) continue;
      const len = sym.range.end.line - sym.range.start.line + 1;
      if (len > 40 || len > budget) continue;
      bodies.push(other.getText(new vscode.Range(sym.range.start.line, 0, sym.range.end.line, other.lineAt(sym.range.end.line).text.length)));
      budget -= len;
    }
    budget -= outline.length;
    const name = vscode.workspace.asRelativePath(other.uri);
    parts.push(
      `File ${name}, everything it defines:\n\`\`\`${other.languageId}\n${outline.join('\n')}\n\`\`\`` +
        (bodies.length ? `\nDefinitions used on the broken lines:\n\`\`\`${other.languageId}\n${bodies.join('\n\n')}\n\`\`\`` : ''),
    );
  }
  return parts.join('\n\n');
}

/** Name of the innermost function, method or class containing a line, e.g. "card" or "Limiter.allow". */
export async function enclosingSymbolName(uri: vscode.Uri, line: number): Promise<string | undefined> {
  const syms = (await vscode.commands.executeCommand<vscode.DocumentSymbol[]>('vscode.executeDocumentSymbolProvider', uri)) ?? [];
  const kinds = new Set([vscode.SymbolKind.Function, vscode.SymbolKind.Method, vscode.SymbolKind.Class, vscode.SymbolKind.Constructor]);
  let best: string[] = [];
  const walk = (list: vscode.DocumentSymbol[], trail: string[]) => {
    for (const s of list) {
      if (!('range' in s) || s.range.start.line > line || s.range.end.line < line) continue;
      const next = kinds.has(s.kind) ? [...trail, s.name] : trail;
      if (next.length > best.length) best = next;
      walk(s.children ?? [], next);
    }
  };
  walk(syms, []);
  return best.length ? best.slice(-2).join('.') : undefined;
}

export async function referenceCount(uri: vscode.Uri, pos: vscode.Position): Promise<number> {
  try {
    const refs = await vscode.commands.executeCommand<vscode.Location[]>('vscode.executeReferenceProvider', uri, pos);
    return (refs ?? []).filter((r) => r.uri.toString() !== uri.toString()).length;
  } catch {
    return 0;
  }
}

export function linesRange(doc: vscode.TextDocument, r: LineRange): vscode.Range {
  return new vscode.Range(r.start, 0, r.end, doc.lineAt(r.end).text.length);
}

/** Code actions from VS Code and installed linters that fix this diagnostic, minus our own and other AI tools. */
export async function builtinQuickFixes(uri: vscode.Uri, diag: vscode.Diagnostic): Promise<vscode.CodeAction[]> {
  const actions =
    (await vscode.commands.executeCommand<vscode.CodeAction[]>(
      'vscode.executeCodeActionProvider',
      uri,
      diag.range,
      vscode.CodeActionKind.QuickFix.value,
    )) ?? [];
  const isAi = (a: vscode.CodeAction) =>
    a.command?.command?.startsWith('verityLadder.') ||
    /copilot|\bai\b|chat|explain/i.test(a.title) ||
    /copilot|chat|inlineChat/i.test(a.command?.command ?? '');
  // Only real fixes: an action that edits the code. Skip ones that only run a command (they can open
  // prompts and hang) and ones that silence the error instead of fixing it.
  const suppress = /ignore|disable|suppress|noqa|type:\s*ignore|ts-expect-error|ts-nocheck|baseline|add to dictionary/i;
  const relevant = actions.filter(
    (a) =>
      !isAi(a) &&
      !!a.edit &&
      !suppress.test(a.title) &&
      (!a.diagnostics || a.diagnostics.length === 0 || a.diagnostics.some((d) => diagKey(d) === diagKey(diag))),
  );
  return relevant.sort((a, b) => Number(!!b.isPreferred) - Number(!!a.isPreferred));
}

/** Apply only the edit. Follow-up commands are skipped because some wait for user input. */
export async function applyCodeAction(action: vscode.CodeAction): Promise<void> {
  if (action.edit) await vscode.workspace.applyEdit(action.edit);
}
