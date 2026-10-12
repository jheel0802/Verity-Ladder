import datetime
import pytest

from blog.triage_lab.feat_targets import parse_cron, next_run, CronSchedule


def test_every_minute():
    expr = "* * * * *"
    after = datetime.datetime(2023, 5, 10, 12, 34, 45)
    nxt = next_run(expr, after)
    assert nxt == datetime.datetime(2023, 5, 10, 12, 35)


def test_range_and_list():
    expr = "0,30 9-17/2 * * MON,WED,FRI"
    after = datetime.datetime(2023, 6, 5, 9, 0)  # Monday
    nxt = next_run(expr, after)
    # 9:30 on the same Monday
    assert nxt == datetime.datetime(2023, 6, 5, 9, 30)


def test_month_and_day_names():
    expr = "0 0 1 JAN *"
    after = datetime.datetime(2023, 12, 31, 23, 59)
    nxt = next_run(expr, after)
    assert nxt == datetime.datetime(2024, 1, 1, 0, 0)


def test_steps_and_even_hours():
    expr = "*/15 */2 * * *"
    after = datetime.datetime(2023, 6, 1, 1, 7)
    nxt = next_run(expr, after)
    # next allowed hour is 2, minute resets to 0
    assert nxt == datetime.datetime(2023, 6, 1, 2, 0)


def test_dom_vs_dow():
    # 13th of month OR Friday
    expr = "0 0 13 * 5"
    after = datetime.datetime(2023, 4, 13, 0, 0)  # Thursday 13th
    nxt = next_run(expr, after)
    # Next Friday is 2023-04-14
    assert nxt == datetime.datetime(2023, 4, 14, 0, 0)


def test_leap_year_feb29():
    expr = "0 0 29 2 *"
    after = datetime.datetime(2023, 1, 1, 0, 0)
    nxt = next_run(expr, after)
    assert nxt == datetime.datetime(2024, 2, 29, 0, 0)


def test_invalid_minute():
    with pytest.raises(ValueError):
        parse_cron("61 * * * *")


def test_invalid_month_name():
    with pytest.raises(ValueError):
        parse_cron("0 0 * * FOO")
