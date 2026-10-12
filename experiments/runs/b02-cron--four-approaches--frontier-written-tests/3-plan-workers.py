"""AI Triage lab: empty file for "Build feature". Open this file, right-click, Build feature in this file.
Not part of the bug hunt. See TRIAGE_ERRORS.md (Build a feature)."""
import calendar
from datetime import datetime, timedelta
from typing import Iterable, Set, Tuple


class CronSchedule:
    """Validated five‑field cron schedule."""

    __slots__ = (
        "minutes",
        "hours",
        "doms",
        "months",
        "dows",
        "unrestricted_dom",
        "unrestricted_dow",
    )

    def __init__(
        self,
        minutes: Set[int],
        hours: Set[int],
        doms: Set[int],
        months: Set[int],
        dows: Set[int],
        unrestricted_dom: bool,
        unrestricted_dow: bool,
    ) -> None:
        self.minutes = minutes
        self.hours = hours
        self.doms = doms
        self.months = months
        self.dows = dows
        self.unrestricted_dom = unrestricted_dom
        self.unrestricted_dow = unrestricted_dow

    def _day_matches(self, year: int, month: int, day: int) -> bool:
        """Return True if the day satisfies the DOM/DOW rule."""
        if self.unrestricted_dom and self.unrestricted_dow:
            return True

        dom_ok = self.unrestricted_dom or day in self.doms
        # Convert Python weekday (Mon=0) to cron weekday (Sun=0, Sat=6)
        py_wd = datetime(year, month, day).weekday()
        cron_wd = (py_wd + 1) % 7
        dow_ok = self.unrestricted_dow or cron_wd in self.dows
        return dom_ok or dow_ok


def _parse_field(
    token: str,
    min_val: int,
    max_val: int,
    name_map: dict[str, int] | None = None,
) -> Tuple[Set[int], bool]:
    """Parse a single cron field token.

    Returns a tuple (allowed_values, unrestricted_flag).  unrestricted_flag is True
    when the token is exactly '*'.
    """
    token = token.strip()
    if token == "*":
        return set(range(min_val, max_val + 1)), True

    result: Set[int] = set()
    unrestricted = False

    parts = token.split(",")
    if any(p == "" for p in parts):
        raise ValueError("empty list element in field")

    for part in parts:
        if "/" in part:
            base, step_str = part.split("/", 1)
            if not step_str.isdigit() or int(step_str) <= 0:
                raise ValueError(f"invalid step value '{step_str}'")
            step = int(step_str)
        else:
            base, step = part, 1

        if base == "*":
            start, end = min_val, max_val
        elif "-" in base:
            start_str, end_str = base.split("-", 1)
            start = _value_from_token(start_str, name_map, min_val, max_val)
            end = _value_from_token(end_str, name_map, min_val, max_val)
            if start > end:
                raise ValueError(f"reversed range '{base}'")
        else:
            val = _value_from_token(base, name_map, min_val, max_val)
            start, end = val, val

        for v in range(start, end + 1, step):
            if v < min_val or v > max_val:
                raise ValueError(f"value {v} out of range [{min_val}-{max_val}]")
            result.add(v)

    return result, unrestricted


def _value_from_token(
    token: str,
    name_map: dict[str, int] | None,
    min_val: int,
    max_val: int,
) -> int:
    token_up = token.upper()
    if name_map and token_up in name_map:
        return name_map[token_up]
    if token.isdigit():
        val = int(token)
        if not (min_val <= val <= max_val):
            raise ValueError(f"value {val} out of range [{min_val}-{max_val}]")
        return val
    raise ValueError(f"invalid token '{token}'")


