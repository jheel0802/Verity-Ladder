from datetime import datetime, timezone

import pytest

from blog.triage_lab.feat_targets import CronSchedule, next_run, parse_cron


def test_parse_returns_schedule_and_accepts_all_atom_forms():
    schedule = parse_cron("*/15 9-17/4 1,15 JAN-MAR MON-FRI")
    assert isinstance(schedule, CronSchedule)


@pytest.mark.parametrize(
    "month_name",
    ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"],
)
def test_parse_accepts_every_month_name_case_insensitively(month_name):
    assert isinstance(parse_cron(f"0 0 * {month_name.lower()} *"), CronSchedule)


@pytest.mark.parametrize(
    "weekday_name",
    ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"],
)
def test_parse_accepts_every_weekday_name_case_insensitively(weekday_name):
    assert isinstance(parse_cron(f"0 0 * * {weekday_name.lower()}"), CronSchedule)


@pytest.mark.parametrize(
    ("expr", "message"),
    [
        (None, "expression"),
        ("* * * *", "expression"),
        ("60 * * * *", "minute"),
        ("* 24 * * *", "hour"),
        ("* * 0 * *", "day-of-month"),
        ("* * * 13 *", "month"),
        ("* * * * 8", "day-of-week"),
        ("* * * FOO *", "month"),
        ("* * * * MONDAY", "day-of-week"),
        ("5-1 * * * *", "minute"),
        ("*/0 * * * *", "minute"),
        ("1/2 * * * *", "minute"),
        ("1,,2 * * * *", "minute"),
    ],
)
def test_parse_rejects_invalid_expressions_with_clear_field_messages(expr, message):
    with pytest.raises(ValueError, match=message):
        parse_cron(expr)


@pytest.mark.parametrize(
    "after",
    [
        datetime(2024, 1, 1, 10, 30, 0),
        datetime(2024, 1, 1, 10, 30, 45, 999999),
    ],
)
def test_next_run_is_strictly_after_and_returns_a_whole_minute(after):
    assert next_run("* * * * *", after) == datetime(2024, 1, 1, 10, 31)


def test_next_run_preserves_timezone():
    after = datetime(2024, 1, 1, 10, 30, 45, tzinfo=timezone.utc)
    assert next_run("* * * * *", after) == datetime(2024, 1, 1, 10, 31, tzinfo=timezone.utc)


def test_next_run_supports_lists_ranges_steps_and_month_names():
    after = datetime(2024, 1, 2, 12, 59)  # Tuesday
    assert next_run("*/15 9-17/4 1,15 JAN,MAR MON-FRI", after) == datetime(2024, 1, 2, 13, 0)


def test_weekday_seven_means_sunday():
    after = datetime(2024, 1, 6, 23, 0)  # Saturday
    assert next_run("0 0 * * 7", after) == datetime(2024, 1, 7, 0, 0)


def test_only_restricted_day_of_month_must_match():
    after = datetime(2024, 8, 12, 10, 0)  # Monday
    assert next_run("0 9 13 * *", after) == datetime(2024, 8, 13, 9, 0)


def test_only_restricted_day_of_week_must_match():
    after = datetime(2024, 8, 12, 10, 0)  # Monday
    assert next_run("0 9 * * MON", after) == datetime(2024, 8, 19, 9, 0)


def test_restricted_day_of_month_and_weekday_use_or_semantics():
    after = datetime(2024, 8, 12, 10, 0)  # Monday; next day is the 13th
    assert next_run("0 9 13 * MON", after) == datetime(2024, 8, 13, 9, 0)


def test_day_field_selecting_every_value_is_unrestricted():
    after = datetime(2024, 8, 13, 10, 0)
    assert next_run("0 9 13 * */1", after) == datetime(2024, 9, 13, 9, 0)


def test_next_run_finds_leap_day_years_ahead():
    after = datetime(2025, 3, 1, 0, 0)
    assert next_run("0 0 29 FEB *", after) == datetime(2028, 2, 29, 0, 0)


def test_next_run_rejects_calendar_schedule_that_can_never_match():
    with pytest.raises(ValueError, match="no matching"):
        next_run("0 0 31 FEB *", datetime(2024, 1, 1))
