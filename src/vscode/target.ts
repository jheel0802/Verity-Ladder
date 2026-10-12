import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { LadderConfig, blocksResult, appendWithImports, extractCode, importHeader, importInsertLine, lineDiff, parseFileBlocks, safeRelativePath, splitImports, testCommandFor } from '../core';
import { diagCode, diagKey, editAndSettle, errorsOf } from './editor';

/** A new error that would not stop the code running, when tests decide (see blocksResult). */
export const isTypeOnly = (d: vscode.Diagnostic, languageId = 'python') => !blocksResult(diagCode(d), d.message, languageId, true);
import { TestPlan, planTests, pythonModulePath } from './tasks';
import { workspaceRoot } from './setup';

/** Where "Build feature" writes: one file (code is appended) or a package folder (models write whole files). */
export interface Target {
  kind: 'file' | 'folder';
  languageId: string;
  /** Short name for prompts and messages: feat_targets.py or notify/ */
  label: string;
  /** Path relative to the workspace, for the run log. */
  relPath: string;
  /** Folder the tests go in. */
  dir: string;
  /** Extension of code files, e.g. .py */
  ext: string;
  /** Base used to name the test file. */
  testBase: string;
  testPlan(config: LadderConfig): TestPlan | string;
  /** Save unsaved changes (the tests read from disk). */
  prepare(): Promise<void>;
  /** Files the extension itself writes there (the test file), left alone by snapshot and restore. */
  ignore(rel: string): void;
  snapshot(): Snapshot;
  restore(s: Snapshot): Promise<void>;
  /** What the models see of the current code. */
  promptText(): string;
  /** Apply a model's reply, save, and wait for the language server. Returns lines added. */
  apply(reply: string): Promise<{ added: number }>;
  errorKeys(): Set<string>;
  /** Errors that were not there before. With runnableOnly, type-only findings are left out. */
  newErrors(before: Set<string>, runnableOnly?: boolean): string[];
  /** Write a snapshot under `outDir` as `name` (a file, or a folder of files). Returns what was written. */
  saveSnapshot(s: Snapshot, outDir: string, name: string): string;
}

/** File text, or relative path -> text for a folder. */
export type Snapshot = string | Map<string, string>;

const MAX_FILE_LINES = 300;

/** Whole file when it is small, else the header plus the first line of every top-level definition. */
export function fileForPrompt(text: string): string {
  const lines = text.split('\n');
  if (lines.length <= MAX_FILE_LINES) return text;
  const head = importHeader(lines);
  const defs = lines.filter((l) => /^(async\s+)?(def|class|function|export)\s|^(const|let)\s+\w+\s*=/.test(l));
  return `${head}\n\n# ... (${lines.length} lines; only top-level definitions shown)\n${defs.join('\n')}\n`;
}

async function setDocText(doc: vscode.TextDocument, text: string) {
  if (doc.getText() === text) return;
  const we = new vscode.WorkspaceEdit();
  we.replace(doc.uri, new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length)), text);
  await editAndSettle(doc.uri, () => vscode.workspace.applyEdit(we));
  await doc.save();
  if (doc.getText() !== text) throw new Error(`could not restore ${vscode.workspace.asRelativePath(doc.uri)}; use File: Revert File`);
}

// ---------------------------------------------------------------- one file

export function fileTarget(doc: vscode.TextDocument): Target {
  const ext = path.extname(doc.fileName);
  return {
    kind: 'file',
    languageId: doc.languageId,
    label: path.basename(doc.fileName),
    relPath: vscode.workspace.asRelativePath(doc.uri),
    dir: path.dirname(doc.fileName),
    ext,
    testBase: path.basename(doc.fileName, ext),
    testPlan: (config) => planTests(doc, config),
    prepare: async () => {
      if (doc.isDirty) await doc.save();
    },
    ignore: () => undefined,
    snapshot: () => doc.getText(),
    restore: (s) => setDocText(doc, s as string),
    promptText: () => fileForPrompt(doc.getText()),
    apply: async (reply) => {
      const text = doc.getText();
      const { imports, body } = splitImports(extractCode(reply).replace(/\n$/, ''), text);
      if (!body.trim()) throw new Error('empty answer');
      // One edit: imports under the docstring and existing imports, code at the end. (Two inserts at the same spot,
      // as in a nearly empty file, would put the code above its imports.)
      const next = appendWithImports(text, imports, body);
      await setDocText(doc, next);
      return { added: lineDiff(text, doc.getText()).added };
    },
    errorKeys: () => new Set(errorsOf(doc.uri).map(diagKey)),
    newErrors: (before, runnableOnly) =>
      errorsOf(doc.uri)
        .filter((d) => !before.has(diagKey(d)) && !(runnableOnly && isTypeOnly(d, doc.languageId)))
        .map((d) => `line ${d.range.start.line + 1}: ${d.message}`),
    saveSnapshot: (s, outDir, name) => {
      fs.mkdirSync(outDir, { recursive: true });
      fs.writeFileSync(path.join(outDir, name + ext), s as string);
      return name + ext;
    },
  };
}

// ---------------------------------------------------------------- a package folder

const SKIP_DIRS = new Set(['__pycache__', 'node_modules', '.git', 'venv', '.venv', 'migrations']);

function walk(root: string, rel = ''): string[] {
  const out: string[] = [];
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name) && !e.name.startsWith('.')) out.push(...walk(root, r));
    } else if (/\.(py|js|mjs|cjs|ts|tsx|jsx|json|md|txt)$/.test(e.name)) out.push(r);
  }
  return out.sort();
}

