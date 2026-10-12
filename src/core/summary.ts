// Summaries without AI: plain sentences filled in from facts the extension already has.
import { RequestType } from './types';

/** What a diagnostic is about, in plain words, from its code and message. */
export function categorize(code: string, message: string): string {
  const c = code.toLowerCase();
  const m = message.toLowerCase();
  const byCode: Record<string, string> = {
    reportundefinedvariable: 'unknown name',
    reportattributeaccessissue: 'unknown attribute',
    reportcallissue: 'wrong call',
    reportargumenttype: 'wrong argument type',
    reportreturntype: 'wrong return type',
    reportoperatorissue: 'type mismatch',
    reportassignmenttype: 'type mismatch',
    reportindexissue: 'bad index',
    reportoptionalmemberaccess: 'possible None',
    reportoptionalsubscript: 'possible None',
    reportmissingimports: 'missing import',
    reportmissingmodulesource: 'missing import',
    reportattributeaccess: 'unknown attribute',
    '2304': 'unknown name',
    '2552': 'unknown name',
    '2339': 'unknown attribute',
    '2551': 'unknown attribute',
    '2554': 'wrong call',
    '2555': 'wrong call',
    '2345': 'wrong argument type',
    '2322': 'type mismatch',
    '2305': 'missing export',
    '2307': 'missing import',
    '1005': 'syntax error',
    '1128': 'syntax error',
    '1109': 'syntax error',
  };
  if (byCode[c]) return byCode[c];
  if (/expected|unexpected|invalid syntax|unindent|indent|unterminated|was not closed|unclosed/.test(m)) return 'syntax error';
  if (/is not defined|cannot find name/.test(m)) return 'unknown name';
  if (/could not be resolved|cannot find module/.test(m)) return 'missing import';
  return message.split(/\s+/).slice(0, 5).join(' ');
}

/** Lines added and removed between two texts (classic longest-common-subsequence over lines). */
export function lineDiff(before: string, after: string): { added: number; removed: number } {
  const a = before.split('\n');
  const b = after.split('\n');
  if (a.length * b.length > 400_000) {
    // Too big to compare cheaply; fall back to the net change.
    return { added: Math.max(0, b.length - a.length), removed: Math.max(0, a.length - b.length) };
  }
  const dp: number[][] = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const common = dp[0][0];
  return { added: b.length - common, removed: a.length - common };
}

