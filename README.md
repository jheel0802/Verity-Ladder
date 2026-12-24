# Verity Ladder

**Verification-driven model routing for AI-generated code, as a VS Code extension.**

AI-generated code is only useful once you know it works, and most tools leave that check to you. Verity Ladder builds
verification into the workflow: every code change is applied and run through the checks that apply to it (the
editor's errors, the project's tests, examples in a docstring), and a change that fails is rolled back. The failure
itself becomes the input to the next attempt. Checks show that code meets what they test, not that it is correct
in every way; documentation has no executable check, so a person reviews it.

Because code changes are checked, model choice can follow results instead of guesses. Requests start at the
cheapest model rated capable of the job. A more expensive model is tried only after cheaper ones have failed the
checks, and a paid model only with the developer's approval.

## Results

Nine workflows for building three features were compared, from a frontier model writing everything to a frontier
model planning while free models implement. The two below are the ones that matter most for this design. Both saw
the same description and the project's tests in their prompt; they differ in how the result was checked. The final
runs were graded by hidden tests that no model saw.

| Task | One frontier attempt, no retries | Free model, checked against the project's tests, retry on failure |
| --- | --- | --- |
| Cron parser and scheduler (one file, about 150 lines) | 35/35 hidden tests, 3,834 paid tokens, 40 s | **35/35**, 0 paid tokens, 8 s |
| Notifications package (5 files, about 250 lines) | 21/23 hidden tests, 3,056 paid tokens, 33 s | **22/23**, 0 paid tokens, 33 s |

This compares workflows, not the models' ability on their own: the free model (`gpt-oss-120b` on Groq's free tier)
had the tests as a check and a retry, the frontier model (OpenAI, `gpt-5.6-terra`) had one attempt.
[How the runs were set up and graded →](experiments/README.md#setup)

- **A checked free workflow matched a single frontier attempt** on both tasks, at no cost.
- **Planning by the frontier model did not pay off.** Plans cost paid tokens and never beat the simpler options:
  the frontier model alone, or a free model with the project's tests. On the package, the plan alone cost more paid
  tokens than having the frontier model write the whole thing.
- **Who writes the grading tests can decide the winner.** Tests written by the frontier model encoded its own
  guesses about the interface, so all grading was redone with neutral tests written before the runs.

**Limits:** one run per approach per task, three Python tasks, two model families, and tasks and tests written by
the author. These results show the approach can work; they don't measure how often it does.
[Full method, every table and all generated code →](experiments/README.md)

## Architecture

```mermaid
flowchart TD
    RT[Router<br/>rules + model ratings] --> A[Attempt<br/>apply an answer]
    A --> V{Verify}
    V -->|pass| K[Keep or undo]
    V -->|fail| RB[Roll back]
    RB --> G{Escalation<br/>policy}
    G -->|retry, next model,<br/>or paid if approved| A
    G -->|nothing left| S[Stop,<br/>code unchanged]
```

| Component | What it does | Code |
| --- | --- | --- |
| **Router** | Picks the starting model and the ladder above it from deterministic rules: request type, context size, words like "concurrency", whether a quick fix exists, how often free models failed similar requests. Models with too small a context limit are skipped. Every decision lists its reasons. | `src/core/router.ts` |
| **Capability ratings** | At setup, each free model does three small coding tasks (fix a bug, write a function, build a small feature) checked in a sandbox. The router skips models rated below what a request needs. | `src/core/rating.ts`, `tools.ts` |
| **Attempt loop** | A state machine over the ladder: attempt, verify, keep or roll back. A failed free model gets one retry with the exact failure (Fix bug goes straight to the next model); then the next model gets the failures of all previous attempts. Attempts are capped, and the last one is kept for a paid model if there is one. | `src/core/ladder.ts` |
| **Verifiers** | One per job: target errors gone and none added; project tests pass; docstring examples return the documented values; new tests pass *and* catch deliberate bugs put into the code. Only problems that stop code running fail an answer; type-checker style findings are reported but don't. | `src/vscode/tasks.ts`, `feature.ts`, `mutation.ts`, `examples.ts` |
| **Rollback** | Snapshots before every attempt, restored exactly on failure or undo, including files a model created across a package. | `src/vscode/target.ts` |
| **Escalation policy** | Paid models are never retried, need the developer's approval (or a setting that allows them), and Build feature runs have a paid token budget. | `src/vscode/tasks.ts` |
| **Run log** | Every attempt with its model, tokens, check result and outcome, per project. A history file built from it lets other AI tools see what was already tried. | `src/core/runlog.ts`, `summary.ts` |

Design decisions worth noting:

- **No model decides the route.** Routing has to be predictable and explainable, and it is the one step that can't
  be verified afterwards.
- **Executable checks decide whether code passes.** A model's own claim that its answer works is never used.
- **Model responses can only stop the ladder, never pass a change.** A separate stopping policy: a model saying
  "this can't be fixed in code" counts as a vote, and the ladder stops only when two models agree or a paid model
  says it.
- **Tests are checked too.** Passing tests prove little if they check nothing, so new tests are run against small
  deliberate bugs in the code (mutation testing). Weak tests go back to the model with the bugs they missed.

The engine in `src/core/` has no VS Code dependency, so it could also back a CLI or an MCP server.

## Using it

1. Install the `.vsix` (see [Development](#development)): Extensions → `…` → **Install from VSIX…**
2. Run **Verity Ladder: Set up AI tools.** It finds local models (Ollama), the Claude Code CLI and existing API keys,
   offers free providers to add, and rates the free models.
3. In a project, press **Cmd+Alt+T** (Ctrl+Alt+T on Windows and Linux):

| Job | Verified by |
| --- | --- |
| Fix bug | the errors are gone and nothing new breaks |
| Build feature: a function | it compiles and its docstring examples hold |
| Build feature: in a file or across a package | your tests for it pass (or, without tests, tests the model writes and must pass) |
| Build feature: docs | you: there's nothing to test, so you review it |
| Make test cases | they pass and catch deliberate bugs |

**Project settings and notes** sets the test command, which models a project may use, whether paid models are
allowed, and notes sent with every request.

Keys are kept in VS Code's secret storage, never in project files. Nothing leaves the machine with VS Code's quick
fixes or a local model; cloud models get the code being worked on, the project notes and recent history for that
file.

## Reference

- [docs/configuration.md](docs/configuration.md): settings, `.verity.json`, providers, files Verity Ladder writes.
- [experiments/](experiments/README.md): method, results, generated code, tests and raw logs.

### Development

```bash
npm install
npm test           # compiles and runs the unit tests
npm run package    # builds verity-ladder-<version>.vsix
```

Press F5 in VS Code to start an Extension Development Host.

### Limits

- Fix bug works on errors the editor reports, not on code that runs but does the wrong thing.
- Building across several files supports Python packages.
- Docstring examples run for Python and plain JavaScript; the test-strength check for Python and JavaScript/TypeScript.
- Chat (`@verity`) needs GitHub Copilot Chat. Everything else works without it.

### License

MIT
