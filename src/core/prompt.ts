import { AttemptRecord, CompletionRequest } from './types';

const SYSTEM =
  'You are a precise coding assistant inside an editor. ' +
  'If the task cannot be done by editing this code (a package must be installed, a file or module is missing, ' +
  'or a value only a person can decide), reply with exactly one line: UNFIXABLE: <short reason>. ' +
  'Never hide an error with ignore comments, try/except around imports, dynamic imports or casts to any. ' +
  'Otherwise reply with exactly one fenced code block and nothing else: no explanation, no extra blocks. ' +
  'Keep the original indentation, style and names unless the task requires changing them.';

function failureNotes(failures: AttemptRecord[]): string {
  const failed = failures.filter((f) => f.produced && !f.ok);
  const claims = failures.filter((f) => f.detail.startsWith('said it cannot be fixed in code'));
  let out = '';
  if (failed.length) {
    out += '\n\nEarlier attempts failed the automatic check. Do not repeat them:\n' + failed.map((f) => `- ${f.tier}: ${f.detail}`).join('\n');
  }
  if (claims.length) {
    out +=
      '\n\nA smaller model ' +
      claims.map((c) => `(${c.tier}) ${c.detail}`).join('; ') +
      '. It may simply have been stuck. Check whether that is really true: fix it if a code edit can, otherwise reply UNFIXABLE with your own reason.';
  }
  return out;
}

function historyBlock(history?: string): string {
  return history ? `\nEarlier work on this file in this project (from the project history):\n${history}\n` : '';
}

/** A model's way of saying no code edit can fix this. Returns the reason, or undefined. */
export function unfixableReply(reply: string): string | undefined {
  const m = reply.trim().match(/^UNFIXABLE:\s*(.+)$/im);
  return m && !reply.includes('```') ? m[1].trim().slice(0, 200) : undefined;
}

function header(languageId: string, fileName: string, imports: string): string {
  return `Language: ${languageId}\nFile: ${fileName}\n` + (imports ? `\nFile header (read-only context):\n\`\`\`${languageId}\n${imports}\n\`\`\`\n` : '');
}

export interface FixInput {
  languageId: string;
  fileName: string;
  imports: string;
  snippet: string;
  startLine: number;
  errors: { line: number; message: string; code?: string }[];
  failures: AttemptRecord[];
  /** Definitions from other files that the broken lines refer to (found with Go to Definition). */
  related?: string;
  history?: string;
}

export function fixPrompt(i: FixInput): CompletionRequest {
  const errs = i.errors.map((e) => `- line ${e.line}${e.code ? ` [${e.code}]` : ''}: ${e.message}`).join('\n');
  return {
    system: SYSTEM,
    user:
      header(i.languageId, i.fileName, i.imports) +
      historyBlock(i.history) +
      `\nThe snippet below starts at line ${i.startLine}. Fix these errors:\n${errs}\n\n` +
      (i.related ? `\nRelated code from other files (read-only, use these exact names and signatures):\n${i.related}\n` : '') +
      `Snippet:\n\`\`\`${i.languageId}\n${i.snippet}\n\`\`\`\n\n` +
      'Return the full corrected snippet (the same lines, fixed). Do not return the file header.' +
      failureNotes(i.failures),
  };
}

export interface FunctionInput {
  languageId: string;
  fileName: string;
  imports: string;
  /** Selected stub, signature or comment describing the function. May be empty. */
  selection: string;
  instruction: string;
  surrounding: string;
  failures: AttemptRecord[];
  history?: string;
}

export function functionPrompt(i: FunctionInput): CompletionRequest {
  return {
    system: SYSTEM,
    user:
      header(i.languageId, i.fileName, i.imports) +
      historyBlock(i.history) +
      (i.surrounding ? `\nNearby code (read-only context):\n\`\`\`${i.languageId}\n${i.surrounding}\n\`\`\`\n` : '') +
      `\nTask: ${i.instruction || 'Implement the selected function.'}\n` +
      (i.selection ? `\nSelected code to replace:\n\`\`\`${i.languageId}\n${i.selection}\n\`\`\`\n` : '') +
      '\nReturn only the complete function (or the code that replaces the selection). ' +
      'If it needs a new import, put the import line first inside the same code block.' +
      failureNotes(i.failures),
  };
}