def parse_cron(expr: str) -> CronSchedule:
    if not isinstance(expr, str):
        raise ValueError("cron expression must be a string")
    expr = expr.strip()
    if not expr:
        raise ValueError("cron expression is empty")
    fields = expr.split()
    if len(fields) != 5:
        raise ValueError(f"expected 5 fields, got {len(fields)}")

    month_names = {
        "JAN": 1,
        "FEB": 2,
        "MAR": 3,
        "APR": 4,
        "MAY": 5,
        "JUN": 6,
        "JUL": 7,
        "AUG": 8,
        "SEP": 9,
        "OCT": 10,
        "NOV": 11,
        "DEC": 12,
    }
    dow_names = {
        "SUN": 0,
        "MON": 1,
        "TUE": 2,
        "WED": 3,
        "THU": 4,
        "FRI": 5,
        "SAT": 6,
    }

    minute_set, _ = _parse_field(fields[0], 0, 59)
    hour_set, _ = _parse_field(fields[1], 0, 23)
    dom_set, unrestricted_dom = _parse_field(fields[2], 1, 31)
    month_set, _ = _parse_field(fields[3], 1, 12, month_names)
    dow_set, unrestricted_dow = _parse_field(fields[4], 0, 7, dow_names)

    # Normalize Sunday 7 to 0
    if 7 in dow_set:
        dow_set.discard(7)
        dow_set.add(0)

    return CronSchedule(
        minutes=minute_set,
        hours=hour_set,
        doms=dom_set,
        months=month_set,
        dows=dow_set,
        unrestricted_dom=unrestricted_dom,
        unrestricted_dow=unrestricted_dow,
    )


def next_run(expr: str, after: datetime) -> datetime:
    if not isinstance(after, datetime):
        raise ValueError("after must be a datetime instance")
    schedule = parse_cron(expr)

    # Truncate seconds/microseconds and move to the next minute
    current = after.replace(second=0, microsecond=0) + timedelta(minutes=1)

    while True:
        if current.year > datetime.max.year:
            raise ValueError("no matching datetime before datetime.max")

        # ---- month ----
        if current.month not in schedule.months:
            # find next allowed month
            later_months = sorted(m for m in schedule.months if m > current.month)
            if later_months:
                current = current.replace(month=later_months[0], day=1, hour=0, minute=0)
            else:
                # next year
                current = current.replace(year=current.year + 1, month=min(schedule.months), day=1, hour=0, minute=0)
            continue

        # ---- day ----
        month_len = calendar.monthrange(current.year, current.month)[1]
        day_matched = False
        day = current.day
        while day <= month_len:
            if schedule._day_matches(current.year, current.month, day):
                day_matched = True
                break
            day += 1
        if not day_matched:
            # advance to first day of next month
            if current.month == 12:
                current = current.replace(year=current.year + 1, month=1, day=1, hour=0, minute=0)
            else:
                current = current.replace(month=current.month + 1, day=1, hour=0, minute=0)
            continue
        if day != current.day:
            current = current.replace(day=day, hour=0, minute=0)
            continue

        # ---- hour ----
        later_hours = sorted(h for h in schedule.hours if h > current.hour)
        if current.hour not in schedule.hours:
            if later_hours:
                current = current.replace(hour=later_hours[0], minute=0)
            else:
                # next day
                current += timedelta(days=1)
                current = current.replace(hour=min(schedule.hours), minute=0)
            continue

        # ---- minute ----
        later_minutes = sorted(m for m in schedule.minutes if m > current.minute)
        if current.minute not in schedule.minutes:
            if later_minutes:
                current = current.replace(minute=later_minutes[0])
                return current
            else:
                # next hour
                later_hours = sorted(h for h in schedule.hours if h > current.hour)
                if later_hours:
                    current = current.replace(hour=later_hours[0], minute=min(schedule.minutes))
                else:
                    # next day
                    current += timedelta(days=1)
                    current = current.replace(hour=min(schedule.hours), minute=min(schedule.minutes))
                continue
        else:
            # current minute matches; need the *next* minute after current
            if later_minutes:
                current = current.replace(minute=later_minutes[0])
                return current
            else:
                # advance hour
                later_hours = sorted(h for h in schedule.hours if h > current.hour)
                if later_hours:
                    current = current.replace(hour=later_hours[0], minute=min(schedule.minutes))
                else:
                    # next day
                    current += timedelta(days=1)
                    current = current.replace(hour=min(schedule.hours), minute=min(schedule.minutes))
                continue
