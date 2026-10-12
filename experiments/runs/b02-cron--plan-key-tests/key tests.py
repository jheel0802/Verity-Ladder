# test_feat_targets_key.py
from datetime import datetime

import pytest

from blog.triage_lab.feat_targets import next_run, parse_cron


def test_invalid_step_has_exact_clear_error():
    with pytest.raises(ValueError, match=r"^invalid minute field: '\*/0'$"):
        parse_cron("*/0 * * * *")


def test_day_of_month_and_weekday_are_or_when_both_restricted():
    assert next_run("0 0 13 * MON", datetime(2024, 6, 11)) == datetime(2024, 6, 13)
    assert next_run("0 0 13 * MON", datetime(2024, 6, 13)) == datetime(2024, 6, 17)


def test_full_wildcard_day_field_does_not_make_weekday_or_every_day():
    assert next_run("0 0 * * MON", datetime(2024, 6, 11)) == datetime(2024, 6, 17)


def test_strictly_after_discards_seconds_and_rolls_to_next_matching_minute():
    assert next_run("0 * * * *", datetime(2024, 1, 1, 12, 0, 59)) == datetime(2024, 1, 1, 13)


def test_weekday_seven_is_sunday_and_names_are_accepted():
    assert next_run("0 9 * JAN 7", datetime(2024, 1, 6, 9)) == datetime(2024, 1, 7, 9)


def test_finds_leap_day_across_nonleap_century_without_minute_scanning():
    assert next_run("0 0 29 FEB *", datetime(2097, 3, 1)) == datetime(2104, 2, 29)