export interface TestsInput {
  languageId: string;
  sourceFileName: string;
  testFileName: string;
  /** Import path from the test file to the source file, e.g. "./math" or "math". */
  importPath: string;
  framework: string;
  code: string;
  instruction: string;
  failures: AttemptRecord[];
  history?: string;
  /** A test file that passed but missed some deliberate bugs: keep its tests and add ones that catch them. */
  previousTests?: { text: string; missed: string };
}

export function testsPrompt(i: TestsInput): CompletionRequest {
  return {
    system: SYSTEM,
    user:
      `Language: ${i.languageId}\nTest framework: ${i.framework}\n` +
      `Write a complete test file named ${i.testFileName} for this code from ${i.sourceFileName} ` +
      `(import it from "${i.importPath}"${i.languageId === 'python' ? ', the full dotted module path, not a relative import' : ''}).\n` +
      (i.instruction ? `Extra request: ${i.instruction}\n` : '') +
      historyBlock(i.history) +
      `\nCode under test:\n\`\`\`${i.languageId}\n${i.code}\n\`\`\`\n\n` +
      'Cover normal cases and edge cases. The tests must pass against the code as written. Return the whole test file.' +
      (i.previousTests
        ? `\n\nThis earlier test file passes, but when small bugs were put into the code on purpose, it did not notice these: ${i.previousTests.missed}. ` +
          'Keep its tests and add assertions that would fail on each of those changes (check exact boundaries and exact values, not just types). ' +
          'If a change truly makes no difference to behaviour, skip it.\n' +
          `\`\`\`${i.languageId}\n${i.previousTests.text}\n\`\`\``
        : failureNotes(i.failures)),
  };
}

/** Pull the code out of a model reply: the first fenced block, else the whole reply. */
export function extractCode(reply: string): string {
  const m = reply.match(/```[^\n`]*\n([\s\S]*?)```/);
  // An answer cut off mid-block has an opening fence and no closing one: drop the fence line.
  const open = !m && reply.match(/```[^\n`]*\n([\s\S]*)$/);
  const code = m ? m[1] : open ? open[1] : reply;
  return code.replace(/\s+$/, '') + (code.endsWith('\n') ? '\n' : '');
}

/** Rough token estimate (about 4 characters per token). Good enough for routing and for the savings counter. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

// ---------------------------------------------------------------- features (manager + workers)

export interface FeatureContext {
  languageId: string;
  fileName: string;
  /** Import path of the file from the tests, e.g. blog.triage_lab.f_targets or ./slug. */
  importPath: string;
  framework: string;
  testFileName: string;
  /** The file as it is now (or an outline of it when large). */
  fileText: string;
  description: string;
  /** 'folder': the feature is a package of several files; models reply with one block per file. */
  layout?: 'file' | 'folder';
  /** The project's own tests for this feature, shown to every approach. */
  knownTests?: string;
  knownTestsName?: string;
}

const MANAGER_SYSTEM =
  'You are the lead engineer. You design and specify; other, cheaper models write the implementation. ' +
  'Be exact about names, signatures and behaviour, because the implementers only see what you write.';

/** The manager writes a short plan and the tests that define "done". It does not write the implementation. */
export function managerPrompt(c: FeatureContext): CompletionRequest {
  return {
    system: MANAGER_SYSTEM,
    user:
      `Language: ${c.languageId}\n${where(c)}\nTest framework: ${c.framework}\n` +
      current(c) +
      `\nFeature to build: ${c.description}\n\n` +
      'Reply with exactly two fenced code blocks and nothing else:\n' +
      (c.layout === 'folder'
        ? '1. A block tagged `plan`: each file to create (path relative to the package), and in it each function or class with its exact signature, one line on what it does, and its edge cases. Say which file imports which. At most 40 lines.\n'
        : '1. A block tagged `plan`: each new function or class with its exact signature, one line on what it does, and its edge cases. At most 25 lines.\n') +
      `2. A \`${c.languageId}\` block: the complete test file ${c.testFileName}. Import the new names from "${c.importPath}"` +
      (c.languageId === 'python' ? ' (the full dotted module path)' : '') +
      '. Test every behaviour and edge case in the plan. Tests must be deterministic: no network, no real sleeping longer than 0.2 s, ' +
      'and if time matters, patch the clock (for example monkeypatch the time function the code uses, and say in the plan which one it must use).\n' +
      'Do not write the implementation.',
  };
}

