import { RequestType, REQUEST_TYPES } from './types';

export interface EditorState {
  /** Slash command the user typed (/fix, /function, /tests), if any. */
  command?: string;
  prompt: string;
  hasDiagnosticAtCursor: boolean;
  fileHasErrors: boolean;
  hasSelection: boolean;
}

export interface Classification {
  type: RequestType | null;
  reason: string;
  /** Likeliest types to offer in a one-click picker when type is null. */
  suggestions: RequestType[];
}

const KEYWORDS: Record<RequestType, string[]> = {
  tests: ['test', 'tests', 'unit test', 'spec', 'coverage', 'pytest', 'jest', 'vitest'],
  fix: ['fix', 'error', 'errors', 'bug', 'broken', 'red squiggle', 'compile', "doesn't compile", 'type error'],
  feature: ['build a feature', 'build feature', 'add a feature', 'new feature', 'feature'],
  function: ['implement', 'write a function', 'create a function', 'add a function', 'function that', 'method that', 'helper'],
  docs: ['readme', 'documentation', 'docs', 'changelog', 'contributing guide'],
};

function hasWord(text: string, phrase: string): boolean {
  const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, 'i').test(text);
}

/**
 * Decide the request type without AI. First match wins:
 * 1. explicit slash command, 2. keywords in the request, 3. editor state, 4. unclear -> picker.
 */
export function classify(state: EditorState): Classification {
  const cmd = state.command?.toLowerCase();
  if (cmd && (REQUEST_TYPES as string[]).includes(cmd)) {
    return { type: cmd as RequestType, reason: `you asked for /${cmd}`, suggestions: [] };
  }

  const prompt = state.prompt.trim();
  const hits = REQUEST_TYPES.filter((t) => KEYWORDS[t].some((k) => hasWord(prompt, k)));
  if (hits.length === 1) {
    return { type: hits[0], reason: `request mentions "${KEYWORDS[hits[0]].find((k) => hasWord(prompt, k))}"`, suggestions: [] };
  }

  if (hits.length === 0) {
    if (state.hasDiagnosticAtCursor) {
      return { type: 'fix', reason: 'an error is under the cursor', suggestions: [] };
    }
    if (prompt === '' && state.fileHasErrors) {
      return { type: 'fix', reason: 'the file has errors and no other request was given', suggestions: [] };
    }
  }

  // Ambiguous: several keyword families, or nothing to go on. Ask with a picker, never guess.
  const suggestions: RequestType[] = hits.length > 1 ? hits : [];
  for (const t of (state.fileHasErrors ? ['fix', 'function', 'tests'] : ['function', 'tests', 'fix']) as RequestType[]) {
    if (!suggestions.includes(t)) suggestions.push(t);
  }
  return { type: null, reason: hits.length > 1 ? 'request matches several types' : 'request type is unclear', suggestions };
}

// ---------------------------------------------------------------- which new errors stop a result

/**
 * Type-checker findings that do not stop Python code from running (a type annotation style, None passed
 * where a dict is declared). They are shown with the result, but they do not fail it.
 */
const PY_TYPE_ONLY = new Set([
  'reportArgumentType', 'reportAssignmentType', 'reportReturnType', 'reportInvalidTypeForm', 'reportOptionalMemberAccess',
  'reportOptionalSubscript', 'reportOptionalIterable', 'reportOptionalOperand', 'reportOptionalCall', 'reportIndexIssue',
  'reportOperatorIssue', 'reportGeneralTypeIssues', 'reportInvalidTypeArguments', 'reportTypedDictNotRequiredAccess',
  'reportInvalidStringEscapeSequence', 'reportRedeclaration', 'reportIncompatibleMethodOverride', 'reportIncompatibleVariableOverride',
  'reportCallIssue', 'reportPossiblyUnbound', 'reportTypeCommentUsage', 'reportSelfClsParameterName',
]);
/** Findings the editor can get wrong (wrong interpreter, Django magic) that running the tests settles for sure. */
const PY_TESTS_DECIDE = new Set(['reportMissingImports', 'reportMissingModuleSource', 'reportAttributeAccessIssue']);

/**
 * Does a new error stop a model's answer from being kept? Only problems that stop the code from running do:
 * syntax errors, undefined names, failed imports. Warnings never reach here (only error-level findings do).
 * When tests will run, they are the judge of everything a test run would reveal anyway.
 */
export function blocksResult(code: string, message: string, languageId: string, testsWillRun: boolean): boolean {
  if (languageId === 'python') {
    if (PY_TYPE_ONLY.has(code)) return false;
    if (testsWillRun && PY_TESTS_DECIDE.has(code)) return false;
    // Pylance reports syntax errors without a rule name; those always block.
    return true;
  }
  if (/^(typescript|javascript)(react)?$/.test(languageId)) {
    // TypeScript codes below 2000 are syntax errors. Type errors (2xxx and up) still mean a likely bug,
    // so they block unless tests run: test runners like vitest strip types and run the code as it is.
    const n = Number(code);
    if (testsWillRun && Number.isFinite(n) && n >= 2000) return false;
    return true;
  }
  return true;
}
