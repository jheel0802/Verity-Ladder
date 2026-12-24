# Configuration

Most people never need this page: **Verity Ladder: Set up AI tools** finds what is on the computer and builds the
model list, and **Project settings** covers the common per-project choices. Everything below is for doing it by hand.

## Where settings live

| File | Scope | What is in it |
| --- | --- | --- |
| `~/.verity/tools.json` | this computer | what setup found: Ollama models, which providers have a key (names only), model ratings, providers you switched off |
| `.verity.json` | one project | only what you changed for this project; safe to commit |
| `.verity/context.md` | one project | project notes sent with every request; meant to be committed |
| `.verity/runs.jsonl`, `report.md` | one project | the run log and report; git-ignored by default |
| `.verity/history.md` | one project | one line per run, built from the log; other AI tools can read it |
| `.verity/features/` | one project | every version of every Build feature run, with a comparison |

**Keys never go in a file Verity Ladder writes.** A tier's `"key"` holds the key's *name*, e.g. `GROQ_API_KEY`.
The value comes from VS Code secret storage (setup stores it there), then `~/.verity/keys.env` (`GROQ_API_KEY=...`),
then environment variables. A config value that looks like a real key is rejected.

**Upgrading from AI Triage.** Files from before the rename are still read: a project's `.triage.json` and
`.triage/context.md`, `~/.triage/tools.json` and `~/.triage/keys.env`, and API keys saved in VS Code. New files are
written under the new names, and a `.verity.json` takes over from `.triage.json` once it exists. Settings were
renamed from `aiTriage.*` to `verityLadder.*`, so any you changed need setting again.

## `.verity.json`

When a project's `.verity.json` has `"tiers"`, they replace the ones from setup (ratings still apply when the
provider and model match). Tiers are tried in the order listed.

```json
{
  "tiers": [
    { "name": "builtin", "provider": "builtin" },
    { "name": "local", "provider": "openai-compatible", "baseUrl": "http://localhost:11434/v1", "model": "qwen2.5-coder:7b", "maxContextTokens": 6000 },
    { "name": "groq", "provider": "openai-compatible", "baseUrl": "https://api.groq.com/openai/v1", "model": "openai/gpt-oss-120b", "key": "GROQ_API_KEY" },
    { "name": "openai", "provider": "openai-compatible", "baseUrl": "https://api.openai.com/v1", "model": "auto", "key": "OPENAI_API_KEY", "paid": true },
    { "name": "claude", "provider": "anthropic", "model": "claude-sonnet-5-5", "key": "ANTHROPIC_API_KEY", "paid": true }
  ],
  "thresholds": { "local": 0, "openai": 6 },
  "testCommand": { "python": "cd backend && venv/bin/python -m pytest ${file} -q", "javascript": "cd frontend && npx vitest run ${file}" }
}
```

### Tier fields

| Field | Meaning |
| --- | --- |
| `provider` | `builtin` (VS Code quick fixes), `openai-compatible` (Ollama, Groq, Cerebras, Gemini, Mistral, OpenRouter, OpenAI and most others), `anthropic`, `claude-cli` |
| `model` | a model id, `"auto"` (the best coding model the account lists), or `"auto:free"` (only models the provider marks free, for OpenRouter) |
| `key` | name of the key, never the value |
| `paid` | counts as paid: asked before use, never retried |
| `level` | `fix`, `function`, `feature` or `none`; normally set by the setup rating, can be set by hand |
| `enabled` | `false` keeps the tier in the file but never uses it |
| `maxContextTokens`, `maxOutputTokens`, `timeoutMs` | limits; a request larger than `maxContextTokens` skips this tier (Build feature does not check this yet); Groq gets 16,384 output tokens unless set |
| `price` | `{ "input": 1.25, "output": 10 }` in US dollars per million tokens, to show cost in reports |
| `command`, `args`, `continueSession` | `claude-cli` only |

If a configured model has been retired, the provider's own model list is used to pick a replacement, and the log says so.

### Project fields

| Field | Meaning |
| --- | --- |
| `testCommand` | how tests run; `${file}` is the test file. A string, or an object by language (`javascript` covers TypeScript) |
| `skipTiers` | tier names this project does not use |
| `allowPaid` | `false`: never use paid tiers here |
| `thresholds` | routing score needed to start at each model tier |
| `extraRules` / `rules` | add routing rules, or replace the defaults: `{ "when": { "keywordsAny": ["regex"] }, "addScore": -2, "reason": "regex is easy" }` |
| `maxTier` | never go above this tier |
| `maxAttempts` | attempts before stopping (default 4). The last one is kept for a paid model when there is one; if you decline it, free models use it |
| `sameTierRetries` | extra tries a free tier gets with the exact failure before the next tier (default 1; paid tiers never retry) |
| `maxPaidOutputTokens` | Build feature: paid output token budget per run (default 10,000) |

## VS Code settings

| Setting | Default | Meaning |
| --- | --- | --- |
| `verityLadder.paidModels` | `ask` | `ask` before each paid model, `never`, or `auto` |
| `verityLadder.testStrength.mutants` | 12 | deliberate bugs used to check new tests; 0 turns the check off |
| `verityLadder.testStrength.minimum` | 60 | percent of those bugs the tests must catch |
| `verityLadder.diagnosticsTimeoutMs` | 4000 | how long to wait for the language server after an edit |
| `verityLadder.autoApplyBuiltinFixes` | false | keep VS Code's own quick fixes without asking |

## Claude Code as a tier

The `claude-cli` provider runs `claude -p --output-format json --permission-mode dontAsk` with the prompt on stdin.
It uses your Claude login, so no API key is needed. `dontAsk` stops Claude Code from editing files or running
commands itself, so Verity Ladder stays the only thing that applies and checks changes. `claude -p` loads the project's
Claude Code settings, hooks and MCP servers like an interactive session would.

## Experiment commands

The approaches compared in [the experiments](../experiments/README.md) are still in the extension, hidden from the
command palette. Run them by id from a keybinding or `Developer: Run Command`:
`verityLadder.buildFeature` (one file) and `verityLadder.buildFeatureFolder` (a package). They can compare frontier direct,
plan + tests + workers, plan + key tests + workers, plan + workers, free with self-tests, free with project tests,
and plan + free with project tests, graded by a hidden test file you pick.