/**
 * Plan + key tests: the plan, and only a handful of tests aimed at the parts a cheaper model is most likely to get wrong.
 * Much cheaper than a full test suite, but still gives the workers something to check against.
 */
export function keyTestsPrompt(c: FeatureContext, maxTests = 6): CompletionRequest {
  return {
    system: MANAGER_SYSTEM,
    user:
      `Language: ${c.languageId}\n${where(c)}\nTest framework: ${c.framework}\n` +
      current(c) +
      `\nFeature to build: ${c.description}\n\n` +
      'Reply with exactly two fenced code blocks and nothing else:\n' +
      `1. A block tagged \`plan\`: each new ${c.layout === 'folder' ? 'file, and in it each ' : ''}function or class with its exact signature, one line on what it does, and its edge cases. ` +
      'Spell out any exact wording the code must produce (error messages, output formats). ' +
      `At most ${c.layout === 'folder' ? 40 : 25} lines.\n` +
      `2. A \`${c.languageId}\` block: the test file ${c.testFileName} with AT MOST ${maxTests} test functions. ` +
      'Do not test simple or obvious cases. Test only the behaviour a weaker model is most likely to get wrong: tricky boundaries, ' +
      'off-by-one cases, the hard algorithm, ordering, and exact error wording. Keep each test short. ' +
      `Import the new names from "${c.importPath}"` +
      (c.languageId === 'python' ? ' (the full dotted module path)' : '') +
      '. Tests must be deterministic: no network, no real sleeping; patch the clock if time matters.\n' +
      'Do not write the implementation.',
  };
}

/** Plan only: the manager writes names, signatures and rules, but no tests. */
export function planOnlyPrompt(c: FeatureContext): CompletionRequest {
  return {
    system: MANAGER_SYSTEM,
    user:
      `Language: ${c.languageId}\n${where(c)}\n` +
      current(c) +
      knownBlock(c) +
      `\nFeature to build: ${c.description}\n\n` +
      'Reply with exactly one fenced code block tagged `plan` and nothing else: ' +
      (c.layout === 'folder' ? 'each file to create (path relative to the package), which file imports which, and in each file ' : '') +
      'each new function or class with its exact signature, one line on what it does, and its edge cases (error cases, empty input, limits). ' +
      `At most ${c.layout === 'folder' ? 40 : 25} lines. Do not write code or tests.`,
  };
}

/** The plan block from a plan-only reply (or the first block, or the whole reply). */
export function parsePlanReply(reply: string): string {
  const blocks = codeBlocks(reply);
  const plan = blocks.find((b) => b.lang === 'plan') ?? blocks[0];
  return (plan ? plan.code : reply).trim();
}

export interface ManagerReply {
  plan: string;
  tests: string;
}

/** All fenced blocks in a reply, with their language tag. */
export function codeBlocks(reply: string): { lang: string; code: string }[] {
  const out: { lang: string; code: string }[] = [];
  const re = /```([^\n`]*)\n([\s\S]*?)```/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(reply))) out.push({ lang: m[1].trim().toLowerCase(), code: m[2].replace(/\s+$/, '') + '\n' });
  return out;
}

export function parseManagerReply(reply: string): ManagerReply | undefined {
  const blocks = codeBlocks(reply);
  if (blocks.length < 2) return undefined;
  const planIdx = Math.max(0, blocks.findIndex((b) => b.lang === 'plan' || b.lang === 'text' || b.lang === 'md' || b.lang === 'markdown'));
  const plan = blocks[planIdx];
  const tests = blocks.find((b, i) => i !== planIdx);
  if (!tests || !tests.code.trim()) return undefined;
  return { plan: plan.code.trim(), tests: tests.code };
}

function where(c: FeatureContext): string {
  return c.layout === 'folder' ? `Package the feature goes into: ${c.fileName} (import path ${c.importPath})` : `File the feature goes into: ${c.fileName}`;
}

function current(c: FeatureContext): string {
  return c.layout === 'folder'
    ? `\nFiles in the package now (read-only):\n${c.fileText}\n`
    : `\nCurrent file (read-only):\n\`\`\`${c.languageId}\n${c.fileText}\n\`\`\`\n`;
}

