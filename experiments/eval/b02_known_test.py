"""B-02 known tests: the project's own test suite. Models may see these.
Main behaviour only, the way a developer would test it. Written from the feature description, before any model ran."""
from datetime import datetime

import pytest

from blog.triage_lab.feat_targets import next_run, parse_cron


def test_parses_a_typical_expression():
    parse_cron("*/15 9-17 * * MON-FRI")


@pytest.mark.parametrize("expr", ["60 * * * *", "* * *", "* * * * * *", "abc * * * *"])
def test_invalid_expressions_raise_valueerror(expr):
    with pytest.raises(ValueError):
        parse_cron(expr)


def test_every_minute_is_strictly_after():
    assert next_run("* * * * *", datetime(2024, 3, 5, 10, 30)) == datetime(2024, 3, 5, 10, 31)


def test_daily_at_fixed_time():
    assert next_run("30 9 * * *", datetime(2024, 3, 5, 10, 0)) == datetime(2024, 3, 6, 9, 30)


def test_month_names():
    assert next_run("0 12 1 JUN *", datetime(2024, 3, 5)) == datetime(2024, 6, 1, 12, 0)


def test_only_day_of_month():
    assert next_run("0 9 13 * *", datetime(2024, 8, 12, 10, 0)) == datetime(2024, 8, 13, 9, 0)


def test_only_day_of_week():
    assert next_run("0 9 * * MON", datetime(2024, 8, 12, 10, 0)) == datetime(2024, 8, 19, 9, 0)


def test_leap_day_years_ahead():
    assert next_run("0 0 29 FEB *", datetime(2025, 3, 1)) == datetime(2028, 2, 29, 0, 0)
