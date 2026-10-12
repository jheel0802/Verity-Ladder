from datetime import datetime

import pytest

from blog.triage_lab.feat_targets import parse_cron, next_run


def test_parse_valid_expression():
    # typical expression with ranges, steps and names
    expr = "*/15 9-17 * * MON-FRI"
    schedule = parse_cron(expr)
    assert 0 in schedule["minute"]
    assert 15 in schedule["minute"]
    assert 9 in schedule["hour"]
    assert 17 in schedule["hour"]
    assert schedule["dow"] == {1, 2, 3, 4, 5}  # Mon‑Fri


@pytest.mark.parametrize(
    "expr",
    [
        "60 * * * *",          # minute out of range
        "* * * * * *",         # too many fields
        "* * *",               # too few fields
        "abc * * * *",         # non‑numeric token
        "*/0 * * * *",         # zero step
    ],
)
def test_parse_invalid_expressions_raise(expr):
    with pytest.raises(ValueError):
        parse_cron(expr)


def test_every_minute_strictly_after():
    after = datetime(2024, 3, 5, 10, 30, 45)
    assert next_run("* * * * *", after) == datetime(2024, 3, 5, 10, 31)


def test_daily_fixed_time():
    after = datetime(2024, 3, 5, 10, 0)
    assert next_run("30 9 * * *", after) == datetime(2024, 3, 6, 9, 30)


def test_month_and_dow_names_or_semantics():
    # DOM=1 (June 1) matches even though DOW=MON does not.
    after = datetime(2024, 5, 31, 23, 59)
    assert next_run("0 12 1 JUN MON", after) == datetime(2024, 6, 1, 12, 0)

    # After June 1, the next matching day is the following Monday (June 3)
    after2 = datetime(2024, 6, 1, 13, 0)
    assert next_run("0 12 1 JUN MON", after2) == datetime(2024, 6, 3, 12, 0)


def test_leap_day_future():
    after = datetime(2025, 3, 1)
    assert next_run("0 0 29 FEB *", after) == datetime(2028, 2, 29, 0, 0)


def test_step_and_range():
    # Every 30 minutes, between 8‑10am, on the 15th of any month
    expr = "0,30 8-10 15 * *"
    after = datetime(2024, 1, 14, 23, 59)
    assert next_run(expr, after) == datetime(2024, 1, 15, 8, 0)

    after2 = datetime(2024, 1, 15, 8, 5)
    assert next_run(expr, after2) == datetime(2024, 1, 15, 8, 30)


def test_list_and_single_values():
    expr = "0 9 1,15 * *"
    after = datetime(2024, 1, 1, 8, 0)
    # day 1 matches
    assert next_run(expr, after) == datetime(2024, 1, 1, 9, 0)

    after2 = datetime(2024, 1, 2, 0, 0)
    # next matching day is the 15th
    assert next_run(expr, after2) == datetime(2024, 1, 15, 9, 0)