/** Wait until the language server has gone quiet for these files (or the timeout passes). */
function settle(uris: vscode.Uri[], ms = vscode.workspace.getConfiguration('verityLadder').get<number>('diagnosticsTimeoutMs', 4000)): Promise<void> {
  const keys = new Set(uris.map((u) => u.toString()));
  return new Promise((resolve) => {
    let quiet: NodeJS.Timeout | undefined;
    const done = () => {
      sub.dispose();
      clearTimeout(hard);
      if (quiet) clearTimeout(quiet);
      resolve();
    };
    const hard = setTimeout(done, ms + 2000);
    const sub = vscode.languages.onDidChangeDiagnostics((e) => {
      if (!e.uris.some((u) => keys.has(u.toString()))) return;
      if (quiet) clearTimeout(quiet);
      quiet = setTimeout(done, 600);
    });
  });
}

export function folderTarget(folder: vscode.Uri): Target {
  const root = folder.fsPath;
  const ignored = new Set<string>();
  const files = () => walk(root).filter((r) => !ignored.has(r));
  const uriOf = (rel: string) => vscode.Uri.file(path.join(root, rel));
  const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

  /** Write a file and keep any open editor of it in step with the disk. */
  const writeFile = async (rel: string, text: string) => {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    const open = vscode.workspace.textDocuments.find((d) => d.uri.fsPath === full);
    if (open) await setDocText(open, text);
    else fs.writeFileSync(full, text);
  };
  const openAll = async (rels: string[]) => {
    const uris = rels.filter((r) => /\.(py|js|ts|jsx|tsx|mjs|cjs)$/.test(r)).map(uriOf);
    const wait = settle(uris);
    for (const u of uris) await vscode.workspace.openTextDocument(u); // language servers only check open files
    await wait;
  };

  return {
    kind: 'folder',
    languageId: 'python',
    label: `${path.basename(root)}/`,
    relPath: vscode.workspace.asRelativePath(folder),
    dir: root,
    ext: '.py',
    testBase: path.basename(root),
    testPlan: (config) => {
      if (!fs.existsSync(path.join(root, '__init__.py'))) {
        return `Folder mode builds a Python package: add an __init__.py to ${path.basename(root)}/ first (an empty one is fine).`;
      }
      return {
        testUri: vscode.Uri.file(path.join(root, `test_${path.basename(root)}_feature.py`)),
        importPath: pythonModulePath(path.join(root, '__init__.py')).replace(/\.__init__$/, ''),
        framework: 'pytest',
        command: testCommandFor(config, 'python') ?? 'python -m pytest ${file} -q',
        cwd: workspaceRoot() ?? root,
      };
    },
    prepare: async () => {
      for (const d of vscode.workspace.textDocuments) if (d.isDirty && d.uri.fsPath.startsWith(root + path.sep)) await d.save();
    },
    ignore: (rel) => ignored.add(rel),
    snapshot: () => new Map(files().map((r) => [r, read(r)])),
    restore: async (s) => {
      const snap = s as Map<string, string>;
      for (const r of files()) {
        if (snap.has(r)) continue;
        fs.rmSync(path.join(root, r), { force: true });
        // Remove folders that are now empty (created by a model).
        let d = path.dirname(path.join(root, r));
        while (d.startsWith(root + path.sep) && fs.existsSync(d) && !fs.readdirSync(d).filter((n) => n !== '__pycache__').length) {
          fs.rmSync(d, { recursive: true, force: true });
          d = path.dirname(d);
        }
      }
      for (const [r, text] of snap) {
        const now = fs.existsSync(path.join(root, r)) ? read(r) : undefined;
        if (now !== text) await writeFile(r, text);
      }
    },
    promptText: () => {
      const fs_ = files();
      if (!fs_.length) return '(the package is empty)';
      return fs_.map((r) => `### ${r}\n\`\`\`python\n${fileForPrompt(read(r))}\n\`\`\``).join('\n');
    },
    apply: async (reply) => {
      const blocks = parseFileBlocks(reply).filter((b) => !ignored.has(b.path));
      if (!blocks.length) throw new Error('the answer had no file blocks (expected "### name.py" before each code block)');
      let added = 0;
      for (const b of blocks) {
        const rel = safeRelativePath(b.path);
        if (!rel) continue;
        const before = fs.existsSync(path.join(root, rel)) ? read(rel) : '';
        await writeFile(rel, b.code);
        added += lineDiff(before, b.code).added;
      }
      await openAll(blocks.map((b) => b.path));
      return { added };
    },
    errorKeys: () => new Set(files().flatMap((r) => errorsOf(uriOf(r)).map((d) => `${r}|${diagKey(d)}`))),
    newErrors: (before, runnableOnly) =>
      files().flatMap((r) =>
        errorsOf(uriOf(r))
          .filter((d) => !before.has(`${r}|${diagKey(d)}`) && !(runnableOnly && isTypeOnly(d)))
          .map((d) => `${r} line ${d.range.start.line + 1}: ${d.message}`),
      ),
    saveSnapshot: (s, outDir, name) => {
      const dest = path.join(outDir, name);
      for (const [r, text] of s as Map<string, string>) {
        fs.mkdirSync(path.dirname(path.join(dest, r)), { recursive: true });
        fs.writeFileSync(path.join(dest, r), text);
      }
      return name + '/';
    },
  };
}