function knownBlock(c: FeatureContext): string {
  return c.knownTests
    ? `\nThe project's tests for this feature (${c.knownTestsName ?? 'tests'}). The code must pass them; use the names and interface they use:\n\`\`\`${c.languageId}\n${c.knownTests}\`\`\`\n`
    : '';
}

function featureFile(c: FeatureContext): string {
  if (c.layout === 'folder') return `Language: ${c.languageId}\n${where(c)}\n${current(c)}${knownBlock(c)}`;
  return `Language: ${c.languageId}\nFile: ${c.fileName}\n\nCurrent file (read-only; your code is added at the end of it):\n\`\`\`${c.languageId}\n${c.fileText}\n\`\`\`\n${knownBlock(c)}`;
}

const IMPLEMENT_RULES =
  '\nReturn one code block with only the NEW code to add at the end of the file: new imports first, then the new functions or classes. ' +
  'Do not repeat code that is already in the file.';

const FOLDER_RULES =
  '\nReply with one fenced code block per file and nothing else. Put the file path, relative to the package, on its own line just before each block, like:\n' +
  '### channels.py\n```python\n...\n```\n' +
  'Each block is the COMPLETE content of that file (it replaces the file). Include __init__.py exporting the public names. ' +
  'Use relative imports between files of the package (from .channels import Channel). Do not write tests.';

const FOLDER_SYSTEM =
  'You are a precise coding assistant inside an editor. Never hide an error with ignore comments, try/except around imports, dynamic imports or casts to any. ' +
  'Reply only with the fenced file blocks you are asked for: no explanation.';

const rules = (c: FeatureContext) => (c.layout === 'folder' ? FOLDER_RULES : IMPLEMENT_RULES);
const system = (c: FeatureContext) => (c.layout === 'folder' ? FOLDER_SYSTEM : SYSTEM);

/** A worker implements the manager's plan; the manager's tests decide whether it is done. */
export function workerFeaturePrompt(c: FeatureContext & { plan: string; tests?: string; failures: AttemptRecord[]; testOutput?: string }): CompletionRequest {
  return {
    system: system(c),
    user:
      featureFile(c) +
      `\nFeature: ${c.description}\n` +
      `\nPlan from the lead engineer (follow names and signatures exactly):\n\`\`\`\n${c.plan}\n\`\`\`\n` +
      (c.tests ? `\nThese tests (${c.testFileName}) must pass:\n\`\`\`${c.languageId}\n${c.tests}\`\`\`\n` : '') +
      rules(c) +
      failureNotes(c.failures) +
      (c.testOutput ? `\n\nTest output from the last attempt:\n\`\`\`\n${c.testOutput}\n\`\`\`` : ''),
  };
}

/** No manager: a tier writes the feature from the description alone (the "cheapest first" approach). */
export function soloFeaturePrompt(c: FeatureContext & { failures: AttemptRecord[]; testOutput?: string }): CompletionRequest {
  return {
    system: system(c),
    user:
      featureFile(c) +
      `\nFeature to build: ${c.description}\n` +
      rules(c) +
      failureNotes(c.failures) +
      (c.testOutput ? `\n\nTest output from the last attempt:\n\`\`\`\n${c.testOutput}\n\`\`\`` : ''),
  };
}

export interface FileBlock {
  path: string;
  code: string;
}

