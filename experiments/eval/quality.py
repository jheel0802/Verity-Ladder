"""Quality numbers for a file or a folder of Python code. No AI, no tests run.
Usage: python quality.py <name> <path> [<name> <path> ...]
- lint: ruff warnings (unused imports and variables, risky patterns, likely bugs)
- complexity: average and worst function score from radon (1-5 simple, 6-10 moderate, 11+ hard to follow)
- lines: lines of code, not counting blanks, comments and docstrings"""
import json
import subprocess
import sys
from pathlib import Path

from radon.complexity import cc_visit
from radon.raw import analyze


def files(path):
    p = Path(path)
    return [p] if p.is_file() else sorted(f for f in p.rglob("*.py") if not f.name.startswith("test_"))


def measure(path):
    fs = files(path)
    lint = subprocess.run(
        ["ruff", "check", "--output-format", "json", "--select", "E,F,W,B,SIM,C4,RET,PIE", "--ignore", "E501", *map(str, fs)],
        capture_output=True, text=True,
    )
    warnings = json.loads(lint.stdout or "[]")
    blocks, sloc = [], 0
    for f in fs:
        src = f.read_text()
        blocks += cc_visit(src)
        raw = analyze(src)
        sloc += raw.sloc - raw.multi
    scores = [b.complexity for b in blocks] or [0]
    return {
        "lint": len(warnings),
        "lint_codes": sorted({w["code"] for w in warnings}),
        "complexity_avg": round(sum(scores) / len(scores), 1),
        "complexity_max": max(scores),
        "lines": sloc,
    }


if __name__ == "__main__":
    args = sys.argv[1:]
    print(f"{'version':32} {'lint':>5} {'cx avg':>7} {'cx max':>7} {'lines':>6}  lint codes")
    for name, path in zip(args[::2], args[1::2]):
        m = measure(path)
        print(f"{name:32} {m['lint']:>5} {m['complexity_avg']:>7} {m['complexity_max']:>7} {m['lines']:>6}  {', '.join(m['lint_codes'])}")
