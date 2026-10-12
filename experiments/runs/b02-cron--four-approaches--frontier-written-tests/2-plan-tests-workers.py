"""AI Triage lab: empty file for "Build feature". Open this file, right-click, Build feature in this file.
Not part of the bug hunt. See TRIAGE_ERRORS.md (Build a feature)."""
from __future__ import annotations
import calendar
from datetime import datetime, timedelta
from typing import FrozenSet


# ----------------------------------------------------------------------
# Helper mappings
# ----------------------------------------------------------------------
_MONTH_MAP = {
    name: i
    for i, name in enumerate(
        ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"],
        start=1,
    )
}
_DOW_MAP = {name: i for i, name in enumerate(["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"])}


# ----------------------------------------------------------------------
# CronSchedule class
# ----------------------------------------------------------------------
class CronSchedule:
    __slots__ = (
        "minute_set",
        "hour_set",
        "dom_set",
        "month_set",
        "dow_set",
        "dom_unrestricted",
        "dow_unrestricted",
    )

    def __init__(
        self,
        minute_set: FrozenSet[int],
        hour_set: FrozenSet[int],
        dom_set: FrozenSet[int],
        month_set: FrozenSet[int],
        dow_set: FrozenSet[int],
    ) -> None:
        self.minute_set = minute_set
        self.hour_set = hour_set
        self.dom_set = dom_set
        self.month_set = month_set
        self.dow_set = dow_set
        self.dom_unrestricted = dom_set == frozenset(range(1, 32))
        self.dow_unrestricted = dow_set == frozenset(range(0, 7))


# ----------------------------------------------------------------------
# Parsing utilities
# ----------------------------------------------------------------------
def _token_to_int(tok: str, name_map: dict[str, int] | None) -> int:
    if name_map is not None:
        upper = tok.upper()
        if upper in name_map:
            return name_map[upper]
    if tok.isdigit():
        return int(tok)
    raise ValueError


def _parse_field(
    field: str,
    name: str,
    min_val: int,
    max_val: int,
    name_map: dict[str, int] | None = None,
) -> FrozenSet[int]:
    if field == "":
        raise ValueError(name)
    result: set[int] = set()
    atoms = field.split(",")
    for atom in atoms:
        if atom == "":
            raise ValueError(name)

        # step handling
        if "/" in atom:
            base, step_str = atom.split("/", 1)
            if not step_str.isdigit() or int(step_str) <= 0:
                raise ValueError(name)
            step = int(step_str)

            if base == "*":
                start, end = min_val, max_val
            else:
                if "-" not in base:
                    raise ValueError(name)
                start_tok, end_tok = base.split("-", 1)
                try:
                    start = _token_to_int(start_tok, name_map)
                    end = _token_to_int(end_tok, name_map)
                except ValueError:
                    raise ValueError(name)
                if start > end:
                    raise ValueError(name)
                if start < min_val or end > max_val:
                    raise ValueError(name)

            result.update(range(start, end + 1, step))
            continue

        # range handling
        if "-" in atom:
            start_tok, end_tok = atom.split("-", 1)
            try:
                start = _token_to_int(start_tok, name_map)
                end = _token_to_int(end_tok, name_map)
            except ValueError:
                raise ValueError(name)
            if start > end:
                raise ValueError(name)
            if start < min_val or end > max_val:
                raise ValueError(name)
            result.update(range(start, end + 1))
            continue

        # wildcard
        if atom == "*":
            result.update(range(min_val, max_val + 1))
            continue

        # single value
        try:
            val = _token_to_int(atom, name_map)
        except ValueError:
            raise ValueError(name)
        if val < min_val or val > max_val:
            raise ValueError(name)
        result.add(val)

    return frozenset(result)


# ----------------------------------------------------------------------
# Public API
# ----------------------------------------------------------------------
def parse_cron(expr: str) -> CronSchedule:
    if not isinstance(expr, str):
        raise ValueError("expression")
    parts = expr.split()
    if len(parts) != 5:
        raise ValueError("expression")

    minute_str, hour_str, dom_str, month_str, dow_str = parts

    minute_set = _parse_field(minute_str, "minute", 0, 59)
    hour_set = _parse_field(hour_str, "hour", 0, 23)
    dom_set = _parse_field(dom_str, "day-of-month", 1, 31)
    month_set = _parse_field(month_str, "month", 1, 12, _MONTH_MAP)

    dow_set = _parse_field(dow_str, "day-of-week", 0, 7, _DOW_MAP)
    # normalize Sunday 7 -> 0
    if 7 in dow_set:
        dow_set = frozenset({0}) | frozenset(v for v in dow_set if v != 7)

    return CronSchedule(minute_set, hour_set, dom_set, month_set, dow_set)


def next_run(expr: str, after: datetime) -> datetime:
    schedule = parse_cron(expr)

    # start strictly after `after`, dropping seconds/microseconds
    start = (after.replace(second=0, microsecond=0) + timedelta(minutes=1)).replace(tzinfo=after.tzinfo)

    year = start.year
    # safety upper bound
    MAX_YEAR = 2100

    while year <= MAX_YEAR:
        months = sorted(schedule.month_set)
        for month in months:
            if year == start.year and month < start.month:
                continue

            _, days_in_month = calendar.monthrange(year, month)

            for day in range(1, days_in_month + 1):
                if year == start.year and month == start.month and day < start.day:
                    continue

                # day-of-month / day-of-week matching
                dom_match = day in schedule.dom_set
                # Python weekday: Monday=0 ... Sunday=6 -> convert to 0=Sun
                py_weekday = datetime(year, month, day).weekday()
                dow = (py_weekday + 1) % 7
                dow_match = dow in schedule.dow_set

                if schedule.dom_unrestricted and schedule.dow_unrestricted:
                    day_ok = True
                elif schedule.dom_unrestricted:
                    day_ok = dow_match
                elif schedule.dow_unrestricted:
                    day_ok = dom_match
                else:
                    day_ok = dom_match or dow_match

                if not day_ok:
                    continue

                # hour loop
                for hour in sorted(schedule.hour_set):
                    if (
                        year == start.year
                        and month == start.month
                        and day == start.day
                        and hour < start.hour
                    ):
                        continue

                    # minute loop
                    for minute in sorted(schedule.minute_set):
                        if (
                            year == start.year
                            and month == start.month
                            and day == start.day
                            and hour == start.hour
                            and minute < start.minute
                        ):
                            continue
                        return datetime(
                            year, month, day, hour, minute, tzinfo=after.tzinfo
                        )
        year += 1

    raise ValueError("no matching")
