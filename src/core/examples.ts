// Docstring examples as a no-AI check. A line like `"Hello, World!" -> "hello-world"` or
// `>>> slugify_title("a b")` in a function's docstring is something a person wrote down as the
// expected behaviour, so running it is a real test of what a model wrote.

export interface DocExample {
  /** Code that calls the function, e.g. slugify_title("Hello, World!"). */
  call: string;
  /** Code for the expected value, e.g. "hello-world". */
  expected: string;
}

const ARROWS = ['===', '==', '->', '=>', '→'];
const KEYWORDS = ['True', 'False', 'None', 'true', 'false', 'null', 'undefined'];

/** Read a string literal starting at s[i]. Returns the index just after it, or -1. */
function readString(s: string, i: number): number {
  const prefix = s.slice(i).match(/^[rRbBuUfF]{0,2}/)![0];
  let j = i + prefix.length;
  const q = s[j];
  if (q !== '"' && q !== "'" && q !== '`') return -1;
  j++;
  while (j < s.length) {
    if (s[j] === '\\') j += 2;
    else if (s[j] === q) return j + 1;
    else j++;
  }
  return -1;
}

/** Read a balanced (...) / [...] / {...} group starting at s[i]. */
function readGroup(s: string, i: number): number {
  const open = s[i];
  const close = open === '(' ? ')' : open === '[' ? ']' : open === '{' ? '}' : '';
  if (!close) return -1;
  let depth = 0;
  let j = i;
  while (j < s.length) {
    const c = s[j];
    if (c === '"' || c === "'" || c === '`') {
      const e = readString(s, j);
      if (e < 0) return -1;
      j = e;
      continue;
    }
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') {
      depth--;
      if (depth === 0) return c === close ? j + 1 : -1;
    }
    j++;
  }
  return -1;
}

/** Read a literal or a call `name(...)` starting at s[i]. Returns [end, kind] or undefined. */
function readExpr(s: string, i: number): [number, 'call' | 'literal', string?] | undefined {
  const str = readString(s, i);
  if (str > 0) return [str, 'literal'];
  const num = s.slice(i).match(/^-?\d+(\.\d+)?/);
  if (num) return [i + num[0].length, 'literal'];
  for (const k of KEYWORDS) {
    if (s.startsWith(k, i) && !/[\w]/.test(s[i + k.length] ?? '')) return [i + k.length, 'literal'];
  }
  if (s[i] === '[' || s[i] === '{' || s[i] === '(') {
    const g = readGroup(s, i);
    return g > 0 ? [g, 'literal'] : undefined;
  }
  const name = s.slice(i).match(/^[A-Za-z_][\w.]*/);
  if (name && s[i + name[0].length] === '(') {
    const g = readGroup(s, i + name[0].length);
    if (g > 0) return [g, 'call', name[0]];
  }
  return undefined;
}

