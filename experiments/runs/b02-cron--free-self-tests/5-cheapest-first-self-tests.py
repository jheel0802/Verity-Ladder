"""AI Triage lab: empty file for "Build feature". Open this file, right-click, Build feature in this file.
Not part of the bug hunt. See TRIAGE_ERRORS.md (Build a feature)."""
import datetime
import calendar
import re
from typing import Set, List, Tuple


# Mapping for month and weekday names
_MONTH_MAP = {
    "JAN": 1, "FEB": 2, "MAR": 3, "APR": 4, "MAY": 5, "JUN": 6,
    "JUL": 7, "AUG": 8, "SEP": 9, "OCT": 10, "NOV": 11, "DEC": 12,
}
_WEEKDAY_MAP = {
    "SUN": 0, "MON": 1, "TUE": 2, "WED": 3, "THU": 4, "FRI": 5, "SAT": 6,
}


class CronSchedule:
    """Container for a parsed cron expression."""

    def __init__(
        self,
        minute: Set[int],
        hour: Set[int],
        dom: Set[int],
        month: Set[int],
        dow: Set[int],
    ):
        self.minute = minute
        self.hour = hour
        self.dom = dom
        self.month = month
        self.dow = dow

        # helpers to know if a field is unrestricted
        self._all_minute = len(minute) == 60
        self._all_hour = len(hour) == 24
        self._all_dom = len(dom) == 31
        self._all_month = len(month) == 12
        self._all_dow = len(dow) == 7

    # --------------------------------------------------------------------- #
    # Day matching follows the standard cron rule:
    #   * if both DOM and DOW are "*", any day matches.
    #   * if one of them is "*", the other must match.
    #   * otherwise a day matches if either field matches.
    # --------------------------------------------------------------------- #
    def _day_matches(self, year: int, month: int, day: int) -> bool:
        dom_match = day in self.dom
        # Python weekday: Monday=0 ... Sunday=6 ; cron: Sunday=0
        py_weekday = datetime.date(year, month, day).weekday()
        cron_dow = (py_weekday + 1) % 7
        dow_match = cron_dow in self.dow

        if self._all_dom and self._all_dow:
            return True
        if self._all_dom:
            return dow_match
        if self._all_dow:
            return dom_match
        return dom_match or dow_match

    # --------------------------------------------------------------------- #
    # Fast forward helpers
    # --------------------------------------------------------------------- #
    def _next_month(self, year: int, month: int) -> Tuple[int, int]:
        """Return (year, month) of the next allowed month (including current)."""
        months = sorted(self.month)
        for m in months:
            if m > month:
                return year, m
        # wrap to next year
        return year + 1, months[0]

    def _next_day(self, year: int, month: int, day: int) -> Tuple[int, int, int]:
        """Return the next day (year, month, day) that satisfies the day rule."""
        while True:
            max_day = calendar.monthrange(year, month)[1]
            if day > max_day:
                # move to first day of next allowed month
                year, month = self._next_month(year, month)
                day = 1
                continue
            if self._day_matches(year, month, day):
                return year, month, day
            day += 1

    def _next_hour(self, hour: int) -> int:
        """Return the next allowed hour >= hour, or -1 if none in this day."""
        hours = sorted(self.hour)
        for h in hours:
            if h >= hour:
                return h
        return -1

    def _next_minute(self, minute: int) -> int:
        """Return the next allowed minute >= minute, or -1 if none in this hour."""
        minutes = sorted(self.minute)
        for m in minutes:
            if m >= minute:
                return m
        return -1