/** A path a model may write: relative, inside the package, no "..", a normal source file name. */
export function safeRelativePath(p: string): string | undefined {
  const clean = p.trim().replace(/^[`*'"]+|[`*'":]+$/g, '').replace(/\\/g, '/').replace(/^\.\//, '');
  if (!clean || clean.startsWith('/') || /^[a-zA-Z]:/.test(clean) || clean.split('/').some((s) => s === '..' || s === '' || s.startsWith('.'))) return undefined;
  if (!/^[\w\-/]+\.(py|js|mjs|cjs|ts|tsx|jsx|json|md|txt)$/.test(clean)) return undefined;
  return clean;
}

/**
 * Split a multi-file reply into files. The path may be on a line before the block (### path, **path**, File: path),
 * in the fence info (```python path=a.py, ```python:a.py, ```a.py), or in a first-line comment (# a.py, // a.py).
 */
export function parseFileBlocks(reply: string): FileBlock[] {
  const out = new Map<string, string>();
  const re = /```([^\n`]*)\n([\s\S]*?)```/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(reply))) {
    const info = m[1].trim();
    let code = m[2];
    let p: string | undefined;
    const inInfo = info.match(/(?:path=|file=|:|\s)([\w\-./]+\.\w+)\s*$/) ?? info.match(/^([\w\-./]+\.\w+)$/);
    if (inInfo) p = safeRelativePath(inInfo[1]);
    if (!p) {
      const before = reply.slice(0, m.index).trimEnd().split('\n').pop() ?? '';
      const h = before.match(/^\s*(?:#{1,6}\s*|\*\*|File:\s*|Path:\s*|`)?\s*([\w\-./]+\.\w+)/i);
      if (h) p = safeRelativePath(h[1]);
    }
    if (!p) {
      const first = code.split('\n')[0];
      const c = first.match(/^\s*(?:#|\/\/)\s*(?:file:|path:)?\s*([\w\-./]+\.\w+)\s*$/i);
      if (c && (p = safeRelativePath(c[1]))) code = code.split('\n').slice(1).join('\n');
    }
    if (p) out.set(p, code.replace(/\s+$/, '') + '\n');
  }
  return [...out].map(([path, code]) => ({ path, code }));
}

/**
 * Cheapest first + self-tests: a free model writes the feature AND its own small test file. The extension runs
 * those tests; failures and hangs go back to it. Catches crashes, hangs and forgotten requirements for free,
 * though not misunderstandings the model shares with its own tests.
 */
export function selfTestFeaturePrompt(c: FeatureContext & { failures: AttemptRecord[]; testOutput?: string; selfTestName: string }): CompletionRequest {
  const testRule =
    `\nAlso write a test file named ${c.selfTestName} with at most 8 short ${c.framework} tests that check each requirement in the feature description, ` +
    `especially the tricky ones (every syntax form listed, boundaries, error cases). Import from "${c.importPath}"` +
    (c.languageId === 'python' ? ' (the full dotted module path)' : '') +
    '. Tests must be deterministic and fast.';
  const format =
    c.layout === 'folder'
      ? `\nPut the test file in its own block headed "### ${c.selfTestName}".`
      : `\nReply with exactly two fenced code blocks: first the new code to add to the file, then the test file ${c.selfTestName}.`;
  const retry = c.testOutput
    ? `\n\nYour last version failed its own tests. Output:\n\`\`\`\n${c.testOutput}\n\`\`\`\nFix the code. Change a test only if the test itself contradicts the feature description.`
    : '';
  return {
    system: c.layout === 'folder' ? system(c) : 'You are a precise coding assistant inside an editor. Never hide an error with ignore comments or try/except around imports. Reply only with the fenced code blocks asked for.',
    user: featureFile(c) + `\nFeature to build: ${c.description}\n` + (c.layout === 'folder' ? FOLDER_RULES.replace(' Do not write tests.', '') : IMPLEMENT_RULES) + testRule + format + failureNotes(c.failures) + retry,
  };
}

