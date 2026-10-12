// Mutation testing, built in. To judge a test file without trusting any model's opinion, make small
// deliberate bugs in the code under test (flip `<` to `<=`, `and` to `or`, 0 to 1, ...) and run the tests
// against each one. Good tests fail on most of them. No AI, nothing to install.

export interface Mutant {
  /** 1-based line in the file. */
  line: number;
  /** What changed, e.g. "`<` changed to `<=`". */
  change: string;
  /** The line after the change (trimmed), for messages. */
  after: string;
  /** Whole file with this one change. */
  text: string;
}

/**
 * Same text, with the contents of strings and comments replaced by spaces (newlines kept), so operators
 * are only ever found in real code. Positions do not move.
 */
export function maskCode(code: string, languageId: string): string {
  const py = languageId === 'python';
  const out = code.split('');
  const blank = (from: number, to: number) => {
    for (let k = from; k < to && k < out.length; k++) if (out[k] !== '\n') out[k] = ' ';
  };
  let i = 0;
  while (i < code.length) {
    const c = code[i];
    if (py && c === '#') {
      const e = code.indexOf('\n', i);
      blank(i, e < 0 ? code.length : e);
      i = e < 0 ? code.length : e;
      continue;
    }
    if (!py && c === '/' && code[i + 1] === '/') {
      const e = code.indexOf('\n', i);
      blank(i, e < 0 ? code.length : e);
      i = e < 0 ? code.length : e;
      continue;
    }
    if (!py && c === '/' && code[i + 1] === '*') {
      const e = code.indexOf('*/', i + 2);
      const end = e < 0 ? code.length : e + 2;
      blank(i, end);
      i = end;
      continue;
    }
    if (c === '"' || c === "'" || (!py && c === '`')) {
      const triple = py && code.startsWith(c.repeat(3), i);
      const q = triple ? c.repeat(3) : c;
      let j = i + q.length;
      while (j < code.length) {
        if (code[j] === '\\') {
          j += 2;
          continue;
        }
        if (code.startsWith(q, j)) break;
        if (!triple && c !== '`' && code[j] === '\n') break; // unterminated: stop at the line end
        j++;
      }
      const end = Math.min(code.length, j + q.length);
      blank(i, end);
      i = end;
      continue;
    }
    i++;
  }
  return out.join('');
}

interface Rule {
  re: RegExp;
  to: (m: string) => string;
  langs?: 'python' | 'js';
}

// Comparison and arithmetic operators only when surrounded by spaces: that skips TypeScript generics
// (`Array<string>`), arrows (`->`, `=>`) and unary minus, which would only make code that does not compile.
const RULES: Rule[] = [
  { re: / (<=|>=|<|>) /g, to: (m) => ({ ' <= ': ' < ', ' >= ': ' > ', ' < ': ' <= ', ' > ': ' >= ' })[m]! },
  { re: / (===|!==) /g, to: (m) => (m === ' === ' ? ' !== ' : ' === '), langs: 'js' },
  { re: / (==|!=) /g, to: (m) => (m === ' == ' ? ' != ' : ' == ') },
  { re: / (\+|-) /g, to: (m) => (m === ' + ' ? ' - ' : ' + ') },
  { re: / (\+=|-=) /g, to: (m) => (m === ' += ' ? ' -= ' : ' += ') },
  { re: /\b(and|or)\b/g, to: (m) => (m === 'and' ? 'or' : 'and'), langs: 'python' },
  { re: / (&&|\|\|) /g, to: (m) => (m === ' && ' ? ' || ' : ' && '), langs: 'js' },
  { re: /\bnot /g, to: () => '', langs: 'python' },
  { re: /!(?=[\w(])/g, to: () => '', langs: 'js' },
  { re: /\b(True|False)\b/g, to: (m) => (m === 'True' ? 'False' : 'True'), langs: 'python' },
  { re: /\b(true|false)\b/g, to: (m) => (m === 'true' ? 'false' : 'true'), langs: 'js' },
  { re: /(?<![\w.])\d+(?![\w.])/g, to: (m) => String(Number(m) + 1) },
];

const SKIP_LINE_PY = /^\s*(import |from \S+ import |@|def |async def |class |assert |raise |print\(|logger\.|logging\.)/;
const SKIP_LINE_JS = /^\s*(import |export \{|export \* |@|console\.|throw |\/\/)/;

/**
 * Mutants for lines `startLine`..`endLine` (1-based, inclusive) of `code`. At most `max`, spread across
 * the code so one busy line does not use them all up.
 */
export function makeMutants(code: string, languageId: string, startLine = 1, endLine = Number.MAX_SAFE_INTEGER, max = 12): Mutant[] {
  const py = languageId === 'python';
  const lang = py ? 'python' : 'js';
  const masked = maskCode(code, languageId).split('\n');
  const real = code.split('\n');
  const perLine: Mutant[][] = [];
  for (let n = Math.max(1, startLine); n <= Math.min(endLine, real.length); n++) {
    const m = masked[n - 1];
    if (!m.trim() || (py ? SKIP_LINE_PY : SKIP_LINE_JS).test(m)) continue;
    const found: Mutant[] = [];
    const seenAt = new Set<number>();
    for (const rule of RULES) {
      if (rule.langs && rule.langs !== lang) continue;
      for (const hit of m.matchAll(rule.re)) {
        const at = hit.index!;
        if (seenAt.has(at)) continue; // `==` inside `===` etc: one mutation per spot
        seenAt.add(at);
        const from = hit[0];
        const to = rule.to(from);
        const line = real[n - 1].slice(0, at) + to + real[n - 1].slice(at + from.length);
        const lines = real.slice();
        lines[n - 1] = line;
        found.push({
          line: n,
          change: to.trim() ? `\`${from.trim()}\` changed to \`${to.trim()}\`` : `\`${from.trim()}\` removed`,
          after: line.trim().slice(0, 120),
          text: lines.join('\n'),
        });
      }
    }
    if (found.length) perLine.push(found);
  }
  // Round-robin over lines: first change on each line, then the second, ...
  const all: Mutant[] = [];
  for (let k = 0; perLine.some((l) => l[k]); k++) for (const l of perLine) if (l[k]) all.push(l[k]);
  if (all.length <= max) return all;
  // Evenly spaced pick keeps the spread across the file.
  const firstRound = all.slice(0, perLine.length);
  const pool = firstRound.length >= max ? firstRound : all;
  return Array.from({ length: max }, (_, k) => pool[Math.floor((k * pool.length) / max)]).sort((a, b) => a.line - b.line);
}

export interface MutationScore {
  total: number;
  caught: number;
  /** Mutants the tests did not notice. */
  missed: Mutant[];
}

export function scoreText(s: MutationScore): string {
  if (!s.total) return 'no code to mutate';
  return `tests catch ${s.caught} of ${s.total} deliberate bugs (${Math.round((100 * s.caught) / s.total)}%)`;
}

/** The bugs the tests missed, written so a model can add tests for them. */
export function describeMissed(s: MutationScore, max = 5): string {
  return s.missed
    .slice(0, max)
    .map((m) => `line ${m.line}: ${m.change} (\`${m.after}\`)`)
    .join('; ');
}
