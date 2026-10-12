"""B-02 hidden tests: never shown to models. They check quality beyond the project's own tests.
Part 1, exact checks: edge cases the description implies, each with one fixed answer.
Part 2, logic checks: generated expressions and start times (fixed seed, so the same cases every run), compared
with a deliberately simple day-by-day search that is easy to see is correct, plus rules every answer must follow.
Left out on purpose because the description does not decide them: reversed ranges (5-1), '*/n' in a day field,
'a/n' without a range, what happens when a schedule can never match, time zones, exact error wording."""
import calendar
import random
import time
from datetime import datetime, timedelta

import pytest

from blog.triage_lab.feat_targets import next_run, parse_cron

# ---------------------------------------------------------------- part 1: exact checks

def test_seconds_and_microseconds_are_dropped():
    assert next_run("* * * * *", datetime(2024, 1, 1, 10, 30, 59, 999999)) == datetime(2024, 1, 1, 10, 31)


def test_result_is_strictly_after_even_when_start_matches():
    assert next_run("30 10 * * *", datetime(2024, 1, 1, 10, 30)) == datetime(2024, 1, 2, 10, 30)


def test_weekday_seven_is_sunday():
    assert next_run("0 0 * * 7", datetime(2024, 1, 6, 23, 0)) == datetime(2024, 1, 7, 0, 0)


def test_weekday_zero_is_sunday():
    assert next_run("0 0 * * 0", datetime(2024, 1, 6, 23, 0)) == datetime(2024, 1, 7, 0, 0)


def test_both_day_fields_restricted_match_either():
    # Aug 12 2024 is a Monday; the 13th comes first.
    assert next_run("0 9 13 * MON", datetime(2024, 8, 12, 10, 0)) == datetime(2024, 8, 13, 9, 0)


def test_both_day_fields_restricted_weekday_first():
    # The 20th is restricted, Friday comes first (Aug 16 2024).
    assert next_run("0 9 20 * FRI", datetime(2024, 8, 12, 10, 0)) == datetime(2024, 8, 16, 9, 0)


def test_lowercase_names():
    assert next_run("0 9 * jun mon", datetime(2024, 5, 1)) == datetime(2024, 6, 3, 9, 0)


def test_lists_ranges_and_steps_together():
    # minutes 0,30 ; hours 9 and 13 (9-17/4 = 9,13,17)
    assert next_run("0,30 9-17/4 * * *", datetime(2024, 1, 1, 13, 15)) == datetime(2024, 1, 1, 13, 30)
    assert next_run("0,30 9-17/4 * * *", datetime(2024, 1, 1, 13, 45)) == datetime(2024, 1, 1, 17, 0)


def test_weekday_range_with_names():
    # Sat Jan 6 2024 -> Monday Jan 8
    assert next_run("0 8 * * MON-FRI", datetime(2024, 1, 6, 12, 0)) == datetime(2024, 1, 8, 8, 0)


def test_year_rollover():
    assert next_run("0 0 1 1 *", datetime(2024, 12, 31, 23, 59)) == datetime(2025, 1, 1, 0, 0)


def test_day_31_skips_short_months():
    assert next_run("0 0 31 * *", datetime(2024, 4, 1)) == datetime(2024, 5, 31, 0, 0)


@pytest.mark.parametrize("expr", [
    "", "* * * *", "*/0 * * * *", "1,,2 * * * *", "* 24 * * *", "* * 0 * *", "* * 32 * *",
    "* * * 13 *", "* * * 0 *", "* * * * 8", "* * * FOO *", "* * * * MONDAY", "-1 * * * *", "1-2-3 * * * *",
])
def test_invalid_expressions_are_rejected(expr):
    with pytest.raises(ValueError):
        parse_cron(expr)


@pytest.mark.parametrize("expr", ["0 0 * * 0-6", "0 0 * * SUN-SAT", "59 23 31 12 *", "0-59/5 * * * *", "0 0 1-31/10 * *"])
def test_valid_edge_expressions_are_accepted(expr):
    parse_cron(expr)


def test_or_rule_picks_whichever_day_comes_first():
    # Both day fields restricted: the next Monday in February beats the next Feb 29.
    assert next_run("0 0 29 FEB MON", datetime(2024, 3, 1)) == datetime(2025, 2, 3, 0, 0)


def test_far_future_schedule_is_fast():
    # The description says it must not step minute by minute. The next Feb 29 after March 2028 is in 2032.
    t0 = time.perf_counter()
    result = next_run("0 0 29 2 *", datetime(2028, 3, 1))
    assert time.perf_counter() - t0 < 1.0
    assert result == datetime(2032, 2, 29, 0, 0)