/** Separate the self-test file from the code in a self-test reply. Returns the reply without it, and the tests. */
export function splitSelfTests(reply: string, layout: 'file' | 'folder' | undefined, selfTestName: string): { code: string; tests?: string } {
  if (layout === 'folder') {
    const blocks = parseFileBlocks(reply);
    const t = blocks.find((b) => b.path === selfTestName) ?? blocks.find((b) => /(^|\/)test_[^/]*\.py$/.test(b.path));
    if (!t) return { code: reply };
    const rest = blocks.filter((b) => b !== t).map((b) => `### ${b.path}\n\`\`\`python\n${b.code}\`\`\``).join('\n');
    return { code: rest, tests: t.code };
  }
  const blocks = codeBlocks(reply);
  if (blocks.length < 2) return { code: reply };
  const testIdx = blocks.findIndex((b, i) => i > 0 && /\bdef test_|\b(it|test)\s*\(/.test(b.code));
  const ti = testIdx > 0 ? testIdx : 1;
  const codeIdx = blocks.findIndex((_, i) => i !== ti);
  return { code: '```\n' + blocks[codeIdx].code + '```', tests: blocks[ti].code };
}

// ---------------------------------------------------------------- docs (README and other text: no tests, the person reviews)

export interface DocsInput {
  /** Path of the doc in the project, e.g. README.md or docs/setup.md. */
  fileName: string;
  /** The doc as it is now ('' for a new file). */
  existing: string;
  /** Folders and files in the project (trimmed). */
  outline: string;
  /** Short excerpts of files that say what the project is: package.json, pyproject.toml, requirements, setup scripts. */
  manifests: { name: string; text: string }[];
  /** What the person asked for; empty means a standard README. */
  description: string;
  failures?: AttemptRecord[];
}

export function docsPrompt(i: DocsInput): CompletionRequest {
  return {
    system:
      'You write clear, accurate project documentation in Markdown. Only state what the project files show; ' +
      'where something is unknown (a URL, a license, a deploy step), leave a short TODO instead of inventing it.',
    user:
      `${i.existing.trim() ? `Update ${i.fileName}.` : `Write ${i.fileName} for this project.`}\n` +
      (i.description.trim() ? `What it should cover: ${i.description.trim()}\n` : 'Cover what the project is, how to set it up and run it, how to run its tests, and how it is laid out.\n') +
      `\nProject layout:\n\`\`\`\n${i.outline}\n\`\`\`\n` +
      i.manifests.map((m) => `\n${m.name}:\n\`\`\`\n${m.text}\n\`\`\`\n`).join('') +
      (i.existing.trim() ? `\nThe current ${i.fileName} (keep what is still right):\n~~~~\n${i.existing}\n~~~~\n` : '') +
      `\nReply with the complete new ${i.fileName} only, as plain Markdown, with no fence around the whole answer and no comments before or after it.` +
      failureNotes(i.failures ?? []),
  };
}

/** The doc text from a reply: drops a fence wrapped around the whole answer, keeps fences inside it. */
export function docFromReply(reply: string): string {
  const t = reply.trim();
  const m = t.match(/^(```|~~~~?)[\w-]*\n([\s\S]*)\n\1\s*$/);
  return (m ? m[2] : t).replace(/\s+$/, '') + '\n';
}

/** A short tree of the project's paths: folders first, at most `maxLines` lines. */
export function projectOutline(paths: string[], maxLines = 120): string {
  const sorted = [...paths].sort();
  const lines: string[] = [];
  const shown = new Set<string>();
  for (const p of sorted) {
    const parts = p.split('/');
    for (let d = 1; d < parts.length; d++) {
      const dir = parts.slice(0, d).join('/') + '/';
      if (!shown.has(dir)) {
        shown.add(dir);
        lines.push('  '.repeat(d - 1) + parts[d - 1] + '/');
      }
    }
    if (parts.length <= 3) lines.push('  '.repeat(parts.length - 1) + parts[parts.length - 1]);
  }
  return lines.length > maxLines ? lines.slice(0, maxLines).join('\n') + `\n... (${lines.length - maxLines} more lines)` : lines.join('\n');
}
