// Rating a model: three small coding tasks, each checked by running the answer against fixed cases.
// No AI judges anything. JavaScript is used because Node is always there (VS Code runs on it), so the
// rating works the same on every computer and for every project language.
import * as vm from 'vm';
import { CompletionRequest } from './types';
import { Level } from './tools';

export interface RatingCase {
  /** Arguments as JS source, e.g. '"1h30m"'. */
  args: string;
  /** Expected result as JS source, or THROWS when the call must throw. */
  expect: string;
}

export interface RatingTask {
  id: string;
  level: Exclude<Level, 'none'>;
  fn: string;
  prompt: string;
  cases: RatingCase[];
}

export const THROWS = 'THROWS';

export const RATING_TASKS: RatingTask[] = [
  {
    id: 'fix-sum-even',
    level: 'fix',
    fn: 'sumEven',
    prompt:
      'This JavaScript function should return the sum of the even numbers in the array, but it has bugs. Fix it.\n\n' +
      '```javascript\nfunction sumEven(nums) {\n  let total = 0;\n  for (let i = 0; i <= nums.length; i++) {\n    if (nums[i] % 2 === 1) total += nums[i];\n  }\n  return total;\n}\n```',
    cases: [
      { args: '[1, 2, 3, 4]', expect: '6' },
      { args: '[]', expect: '0' },
      { args: '[-2, -3, 5]', expect: '-2' },
      { args: '[0, 7]', expect: '0' },
      { args: '[10, 20, 31]', expect: '30' },
    ],
  },
  {
    id: 'function-duration',
    level: 'function',
    fn: 'parseDuration',
    prompt:
      'Write a JavaScript function `parseDuration(text)` that turns a duration like "1h30m" into a number of seconds.\n' +
      'Units are d (days), h, m and s, in that order, each at most once; spaces between parts are allowed ("1h 5m 10s").\n' +
      'Throw an Error for anything else: an empty string, a number without a unit, an unknown unit, a repeated unit or units out of order.\n' +
      'Examples: parseDuration("1h30m") === 5400, parseDuration("45s") === 45, parseDuration("2d") === 172800.',
    cases: [
      { args: '"1h30m"', expect: '5400' },
      { args: '"45s"', expect: '45' },
      { args: '"2d"', expect: '172800' },
      { args: '"1h 5m 10s"', expect: '3910' },
      { args: '"90m"', expect: '5400' },
      { args: '"1d2h3m4s"', expect: '93784' },
      { args: '""', expect: THROWS },
      { args: '"10"', expect: THROWS },
      { args: '"5x"', expect: THROWS },
      { args: '"1h1h"', expect: THROWS },
      { args: '"5m1h"', expect: THROWS },
    ],
  },
  {
    id: 'feature-calculator',
    level: 'feature',
    fn: 'evaluate',
    prompt:
      'Write a JavaScript function `evaluate(expr)` that computes an arithmetic expression given as a string, without using eval, Function or any library.\n' +
      'Support numbers with decimals, + - * /, parentheses, unary minus (e.g. "-3", "2 * -3", "-(1 + 2)") and any spaces.\n' +
      'Usual precedence: * and / before + and -, and operators of equal precedence go left to right ("8 / 4 / 2" is 1).\n' +
      'Throw an Error for invalid input (unbalanced parentheses, a missing number, unknown characters, two numbers in a row) and for division by zero.',
    cases: [
      { args: '"2 + 3 * 4"', expect: '14' },
      { args: '"(2 + 3) * 4"', expect: '20' },
      { args: '"2 - 3 - 4"', expect: '-5' },
      { args: '"8 / 4 / 2"', expect: '1' },
      { args: '"10 / 4"', expect: '2.5' },
      { args: '"-3 + 5"', expect: '2' },
      { args: '"2 * -3"', expect: '-6' },
      { args: '"-(2 + 3) * 2"', expect: '-10' },
      { args: '" 1.5 *2 "', expect: '3' },
      { args: '"((7))"', expect: '7' },
      { args: '"2 +"', expect: THROWS },
      { args: '"(1 + 2"', expect: THROWS },
      { args: '"1 + 2)"', expect: THROWS },
      { args: '"1 / 0"', expect: THROWS },
      { args: '"2 $ 3"', expect: THROWS },
      { args: '"1 2"', expect: THROWS },
    ],
  },
];

export function ratingPrompt(task: RatingTask, failures?: string): CompletionRequest {
  return {
    system: 'You are a careful programmer. Reply with one fenced javascript code block containing only the function, no explanations.',
    user:
      task.prompt +
      (failures ? `\n\nYour previous answer was run against test cases and got these wrong: ${failures}. Fix them and return the whole function again.` : ''),
  };
}

export interface TaskCheck {
  ok: boolean;
  passed: number;
  total: number;
  /** Short description of what went wrong, for the log and a retry. */
  detail: string;
}

/** Run a model's answer against the task's cases in a sandbox with a time limit. */
export function checkRatingAnswer(task: RatingTask, code: string): TaskCheck {
  const total = task.cases.length;
  if (/\beval\s*\(|\bnew\s+Function\b|\bFunction\s*\(/.test(code)) return { ok: false, passed: 0, total, detail: 'used eval or Function, which the task forbids' };
  const src = code.replace(/^\s*import\s.*$/gm, '').replace(/^(\s*)export\s+(default\s+)?/gm, '$1').replace(/^\s*module\.exports.*$/gm, '');
  const ctx = vm.createContext({});
  try {
    vm.runInContext(src, ctx, { timeout: 2000 });
  } catch (e) {
    return { ok: false, passed: 0, total, detail: `the code would not load: ${String(e).slice(0, 160)}` };
  }
  if (vm.runInContext(`typeof ${task.fn}`, ctx) !== 'function') return { ok: false, passed: 0, total, detail: `no function named ${task.fn}` };
  const wrong: string[] = [];
  let passed = 0;
  for (const c of task.cases) {
    const call = `${task.fn}(${c.args})`;
    let got: string;
    let threw = false;
    try {
      const v = vm.runInContext(call, ctx, { timeout: 1000 });
      got = typeof v === 'number' ? String(v) : JSON.stringify(v);
      if (c.expect !== THROWS && typeof v === 'number' && Math.abs(v - Number(c.expect)) < 1e-9) {
        passed++;
        continue;
      }
    } catch (e) {
      threw = true;
      got = /Script execution timed out/.test(String(e)) ? 'no answer within 1 s' : 'an error';
    }
    if (c.expect === THROWS && threw && got !== 'no answer within 1 s') {
      passed++;
      continue;
    }
    wrong.push(`${call} gave ${got}, expected ${c.expect === THROWS ? 'an error' : c.expect}`);
  }
  return { ok: passed === total, passed, total, detail: wrong.length ? wrong.slice(0, 4).join('; ') + (wrong.length > 4 ? `; and ${wrong.length - 4} more` : '') : `all ${total} cases pass` };
}
