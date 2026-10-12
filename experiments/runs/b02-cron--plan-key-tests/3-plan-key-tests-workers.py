"""AI Triage lab: empty file for "Build feature". Open this file, right-click, Build feature in this file.
Not part of the bug hunt. See TRIAGE_ERRORS.md (Build a feature)."""
from __future__ import annotations
import calendar
from datetime import datetime, timedelta
from typing import FrozenSet, Iterable, Tuple


# --------------------------------------------------------------------------- #
# Helper data for month and weekday name conversion
# --------------------------------------------------------------------------- #
_MONTH_NAME_MAP = {
    name: idx
    for idx, name in enumerate(
        ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"],
        start=1,
    )
}
_WEEKDAY_NAME_MAP = {
    name: idx
    for idx, name in enumerate(
        ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"]
    )
}
# --------------------------------------------------------------------------- #
# CronSchedule data class
# --------------------------------------------------------------------------- #
class CronSchedule:
    __slots__ = (
        "minutes",
        "hours",
        "days_of_month",
        "months",
        "days_of_week",
        "day_of_month_restricted",
        "day_of_week_restricted",
    )

    def __init__(
        self,
        minutes: FrozenSet[int],
        hours: FrozenSet[int],
        days_of_month: FrozenSet[int],
        months: FrozenSet[int],
        days_of_week: FrozenSet[int],
        *,
        day_of_month_restricted: bool,
        day_of_week_restricted: bool,
    ) -> None:
        self.minutes = minutes
        self.hours = hours
        self.days_of_month = days_of_month
        self.months = months
        self.days_of_week = days_of_week
        self.day_of_month_restricted = day_of_month_restricted
        self.day_of_week_restricted = day_of_week_restricted

    # ------------------------------------------------------------------- #
    # Matching a datetime against the schedule
    # ------------------------------------------------------------------- #
    def matches(self, value: datetime) -> bool:
        if value.minute not in self.minutes:
            return False
        if value.hour not in self.hours:
            return False
        if value.month not in self.months:
            return False

        dom_match = (
            (value.day in self.days_of_month)
            if self.day_of_month_restricted
            else True
        )
        # Convert Python weekday (Mon=0) to cron weekday (Sun=0)
        dow = (value.weekday() + 1) % 7
        dow_match = (
            (dow in self.days_of_week)
            if self.day_of_week_restricted
            else True
        )

        if self.day_of_month_restricted and self.day_of_week_restricted:
            return dom_match or dow_match
        return dom_match and dow_match

    # ------------------------------------------------------------------- #
    # Find the next datetime strictly after `after`
    # ------------------------------------------------------------------- #
    def next_after(self, after: datetime) -> datetime:
        # Discard seconds/microseconds and step one minute forward to be strictly after
        start = after.replace(second=0, microsecond=0) + timedelta(minutes=1)

        for year in range(start.year, 10000):
            for month in sorted(self.months):
                if year == start.year and month < start.month:
                    continue
                max_day = calendar.monthrange(year, month)[1]

                # Build list of candidate days respecting OR/AND logic
                candidate_days = []
                for day in range(1, max_day + 1):
                    dom_ok = (day in self.days_of_month) if self.day_of_month_restricted else True
                    dow = (datetime(year, month, day).weekday() + 1) % 7
                    dow_ok = (dow in self.days_of_week) if self.day_of_week_restricted else True

                    if self.day_of_month_restricted and self.day_of_week_restricted:
                        if not (dom_ok or dow_ok):
                            continue
                    else:
                        if not (dom_ok and dow_ok):
                            continue
                    candidate_days.append(day)

                if not candidate_days:
                    continue

                for day in candidate_days:
                    if year == start.year and month == start.month and day < start.day:
                        continue
                    for hour in sorted(self.hours):
                        if (
                            year == start.year
                            and month == start.month
                            and day == start.day
                            and hour < start.hour
                        ):
                            continue
                        for minute in sorted(self.minutes):
                            cand = datetime(
                                year,
                                month,
                                day,
                                hour,
                                minute,
                                tzinfo=after.tzinfo,
                            )
                            if cand > after:
                                return cand
        raise ValueError("cron schedule has no future matching time")


