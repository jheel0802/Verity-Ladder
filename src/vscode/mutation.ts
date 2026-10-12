import * as vscode from 'vscode';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { makeMutants, Mutant, MutationScore } from '../core';
import { runCommand } from './tasks';

export interface StrengthSettings {
  /** How many deliberate bugs to try. 0 turns the check off. */
  mutants: number;
  /** Lowest share of bugs (0..100) the tests must catch. */
  minimum: number;
}

export function strengthSettings(): StrengthSettings {
  const c = vscode.workspace.getConfiguration('verityLadder');
  return { mutants: c.get<number>('testStrength.mutants', 12), minimum: c.get<number>('testStrength.minimum', 60) };
}

/**
 * Run the tests against deliberately broken copies of the source file, one at a time, and count how many
 * the tests catch. The source file is always put back exactly as it was, even if something fails.
 */
export async function scoreTests(opts: {
  sourceFile: string;
  languageId: string;
  /** Lines of the code under test (1-based, inclusive). */
  startLine: number;
  endLine: number;
  command: string;
  cwd: string;
  max: number;
  /** How long the tests took on the real code, to set a time limit per mutant. */
  baselineMs: number;
  onProgress?: (msg: string) => void;
  isCancelled?: () => boolean;
}): Promise<MutationScore> {
  const original = fs.readFileSync(opts.sourceFile, 'utf8');
  const mutants = makeMutants(original, opts.languageId, opts.startLine, opts.endLine, opts.max);
  const missed: Mutant[] = [];
  let caught = 0;
  let total = 0;
  // A fresh bytecode folder per run: Python may otherwise reuse a cached .pyc when a mutant has the same size
  // and timestamp second as the last one, and the tests would silently run the wrong code.
  const cacheRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'verity-mut-'));
  const timeoutMs = Math.max(20_000, opts.baselineMs * 3 + 10_000);
  try {
    for (const [k, m] of mutants.entries()) {
      if (opts.isCancelled?.()) break;
      opts.onProgress?.(`Checking the tests against deliberate bug ${k + 1} of ${mutants.length} (${caught} caught so far)…`);
      fs.writeFileSync(opts.sourceFile, m.text);
      const r = await runCommand(opts.command, opts.cwd, {
        timeoutMs,
        env: { PYTHONPYCACHEPREFIX: path.join(cacheRoot, String(k)), PYTHONDONTWRITEBYTECODE: '1' },
      });
      total++;
      // Failing, erroring or hanging all count as caught: the tests noticed something was wrong.
      if (r.code !== 0 || r.timedOut) caught++;
      else missed.push(m);
    }
  } finally {
    fs.writeFileSync(opts.sourceFile, original);
    fs.rmSync(cacheRoot, { recursive: true, force: true });
  }
  if (fs.readFileSync(opts.sourceFile, 'utf8') !== original) throw new Error(`could not restore ${path.basename(opts.sourceFile)}; use File: Revert File`);
  return { total, caught, missed };
}