def _parse_field(
    token: str,
    min_val: int,
    max_val: int,
    name_map: dict = None,
    field_name: str = "",
) -> Set[int]:
    """Parse a single cron field token into a set of integers."""
    result: Set[int] = set()
    token = token.upper()

    def value_of(v: str) -> int:
        if name_map and v in name_map:
            return name_map[v]
        try:
            return int(v)
        except ValueError:
            raise ValueError(f"Invalid token '{v}' in {field_name}")

    parts = token.split(",")
    for part in parts:
        if part == "*":
            result.update(range(min_val, max_val + 1))
            continue

        if "/" in part:
            base, step_str = part.split("/", 1)
            step = int(step_str)
            if step <= 0:
                raise ValueError(f"Step must be > 0 in {field_name}")
            if base == "*":
                start, end = min_val, max_val
            elif "-" in base:
                a, b = base.split("-", 1)
                start, end = value_of(a), value_of(b)
            else:
                start = end = value_of(base)
            if start > end:
                raise ValueError(f"Invalid range {start}-{end} in {field_name}")
            for v in range(start, end + 1, step):
                if not (min_val <= v <= max_val):
                    raise ValueError(f"Value {v} out of range in {field_name}")
                result.add(v)
            continue

        if "-" in part:
            a, b = part.split("-", 1)
            start, end = value_of(a), value_of(b)
            if start > end:
                raise ValueError(f"Invalid range {start}-{end} in {field_name}")
            for v in range(start, end + 1):
                if not (min_val <= v <= max_val):
                    raise ValueError(f"Value {v} out of range in {field_name}")
                result.add(v)
            continue

        # single value
        v = value_of(part)
        if not (min_val <= v <= max_val):
            raise ValueError(f"Value {v} out of range in {field_name}")
        result.add(v)

    return result


def parse_cron(expr: str) -> CronSchedule:
    """Parse a 5‑field cron expression and return a CronSchedule."""
    fields = expr.strip().split()
    if len(fields) != 5:
        raise ValueError("Cron expression must have exactly 5 fields")

    minute = _parse_field(fields[0], 0, 59, field_name="minute")
    hour = _parse_field(fields[1], 0, 23, field_name="hour")
    dom = _parse_field(fields[2], 1, 31, field_name="day-of-month")
    month = _parse_field(fields[3], 1, 12, _MONTH_MAP, "month")
    dow = _parse_field(fields[4], 0, 6, _WEEKDAY_MAP, "day-of-week")
    # accept both 0 and 7 for Sunday
    if 7 in dow:
        dow.add(0)
        dow.discard(7)

    return CronSchedule(minute, hour, dom, month, dow)


def next_run(expr: str, after: datetime.datetime) -> datetime.datetime:
    """Return the first datetime matching *expr* strictly after *after*."""
    schedule = parse_cron(expr)

    # Drop seconds/microseconds and move to the next minute
    cur = after.replace(second=0, microsecond=0) + datetime.timedelta(minutes=1)

    while True:
        # ---- month -------------------------------------------------------
        if cur.month not in schedule.month:
            year, month = schedule._next_month(cur.year, cur.month)
            cur = cur.replace(year=year, month=month, day=1, hour=0, minute=0)
            continue

        # ---- day ---------------------------------------------------------
        max_day = calendar.monthrange(cur.year, cur.month)[1]
        if cur.day > max_day:
            # overflow to next month
            year, month = schedule._next_month(cur.year, cur.month)
            cur = cur.replace(year=year, month=month, day=1, hour=0, minute=0)
            continue

        if not schedule._day_matches(cur.year, cur.month, cur.day):
            # move to next matching day
            y, m, d = schedule._next_day(cur.year, cur.month, cur.day + 1)
            cur = cur.replace(year=y, month=m, day=d, hour=0, minute=0)
            continue

        # ---- hour ---------------------------------------------------------
        next_h = schedule._next_hour(cur.hour)
        if next_h == -1:
            # no hour left today → next day
            y, m, d = schedule._next_day(cur.year, cur.month, cur.day + 1)
            cur = cur.replace(year=y, month=m, day=d, hour=0, minute=0)
            continue
        if next_h != cur.hour:
            cur = cur.replace(hour=next_h, minute=0)

        # ---- minute -------------------------------------------------------
        next_m = schedule._next_minute(cur.minute)
        if next_m == -1:
            # no minute left this hour → next hour
            cur += datetime.timedelta(hours=1)
            cur = cur.replace(minute=0)
            continue
        cur = cur.replace(minute=next_m)

        # All fields match now
        return cur