# --------------------------------------------------------------------------- #
# Parsing utilities
# --------------------------------------------------------------------------- #
def _expand_range(
    start: int, end: int, step: int, field_min: int, field_max: int, field_name: str
) -> Iterable[int]:
    if step <= 0:
        raise ValueError(f"invalid {field_name} field: step must be positive")
    if start < field_min or end > field_max or start > end:
        raise ValueError(f"invalid {field_name} field: range out of bounds")
    return range(start, end + 1, step)


def _token_to_numbers(
    token: str,
    field_name: str,
    field_min: int,
    field_max: int,
    name_map: dict[str, int] | None,
) -> Iterable[int]:
    # Handle step syntax
    if "/" in token:
        base, step_str = token.split("/", 1)
        if not step_str.isdigit():
            raise ValueError(f"invalid {field_name} field: {token!r}")
        step = int(step_str)
        if step <= 0:
            raise ValueError(f"invalid {field_name} field: {token!r}")

        # base can be * or a-b
        if base == "*":
            return _expand_range(field_min, field_max, step, field_min, field_max, field_name)
        if "-" in base:
            lo_str, hi_str = base.split("-", 1)
            lo = _value_from_str(lo_str, field_name, name_map)
            hi = _value_from_str(hi_str, field_name, name_map)
            return _expand_range(lo, hi, step, field_min, field_max, field_name)
        raise ValueError(f"invalid {field_name} field: {token!r}")

    # No step
    if token == "*":
        return range(field_min, field_max + 1)
    if "-" in token:
        lo_str, hi_str = token.split("-", 1)
        lo = _value_from_str(lo_str, field_name, name_map)
        hi = _value_from_str(hi_str, field_name, name_map)
        if lo > hi:
            raise ValueError(f"invalid {field_name} field: {token!r}")
        return range(lo, hi + 1)
    # Single value
    val = _value_from_str(token, field_name, name_map)
    return (val,)


def _value_from_str(
    s: str, field_name: str, name_map: dict[str, int] | None
) -> int:
    s_up = s.upper()
    if name_map and s_up in name_map:
        return name_map[s_up]
    if s.isdigit():
        return int(s)
    raise ValueError(f"invalid {field_name} field: {s!r}")


def _parse_field(
    field_str: str,
    field_name: str,
    field_min: int,
    field_max: int,
    name_map: dict[str, int] | None = None,
) -> Tuple[FrozenSet[int], bool]:
    tokens = field_str.split(",")
    result: set[int] = set()
    for token in tokens:
        token = token.strip()
        if not token:
            raise ValueError(f"invalid {field_name} field: {token!r}")
        try:
            numbers = _token_to_numbers(token, field_name, field_min, field_max, name_map)
        except ValueError as exc:
            # Ensure the message contains the original token representation
            raise ValueError(f"invalid {field_name} field: {token!r}") from None
        result.update(numbers)

    restricted = not (len(result) == (field_max - field_min + 1))
    return frozenset(result), restricted


# --------------------------------------------------------------------------- #
# Public API
# --------------------------------------------------------------------------- #
def parse_cron(expr: str) -> CronSchedule:
    if not isinstance(expr, str):
        raise ValueError("cron expression must be a string")
    parts = expr.strip().split()
    if len(parts) != 5:
        raise ValueError("cron expression must contain exactly 5 fields")

    minute_str, hour_str, dom_str, month_str, dow_str = parts

    minutes, _ = _parse_field(minute_str, "minute", 0, 59)
    hours, _ = _parse_field(hour_str, "hour", 0, 23)
    days_of_month, dom_restricted = _parse_field(dom_str, "day-of-month", 1, 31)
    months, _ = _parse_field(
        month_str, "month", 1, 12, name_map=_MONTH_NAME_MAP
    )
    days_of_week_raw, dow_restricted = _parse_field(
        dow_str, "day-of-week", 0, 7, name_map=_WEEKDAY_NAME_MAP
    )
    # Normalize weekday 7 to 0 (Sunday)
    days_of_week = frozenset({0 if d == 7 else d for d in days_of_week_raw})

    return CronSchedule(
        minutes,
        hours,
        days_of_month,
        months,
        days_of_week,
        day_of_month_restricted=dom_restricted,
        day_of_week_restricted=dow_restricted,
    )


def next_run(expr: str, after: datetime) -> datetime:
    if not isinstance(after, datetime):
        raise TypeError("after must be a datetime")
    schedule = parse_cron(expr)
    return schedule.next_after(after)
