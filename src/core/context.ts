// Context trimming: send the smallest piece of code that contains the problem,
// instead of whole files. Pure functions over line arrays so they are easy to test.

export interface LineRange {
  start: number; // 0-based, inclusive
  end: number; // 0-based, inclusive
}

/**
 * Pick the snippet to send: the smallest enclosing symbol (function, method, class)
 * that contains every target line and is at most maxLines long; otherwise a window around the targets.
 */
export function pickSnippetRange(
  targetLines: number[],
  symbolRanges: LineRange[],
  totalLines: number,
  maxLines = 150,
  window = 15,
): LineRange {
  const lo = Math.min(...targetLines);
  const hi = Math.max(...targetLines);
  const enclosing = symbolRanges
    .filter((r) => r.start <= lo && r.end >= hi && r.end - r.start + 1 <= maxLines)
    .sort((a, b) => a.end - a.start - (b.end - b.start));
  if (enclosing.length) return enclosing[0];
  const start = Math.max(0, lo - window);
  const end = Math.min(totalLines - 1, Math.max(hi + window, start), start + maxLines - 1);
  return { start, end: Math.max(end, hi) };
}

const IMPORT_LINE = /^\s*(import\s|from\s+\S+\s+import\s|export\s+\*\s+from|const\s+\w+\s*=\s*require\(|#include|using\s|package\s|"use strict"|'use strict'|\/\/|#|\/\*|\*|\s*$)/;
const REAL_IMPORT = /^(import\s|from\s+\S+\s+import\s|const\s+\w+\s*=\s*require\(|const\s*\{[^}]*\}\s*=\s*require\()/;
const DOCSTRING_START = /^[rRuUbB]?("""|\'\'\')/;

/** Index just past a Python module docstring that starts at line i, or -1 if line i does not start one. */
function docstringEnd(lines: string[], i: number): number {
  const m = lines[i]?.trim().match(DOCSTRING_START);
  if (!m) return -1;
  const q = m[1];
  const rest = lines[i].trim().slice(m[0].length);
  if (rest.includes(q)) return i + 1;
  for (let j = i + 1; j < lines.length; j++) if (lines[j].includes(q)) return j + 1;
  return -1;
}

/** Leading block of a file: comments, a module docstring and imports. Returns its lines and where real imports end. */
function leadingBlock(lines: string[], maxLines = 60): { header: string[]; insertAt: number } {
  const out: string[] = [];
  let insertAt = 0;
  let i = 0;
  let sawCode = false;
  while (i < lines.length && out.length < maxLines) {
    const line = lines[i];
    const t = line.trim();
    if (!sawCode && i === out.length) {
      const end = docstringEnd(lines, i);
      if (end > 0) {
        out.push(...lines.slice(i, end));
        if (!insertAt || insertAt === i) insertAt = end;
        i = end;
        continue;
      }
    }
    if (!IMPORT_LINE.test(line)) break;
    out.push(line);
    i++;
    if (REAL_IMPORT.test(t) || /^['"]use strict['"]/.test(t) || /^#!/.test(t) || /^#.*coding[:=]/.test(t)) {
      insertAt = i;
      sawCode = REAL_IMPORT.test(t);
    }
  }
  while (out.length && out[out.length - 1].trim() === '') out.pop();
  return { header: out, insertAt: Math.min(insertAt, out.length) };
}

/** Leading import / require / comment block of a file (including a Python module docstring), used as read-only context. */
export function importHeader(lines: string[], maxLines = 40): string {
  return leadingBlock(lines, maxLines).header.join('\n');
}

/**
 * Line where new imports should go: after the last import of the leading block,
 * or after the module docstring, never above it.
 */
export function importInsertLine(lines: string[]): number {
  return leadingBlock(lines).insertAt;
}

/** Names already imported from each module anywhere in the file (Python), and every import line (normalized). */
function existingImports(fileText: string): { from: Map<string, Set<string>>; plain: Set<string>; lines: Set<string> } {
  const from = new Map<string, Set<string>>();
  const plain = new Set<string>();
  const lines = new Set<string>();
  for (const raw of fileText.split('\n')) {
    const t = raw.trim().replace(/\s+/g, ' ');
    if (!t) continue;
    lines.add(t);
    const f = t.match(/^from (\S+) import \(?([^)#]*)\)?/);
    if (f) {
      const set = from.get(f[1]) ?? new Set<string>();
      for (const n of f[2].split(',')) if (n.trim()) set.add(n.trim());
      from.set(f[1], set);
      continue;
    }
    const p = t.match(/^import ([\w., ]+?)(?:\s+#.*)?$/);
    if (p && !t.includes(' from ')) for (const n of p[1].split(',')) if (n.trim()) plain.add(n.trim());
  }
  return { from, plain, lines };
}

/**
 * Keep only the imports a file does not have yet. Drops wildcard imports and names already imported,
 * so `from collections import deque, defaultdict` becomes `from collections import deque` when
 * defaultdict is already there.
 */
export function newImports(candidates: string[], fileText: string): string[] {
  const have = existingImports(fileText);
  const out: string[] = [];
  for (const raw of candidates) {
    const t = raw.trim().replace(/\s+/g, ' ');
    if (!t || have.lines.has(t)) continue;
    const f = t.match(/^from (\S+) import \(?([^)#]*)\)?/);
    if (f) {
      const names = f[2].split(',').map((n) => n.trim()).filter(Boolean);
      if (names.includes('*')) continue; // wildcard imports hide where names come from
      const known = have.from.get(f[1]) ?? new Set<string>();
      const missing = names.filter((n) => !known.has(n));
      if (!missing.length) continue;
      missing.forEach((n) => known.add(n));
      have.from.set(f[1], known);
      out.push(`from ${f[1]} import ${missing.join(', ')}`);
      continue;
    }
    const p = t.match(/^import ([\w., ]+)$/);
    if (p) {
      const missing = p[1].split(',').map((n) => n.trim()).filter((n) => n && !have.plain.has(n));
      if (!missing.length) continue;
      missing.forEach((n) => have.plain.add(n));
      out.push(`import ${missing.join(', ')}`);
      continue;
    }
    if (/^import \* as|^export \* from/.test(t) || !/\*/.test(t)) {
      have.lines.add(t);
      out.push(raw.trim());
    }
  }
  return out;
}

/** Split a model's answer into new import lines and the code body. `existingText` is the file (or its header). */
export function splitImports(code: string, existingText: string): { imports: string[]; body: string } {
  const lines = code.split('\n');
  const found: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const t = lines[i].trim();
    if (REAL_IMPORT.test(t)) found.push(lines[i]);
    else if (t !== '') break;
    i++;
  }
  return { imports: newImports(found, existingText), body: lines.slice(i).join('\n') };
}

/** Re-indent a model's answer to match the indentation of the code it replaces. */
export function matchIndent(code: string, originalFirstLine: string): string {
  const want = originalFirstLine.match(/^\s*/)?.[0] ?? '';
  const lines = code.split('\n');
  const first = lines.find((l) => l.trim() !== '');
  const have = first?.match(/^\s*/)?.[0] ?? '';
  if (have === want) return code;
  return lines
    .map((l) => (l.trim() === '' ? l : l.startsWith(have) ? want + l.slice(have.length) : l))
    .join('\n');
}

/** A file with new imports placed under the docstring and existing imports, and new code added at the end. */
export function appendWithImports(text: string, imports: string[], body: string): string {
  const lines = text.split('\n');
  if (imports.length) lines.splice(importInsertLine(lines), 0, ...imports);
  const next = lines.join('\n');
  const sep = next.endsWith('\n\n\n') ? '' : next.endsWith('\n\n') ? '\n' : next.endsWith('\n') ? '\n\n' : '\n\n\n';
  return next + sep + body.replace(/\s+$/, '') + '\n';
}

/** Longest project notes sent with a request; longer notes are cut, since every call pays for them. */
export const MAX_NOTES_CHARS = 3000;

/** The notes a person keeps in .verity/context.md, without the template's comments. Empty when nothing was written. */
export function cleanNotes(text: string): string {
  const t = text.replace(/<!--[\s\S]*?-->/g, '').replace(/\n{3,}/g, '\n\n').trim();
  return t.length > MAX_NOTES_CHARS ? t.slice(0, MAX_NOTES_CHARS) + '\n(notes cut here)' : t;
}

export const NOTES_TEMPLATE = `<!--
Project notes for Verity Ladder. Everything outside these comment marks is sent with every request in this project,
so keep it short: conventions, versions, things models keep getting wrong. Lines inside the marks are ignored.

Examples:
- Python 3.11, Django 5. Use pytest, not unittest.
- Type hints on every function. f-strings, no % formatting.
- Times are always timezone-aware (datetime.now(tz=UTC)).
- Never edit files under migrations/.
-->
`;
