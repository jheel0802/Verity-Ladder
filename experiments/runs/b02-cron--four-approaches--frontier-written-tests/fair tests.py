"""B-02 tests that check only what the feature description asked for.
Removed (implementations disagree): reversed range 5-1, */1 in a day field.
Removed (not asked for): return type is CronSchedule, None input, '1/2' (not a listed form), exact message words, time zones, impossible-schedule error."""
from datetime import datetime
import pytest
from blog.triage_lab.feat_targets import next_run, parse_cron

@pytest.mark.parametrize("m", ["JAN","FEB","MAR","APR","MAY","JUN","JUL","AUG","SEP","OCT","NOV","DEC"])
def test_month_names(m):
    parse_cron(f"0 0 * {m.lower()} *")

@pytest.mark.parametrize("d", ["SUN","MON","TUE","WED","THU","FRI","SAT"])
def test_weekday_names(d):
    parse_cron(f"0 0 * * {d.lower()}")

@pytest.mark.parametrize("expr", ["* * * *","60 * * * *","* 24 * * *","* * 0 * *","* * * 13 *","* * * * 8","* * * FOO *","* * * * MONDAY","*/0 * * * *","1,,2 * * * *"])
def test_invalid_raises_valueerror(expr):
    with pytest.raises(ValueError):
        parse_cron(expr)

@pytest.mark.parametrize("after", [datetime(2024,1,1,10,30,0), datetime(2024,1,1,10,30,45,999999)])
def test_strictly_after_whole_minute(after):
    assert next_run("* * * * *", after) == datetime(2024,1,1,10,31)

def test_lists_ranges_steps_names():
    assert next_run("*/15 9-17/4 1,15 JAN,MAR MON-FRI", datetime(2024,1,2,12,59)) == datetime(2024,1,2,13,0)

def test_weekday_seven_is_sunday():
    assert next_run("0 0 * * 7", datetime(2024,1,6,23,0)) == datetime(2024,1,7,0,0)

def test_only_dom_restricted():
    assert next_run("0 9 13 * *", datetime(2024,8,12,10,0)) == datetime(2024,8,13,9,0)

def test_only_dow_restricted():
    assert next_run("0 9 * * MON", datetime(2024,8,12,10,0)) == datetime(2024,8,19,9,0)

def test_dom_or_dow():
    assert next_run("0 9 13 * MON", datetime(2024,8,12,10,0)) == datetime(2024,8,13,9,0)

def test_leap_day_years_ahead():
    assert next_run("0 0 29 FEB *", datetime(2025,3,1)) == datetime(2028,2,29,0,0)
