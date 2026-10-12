import * as vscode from 'vscode';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFile } from 'child_process';
import { DocExample, ExampleResult } from '../core';
import { workspaceRoot } from './setup';

// Runs docstring examples against code a model wrote. No AI: the extension runs the calls and compares values.

const PY_RUNNER = `
import json, sys
p = json.load(open(sys.argv[1]))
for d in p["paths"]:
    if d not in sys.path:
        sys.path.insert(0, d)
ns, err = None, ""
for src in p["sources"]:
    g = {"__name__": "__verity_examples__", "__file__": p["file"]}
    try:
        exec(compile(src, p["file"], "exec"), g)
        ns = g
        break
    except BaseException as e:
        err = "%s: %s" % (type(e).__name__, e)
if ns is None:
    print(json.dumps({"load_error": err[:300]}))
    sys.exit(0)
out = []
for ex in p["examples"]:
    try:
        exp = eval(ex["expected"], ns)
    except BaseException as e:
        out.append({"ok": False, "got": "(could not read the expected value: %s)" % e, "bad_example": True})
        continue
    try:
        got = eval(ex["call"], ns)
        out.append({"ok": got == exp, "got": repr(got)[:200]})
    except BaseException as e:
        out.append({"ok": False, "got": ("raised %s: %s" % (type(e).__name__, e))[:200]})
print(json.dumps({"results": out}))
`;

const JS_RUNNER = `
const fs = require('fs'), vm = require('vm'), util = require('util');
const p = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const src = p.code.replace(/^\\s*import\\s.*$/gm, '').replace(/^(\\s*)export\\s+(default\\s+)?/gm, '$1');
const ctx = vm.createContext({ console: { log() {}, warn() {}, error() {} } });
try { vm.runInContext(src, ctx, { timeout: 5000 }); }
catch (e) { console.log(JSON.stringify({ load_error: String(e).slice(0, 300) })); process.exit(0); }
const results = p.examples.map((ex) => {
  let exp;
  try { exp = vm.runInContext('(' + ex.expected + ')', ctx, { timeout: 2000 }); }
  catch (e) { return { ok: false, got: '(could not read the expected value: ' + e + ')', bad_example: true }; }
  try {
    const got = vm.runInContext(ex.call, ctx, { timeout: 5000 });
    return { ok: util.isDeepStrictEqual(got, exp), got: util.inspect(got).slice(0, 200) };
  } catch (e) { return { ok: false, got: ('raised ' + e).slice(0, 200) }; }
});
console.log(JSON.stringify({ results }));
`;

/** The Python the project uses: the interpreter setting, else a venv in the project, else python3. */
export function pythonFor(doc: vscode.TextDocument): string {
  const root = vscode.workspace.getWorkspaceFolder(doc.uri)?.uri.fsPath ?? workspaceRoot() ?? path.dirname(doc.fileName);
  let set = vscode.workspace.getConfiguration('python', doc.uri).get<string>('defaultInterpreterPath') ?? '';
  set = set.replace('${workspaceFolder}', root).replace(/^~(?=\/)/, os.homedir());
  if (set && set !== 'python' && !path.isAbsolute(set)) set = path.join(root, set);
  if (set && set !== 'python' && fs.existsSync(set)) return set;
  // Walk up from the file looking for a venv.
  let dir = path.dirname(doc.fileName);
  for (;;) {
    for (const v of ['venv', '.venv', 'env']) {
      const py = path.join(dir, v, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
      if (fs.existsSync(py)) return py;
    }
    const up = path.dirname(dir);
    if (dir === root || up === dir) break;
    dir = up;
  }
  return process.platform === 'win32' ? 'python' : 'python3';
}

/** Folder above the outermost package containing the file (where absolute imports of it start). */
function packageRoot(file: string): string {
  let dir = path.dirname(file);
  while (fs.existsSync(path.join(dir, '__init__.py'))) {
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return dir;
}

function dedent(code: string): string {
  const lines = code.split('\n');
  const ind = Math.min(...lines.filter((l) => l.trim()).map((l) => l.match(/^\s*/)![0].length));
  return Number.isFinite(ind) && ind > 0 ? lines.map((l) => l.slice(ind)).join('\n') : code;
}

export interface ExampleRun {
  /** False when the examples could not run at all (unsupported language, code would not load). */
  ran: boolean;
  results: ExampleResult[];
  /** Why they could not run. */
  note?: string;
}

/**
 * Run examples against the new code. `fileText` is the whole file after the edit; if it cannot be loaded
 * on its own (framework settings, relative imports), only the header imports plus the new code are loaded.
 */
export async function runExamples(doc: vscode.TextDocument, fileText: string, header: string, newCode: string, examples: DocExample[]): Promise<ExampleRun> {
  if (!examples.length) return { ran: false, results: [], note: 'no examples in the docstring' };
  const isPy = doc.languageId === 'python';
  const isJs = doc.languageId === 'javascript' && !/\.(jsx|tsx?)$/.test(doc.fileName);
  if (!isPy && !isJs) return { ran: false, results: [], note: `examples run for Python and plain JavaScript only (this is ${doc.languageId})` };

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'verity-ex-'));
  const payloadFile = path.join(dir, 'payload.json');
  const runner = path.join(dir, isPy ? 'run.py' : 'run.cjs');
  try {
    if (isPy) {
      const guardedHeader = header
        .split('\n')
        .filter((l) => /^\s*(import|from)\s/.test(l))
        .map((l) => `try:\n    ${l.trim()}\nexcept BaseException:\n    pass`)
        .join('\n');
      const minimal = `${guardedHeader}\n\n${dedent(newCode)}\n`;
      fs.writeFileSync(
        payloadFile,
        JSON.stringify({ sources: [fileText, minimal], examples, file: doc.fileName, paths: [path.dirname(doc.fileName), packageRoot(doc.fileName), workspaceRoot() ?? ''] }),
      );
    } else {
      fs.writeFileSync(payloadFile, JSON.stringify({ code: dedent(newCode), examples }));
    }
    fs.writeFileSync(runner, isPy ? PY_RUNNER : JS_RUNNER);
    const exe = isPy ? pythonFor(doc) : 'node';
    const out = await new Promise<string>((resolve, reject) => {
      execFile(exe, [runner, payloadFile], { cwd: path.dirname(doc.fileName), timeout: 20_000, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
        if (err && (err as any).killed) return reject(new Error('the examples took longer than 20 s (an infinite loop?)'));
        if (err && !stdout.trim()) return reject(new Error(`could not run ${path.basename(exe)}: ${(stderr || err.message).trim().split('\n').pop()}`));
        resolve(stdout);
      });
    });
    const last = out.trim().split('\n').pop() ?? '';
    const parsed = JSON.parse(last) as { load_error?: string; results?: { ok: boolean; got: string; bad_example?: boolean }[] };
    if (parsed.load_error) return { ran: false, results: [], note: `the new code would not load: ${parsed.load_error}` };
    const results = (parsed.results ?? []).map((r, i) => ({ example: examples[i], ok: r.ok, got: r.got, bad: r.bad_example }));
    const usable = results.filter((r) => !r.bad);
    if (!usable.length) return { ran: false, results: [], note: 'the docstring examples could not be read as code' };
    return { ran: true, results: usable };
  } catch (e) {
    const msg = (e as Error).message;
    // A timeout is the code's fault (it hangs); anything else is the environment, so do not blame the model.
    if (msg.includes('longer than 20 s')) {
      return { ran: true, results: [{ example: examples[0], ok: false, got: 'did not finish within 20 s' }] };
    }
    return { ran: false, results: [], note: msg };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