# ---------------------------------------------------------------- part 2: logic checks

FIELDS = [("minute", 0, 59), ("hour", 0, 23), ("dom", 1, 31), ("month", 1, 12), ("dow", 0, 6)]
MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"]
DAYS = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"]


def gen_field(rng, kind, lo, hi):
    """One random field and the set of values it means. Day fields never get '*/n' (implementations disagree)."""
    choice = rng.random()
    def name(v):
        if kind == "month" and rng.random() < 0.3:
            return MONTHS[v - 1]
        if kind == "dow" and rng.random() < 0.3:
            return DAYS[v]
        return str(v)
    if choice < 0.25:
        return "*", set(range(lo, hi + 1)), False
    if choice < 0.40 and kind not in ("dom", "dow"):
        step = rng.randint(2, max(2, (hi - lo) // 2))
        return f"*/{step}", set(range(lo, hi + 1, step)), True
    if choice < 0.60:
        a = rng.randint(lo, hi - 1); b = rng.randint(a + 1, hi)  # one-value ranges like 6-6 are skipped (croniter mishandles them)
        if rng.random() < 0.4:
            step = rng.randint(1, max(1, (b - a)))
            return f"{name(a)}-{name(b)}/{step}", set(range(a, b + 1, step)), True
        return f"{name(a)}-{name(b)}", set(range(a, b + 1)), True
    vals = sorted(rng.sample(range(lo, hi + 1), rng.randint(1, min(4, hi - lo + 1))))
    return ",".join(name(v) for v in vals), set(vals), True


def gen_field_safe(rng, kind, lo, hi):
    """A day field that selects every value is ambiguous (restricted or not?), so it becomes '*'."""
    text, values, restricted = gen_field(rng, kind, lo, hi)
    if kind in ("dom", "dow") and restricted and values == set(range(lo, hi + 1)):
        return "*", values, False
    return text, values, restricted


def oracle(sets, restricted, after):
    """Obviously-correct search: walk day by day, then try every hour and minute of matching days."""
    mins, hours, doms, months, dows = sets
    dom_r, dow_r = restricted
    day = after.replace(hour=0, minute=0, second=0, microsecond=0)
    for _ in range(366 * 9):
        if day.month in months:
            dom_ok = day.day in doms
            dow_ok = ((day.weekday() + 1) % 7) in dows
            if dom_r and dow_r:
                ok = dom_ok or dow_ok
            else:
                ok = (dom_ok or not dom_r) and (dow_ok or not dow_r)
            if ok:
                for h in sorted(hours):
                    for m in sorted(mins):
                        t = day.replace(hour=h, minute=m)
                        if t > after:
                            return t
        day += timedelta(days=1)
    return None


def cases(n=300, seed=20261010):
    rng = random.Random(seed)
    out = []
    while len(out) < n:
        parts = [gen_field_safe(rng, k, lo, hi) for k, lo, hi in FIELDS]
        expr = " ".join(p[0] for p in parts)
        sets = [p[1] for p in parts]
        after = datetime(2024, 1, 1) + timedelta(minutes=rng.randint(0, 3 * 365 * 24 * 60), seconds=rng.randint(0, 59))
        want = oracle(sets, (parts[2][2], parts[4][2]), after)
        if want is not None:
            out.append((expr, after, want))
    return out


CASES = cases()


def test_generated_expressions_parse():
    bad = []
    for expr, _, _ in CASES:
        try:
            parse_cron(expr)
        except Exception as e:  # any crash on a valid expression counts
            bad.append(f"{expr!r}: {type(e).__name__}: {e}")
    assert not bad, f"{len(bad)} of {len(CASES)} valid expressions rejected, e.g. {bad[:3]}"


def test_generated_next_run_matches_simple_search():
    wrong = []
    for expr, after, want in CASES:
        try:
            got = next_run(expr, after)
        except Exception as e:
            got = f"{type(e).__name__}: {e}"
        if got != want:
            wrong.append(f"next_run({expr!r}, {after}) = {got}, expected {want}")
    assert not wrong, f"{len(wrong)} of {len(CASES)} wrong, e.g. {wrong[:3]}"


def test_generated_results_follow_the_rules():
    broken = []
    for expr, after, _ in CASES:
        try:
            got = next_run(expr, after)
        except Exception:
            continue  # counted by the test above
        if not (got > after and got.second == 0 and got.microsecond == 0):
            broken.append(f"{expr!r} after {after} gave {got}")
    assert not broken, f"{len(broken)} results not strictly later or not on a whole minute, e.g. {broken[:3]}"