/** The text a person wrote about the function: docstrings (Python) and comments (JS/TS). */
function docText(code: string, languageId: string): string[] {
  if (languageId === 'python') {
    const out: string[] = [];
    const re = /("""|''')([\s\S]*?)\1/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(code))) out.push(...m[2].split('\n'));
    for (const line of code.split('\n')) {
      const c = line.match(/^\s*#\s?(.*)$/);
      if (c) out.push(c[1]);
    }
    return out;
  }
  return code
    .split('\n')
    .map((l) => l.match(/^\s*(?:\/\/+|\/\*+|\*)\s?(.*?)(?:\*\/)?\s*$/)?.[1])
    .filter((l): l is string => l !== undefined);
}

/**
 * Find examples of the function's expected behaviour in its docstring or comments.
 * `fname` is the function (or class) name; literal-only examples like `"a b" -> "a-b"` are called with it.
 */
export function docExamples(code: string, fname: string | undefined, languageId: string, max = 12): DocExample[] {
  const out: DocExample[] = [];
  const seen = new Set<string>();
  const add = (call: string, expected: string) => {
    const key = `${call}=>${expected}`;
    if (seen.has(key) || out.length >= max) return;
    seen.add(key);
    out.push({ call, expected });
  };
  const lines = docText(code, languageId);

  for (let n = 0; n < lines.length; n++) {
    const line = lines[n];
    // Doctest: >>> call   then the expected value on the next line.
    const dt = line.match(/^\s*>>>\s*(.+)$/);
    if (dt) {
      const next = lines[n + 1]?.trim();
      const e = readExpr(dt[1].trim(), 0);
      if (next && !next.startsWith('>>>') && e && e[1] === 'call' && e[0] === dt[1].trim().length) {
        const v = readExpr(next, 0);
        if (v && v[0] === next.length) add(dt[1].trim(), next);
      }
      continue;
    }
    // Inline: LHS -> RHS, LHS == RHS, LHS => RHS.
    let i = 0;
    while (i < line.length) {
      const lhs = readExpr(line, i);
      if (!lhs || (i > 0 && /[\w.]/.test(line[i - 1]))) {
        i++;
        continue;
      }
      let j = lhs[0];
      while (line[j] === ' ') j++;
      const arrow = ARROWS.find((a) => line.startsWith(a, j));
      if (!arrow) {
        i = lhs[0];
        continue;
      }
      j += arrow.length;
      while (line[j] === ' ') j++;
      const rhs = readExpr(line, j);
      if (!rhs || rhs[1] !== 'literal') {
        i = lhs[0];
        continue;
      }
      const left = line.slice(i, lhs[0]);
      const right = line.slice(j, rhs[0]);
      if (lhs[1] === 'call') {
        // Only calls to this function: a call to something else is not an example of it.
        if (fname && lhs[2] === fname) add(left, right);
      } else if (fname) {
        add(`${fname}(${left})`, right);
      }
      i = rhs[0];
    }
  }
  return out;
}

export interface ExampleResult {
  example: DocExample;
  ok: boolean;
  /** What the call actually returned (repr), or the error it raised. */
  got: string;
}

/** One line per failing example, for the log and for the next attempt's prompt. */
export function describeExampleFailures(results: ExampleResult[], max = 4): string {
  return results
    .filter((r) => !r.ok)
    .slice(0, max)
    .map((r) => `${r.example.call} returned ${r.got}, expected ${r.example.expected}`)
    .join('; ');
}

/** "3 passed, 1 failed" style counts from pytest, vitest, jest or node --test output. */
export function parseTestCounts(output: string): { passed: number; failed: number } | undefined {
  const text = output.replace(/\x1b\[[0-9;]*m/g, '');
  const num = (re: RegExp) => {
    const all = [...text.matchAll(re)];
    return all.length ? Number(all[all.length - 1][1]) : undefined;
  };
  // vitest / jest: "Tests  3 passed | 1 failed (4)" or "Tests: 1 failed, 3 passed, 4 total"
  const testsLine = text.split('\n').reverse().find((l) => /^\s*Tests:?\s/.test(l));
  if (testsLine) {
    const p = testsLine.match(/(\d+)\s+passed/);
    const f = testsLine.match(/(\d+)\s+failed/);
    if (p || f) return { passed: p ? Number(p[1]) : 0, failed: f ? Number(f[1]) : 0 };
  }
  // node --test: "# pass 3" / "# fail 1"
  const np = num(/^# pass (\d+)/gm);
  const nf = num(/^# fail (\d+)/gm);
  if (np !== undefined || nf !== undefined) return { passed: np ?? 0, failed: nf ?? 0 };
  // pytest summary: "1 failed, 3 passed in 0.12s" / "4 passed in 0.1s" / "2 errors"
  const summary = text.split('\n').reverse().find((l) => /\d+\s+(passed|failed|error)/.test(l));
  if (summary) {
    const p = summary.match(/(\d+)\s+passed/);
    const f = summary.match(/(\d+)\s+failed/);
    const e = summary.match(/(\d+)\s+errors?/);
    return { passed: p ? Number(p[1]) : 0, failed: (f ? Number(f[1]) : 0) + (e ? Number(e[1]) : 0) };
  }
  // pytest -qq (e.g. -q in pytest.ini plus -q on the command line) prints only progress lines: "..F.  [100%]".
  const progress = text.split('\n').filter((l) => /^[.FEsxX]+\s*(\[\s*\d+%\])?\s*$/.test(l.trim()) && /[.FE]/.test(l));
  if (progress.length) {
    const chars = progress.map((l) => l.trim().replace(/\[.*$/, '')).join('');
    return { passed: (chars.match(/\./g) ?? []).length, failed: (chars.match(/[FE]/g) ?? []).length };
  }
  return undefined;
}