const HIDING_TRICKS: [RegExp, string][] = [
  [/#\s*type:\s*ignore|#\s*pyright:\s*ignore|#\s*noqa/, 'silenced the checker with an ignore comment'],
  [/@ts-ignore|@ts-expect-error|@ts-nocheck|eslint-disable/, 'silenced the checker with an ignore comment'],
  [/importlib\.import_module|__import__\(/, 'switched to a dynamic import the checker cannot see'],
  [/except\s+(ImportError|ModuleNotFoundError)/, 'hid a missing import inside try/except'],
  [/\bas\s+any\b|:\s*any\b/, 'cast to any to hide a type error'],
];

function tokens(s: string): Set<string> {
  return new Set(s.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []);
}

/**
 * Does a passing change look like it hid the problem instead of fixing it?
 * Returns a plain reason, or undefined when nothing looks off.
 */
export function suspicion(before: string, after: string, targetLines: string[], undefinedNames: string[] = []): string | undefined {
  const added = after.split('\n').filter((l) => !before.includes(l));
  // An undefined name "fixed" by defining it on the spot: the model made the value or function up.
  for (const name of undefinedNames.filter((n) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(n))) {
    const assign = new RegExp(`^\\s*${name}\\s*(:[^=]+)?=(?!=)`);
    const define = new RegExp(`^\\s*(async\\s+)?(def|class|function)\\s+${name}\\b|^\\s*(const|let|var)\\s+${name}\\b`);
    if (assign.test(before) || define.test(before)) continue;
    if (added.some((l) => define.test(l))) return `made up a definition for \`${name}\``;
    if (added.some((l) => assign.test(l))) return /^[A-Z][A-Z0-9_]{2,}$/.test(name) ? `made up a value for \`${name}\`` : `made up a definition for \`${name}\``;
  }
  for (const [re, why] of HIDING_TRICKS) {
    if (added.some((l) => re.test(l)) && !re.test(before)) return why;
  }
  const afterLines = after.split('\n').map((l) => l.trim());
  for (const t of targetLines) {
    const want = tokens(t);
    if (want.size === 0) continue;
    // A target line survives if some new line shares at least half of its names.
    const survives = afterLines.some((l) => {
      const have = tokens(l);
      let shared = 0;
      for (const w of want) if (have.has(w)) shared++;
      return shared / want.size >= 0.5;
    });
    if (!survives) return `deleted the line with the error (\`${t.trim().slice(0, 60)}\`)`;
  }
  return undefined;
}

export interface Unfixable {
  /** One-line reason shown to the person. */
  reason: string;
  /** What to do instead. */
  advice: string;
}

/** Errors no code edit can fix. Caught by rules, so no model is ever called for them. */
export function unfixableByRule(code: string, message: string, languageId: string): Unfixable | undefined {
  const py = message.match(/Import "([^"]+)" could not be resolved/);
  if (py && /reportMissingImports|reportMissingModuleSource|^$/.test(code)) {
    const mod = py[1];
    if (mod.startsWith('.')) {
      return { reason: `module \`${mod}\` does not exist in this project`, advice: `create the module file, or fix the import path` };
    }
    const pkg = mod.split('.')[0];
    return {
      reason: `package \`${pkg}\` is not installed (or not on the Python path)`,
      advice: `run \`pip install ${pkg}\` in this project's environment, or check the import path`,
    };
  }
  const ts = message.match(/Cannot find module '([^']+)'/);
  if (ts && /javascript|typescript/.test(languageId)) {
    const mod = ts[1];
    if (mod.startsWith('.')) return { reason: `file \`${mod}\` does not exist`, advice: 'create the file, or fix the import path' };
    const pkg = mod.startsWith('@') ? mod.split('/').slice(0, 2).join('/') : mod.split('/')[0];
    return { reason: `package \`${pkg}\` is not installed`, advice: `run \`npm install ${pkg}\`` };
  }
  return undefined;
}

const DJANGO_RUNTIME_ATTRS = new Set(['id', 'pk', 'objects', 'DoesNotExist', 'MultipleObjectsReturned', '_meta', '_state']);

/**
 * Type-checker false alarms on Django / Django REST Framework code. The code is correct; the checker
 * just cannot see what Django adds at runtime. `modelSources` is the text of the project's models files.
 */
export function djangoFalseAlarm(message: string, modelSources: string[]): Unfixable | undefined {
  const m = message.match(/Cannot access attribute "(\w+)" for class "(\w+)\*?"/);
  if (!m) return undefined;
  const [, attr, cls] = m;
  const advice = 'leave the code as it is; installing `django-stubs` (and `djangorestframework-stubs`) teaches the checker about Django';
  if (cls === 'HttpRequest' && ['query_params', 'data'].includes(attr)) {
    return { reason: `\`request.${attr}\` comes from Django REST Framework, which the checker does not see (false alarm)`, advice };
  }
  if (['AbstractUser', 'AnonymousUser', 'AbstractBaseUser'].includes(cls)) {
    return { reason: `\`request.user.${attr}\` is on this project's own user class, which the checker does not see (false alarm)`, advice };
  }
  const isModel = modelSources.some((src) => new RegExp(`class\\s+${cls}\\s*\\([^)]*Model[^)]*\\)`).test(src));
  if (!isModel) return undefined;
  const related = modelSources.some((src) => new RegExp(`related_name\\s*=\\s*["']${attr}["']`).test(src));
  if (DJANGO_RUNTIME_ATTRS.has(attr) || /_id$/.test(attr) || /_set$/.test(attr) || related) {
    return { reason: `Django adds \`${attr}\` to the \`${cls}\` model at runtime; the type checker cannot see it (false alarm)`, advice };
  }
  return undefined;
}

export interface SummaryFacts {
  type: RequestType;
  file: string;
  symbol?: string;
  categories: string[];
  errorCount: number;
  winner?: string;
  seconds: number;
  added?: number;
  removed?: number;
  flag?: string;
  skipped?: Unfixable[];
  triedTiers: string[];
  unfixableReason?: string;
  outputFile?: string;
}

function uniq(xs: string[]): string[] {
  return [...new Set(xs)];
}

function where(f: SummaryFacts): string {
  const base = f.file.split(/[\\/]/).pop() ?? f.file;
  return f.symbol ? `\`${f.symbol}\` (${base})` : base;
}

/** One line per run, built only from recorded facts. */
export function summarize(f: SummaryFacts): string {
  const delta = f.added !== undefined ? `, +${f.added}/−${f.removed ?? 0} lines` : '';
  const how = f.winner ? `${f.winner}, ${f.seconds.toFixed(0)} s${delta}` : '';
  const flag = f.flag ? `⚠️ review: ${f.flag}. ` : '';
  if (f.skipped?.length && !f.winner && f.errorCount === 0) {
    return `Skipped in ${where(f)}: ${f.skipped.map((s) => `${s.reason}; ${s.advice}`).join('. ')}.`;
  }
  const skippedNote = f.skipped?.length ? ` Skipped ${f.skipped.length} that need a person: ${uniq(f.skipped.map((s) => s.reason)).join('; ')}.` : '';
  if (!f.winner) {
    const why = f.unfixableReason ? ` A model said it cannot be fixed in code: ${f.unfixableReason}.` : '';
    const tried = f.triedTiers.length ? ` Tried ${f.triedTiers.join(', ')}.` : '';
    const what = f.type === 'fix' ? `${f.errorCount} error${f.errorCount === 1 ? '' : 's'} (${uniq(f.categories).join(', ')})` : f.type === 'tests' ? 'tests' : f.type === 'docs' ? 'docs' : 'function';
    return `Could not ${f.type === 'fix' ? 'fix' : 'write'} ${what} in ${where(f)}.${tried}${why}${skippedNote}`;
  }
  if (f.type === 'fix') {
    return `${flag}Fixed ${f.errorCount} error${f.errorCount === 1 ? '' : 's'} in ${where(f)}: ${uniq(f.categories).join(', ')}. ${how}.${skippedNote}`;
  }
  if (f.type === 'docs') return `Wrote ${where(f)}${f.added ? `, ${f.added} lines` : ''} (no tests for docs: you review it). ${f.winner}, ${f.seconds.toFixed(0)} s.`;
  if (f.type === 'function') return `${flag}Wrote ${where(f)}${f.added ? `, ${f.added} lines` : ''}. ${f.winner}, ${f.seconds.toFixed(0)} s.`;
  return `${flag}Wrote tests for ${where(f)} in ${f.outputFile ?? 'a test file'}, passing the check. ${f.winner}, ${f.seconds.toFixed(0)} s.`;
}

export interface HistoryEntry {
  time: string;
  file: string;
  summary: string;
  open: boolean;
  outcome?: string;
}

/** The project history file: open issues first, then recent work, newest first. */
export function buildHistory(entries: HistoryEntry[], projectName: string, maxRecent = 60): string {
  const latestPerFile = new Map<string, HistoryEntry>();
  for (const e of entries) latestPerFile.set(e.file, e);
  const open = [...latestPerFile.values()].filter((e) => e.open || e.outcome === 'undone');
  const day = (t: string) => t.slice(0, 16).replace('T', ' ');
  const lines: string[] = [
    `# Verity Ladder history: ${projectName}`,
    '',
    'Written by the Verity Ladder extension from its run log. Each line is built from recorded facts, not written by a model.',
    'Other AI tools can read this to see what was already tried in this project.',
    '',
    '## Open issues',
    '',
  ];
  lines.push(...(open.length ? open.map((e) => `- ${day(e.time)} · ${e.summary}${e.outcome === 'undone' ? ' (change was undone)' : ''}`) : ['- None.']));
  lines.push('', '## Recent work (newest first)', '');
  for (const e of [...entries].reverse().slice(0, maxRecent)) {
    lines.push(`- ${day(e.time)} · ${e.summary}${e.outcome === 'undone' ? ' (undone)' : e.outcome === 'kept' ? ' (kept)' : ''}`);
  }
  return lines.join('\n') + '\n';
}
