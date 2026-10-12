"""AI Triage lab: empty file for "Build feature". Open this file, right-click, Build feature in this file.
Not part of the bug hunt. See TRIAGE_ERRORS.md (Build a feature)."""
import calendar
import re
from datetime import datetime, timedelta
from typing import Dict, Set, List


_NAME_MAPS: Dict[str, Dict[str, int]] = {
    "month": {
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
    },
    "dow": {
        "SUN": 0,
        "MON": 1,
        "TUE": 2,
        "WED": 3,
        "THU": 4,
        "FRI": 5,
        "SAT": 6,
    },
}


def _expand_part(part: str, min_val: int, max_val: int, name_map: Dict[str, int] | None) -> Set[int]:
    """Expand a single comma‑separated part (no commas) into a set of integers."""
    if "/" in part:
        base, step_str = part.split("/", 1)
        if not step_str.isdigit() or int(step_str) <= 0:
            raise ValueError(f"invalid step value '{step_str}'")
        step = int(step_str)
    else:
        base, step = part, 1

    # Determine the range of numbers the base represents
    if base == "*":
        start, end = min_val, max_val
    elif "-" in base:
        lo_str, hi_str = base.split("-", 1)
        lo = _token_to_int(lo_str, name_map, min_val, max_val)
        hi = _token_to_int(hi_str, name_map, min_val, max_val)
        if lo > hi:
            raise ValueError(f"range start {lo} greater than end {hi}")
        start, end = lo, hi
    else:
        val = _token_to_int(base, name_map, min_val, max_val)
        start = end = val

    # Build the set using the step
    values = set()
    for v in range(start, end + 1, step):
        if v < min_val or v > max_val:
            continue
        values.add(v)
    return values


def _token_to_int(token: str, name_map: Dict[str, int] | None, min_val: int, max_val: int) -> int:
    """Convert a token that may be a number or a name to an int, validating range."""
    token_up = token.upper()
    if name_map and token_up in name_map:
        val = name_map[token_up]
    elif token.isdigit():
        val = int(token)
    else:
        raise ValueError(f"invalid token '{token}'")
    if not (min_val <= val <= max_val):
        raise ValueError(f"value {val} out of range [{min_val}-{max_val}]")
    return val


def _parse_field(field: str, min_val: int, max_val: int, name_map: Dict[str, int] | None) -> Set[int]:
    """Parse a cron field into a set of allowed integer values."""
    field = field.strip()
    if field == "*":
        return set(range(min_val, max_val + 1))
    parts = field.split(",")
    result: Set[int] = set()
    for part in parts:
        result.update(_expand_part(part, min_val, max_val, name_map))
    if not result:
        raise ValueError(f"field '{field}' yields no valid values")
    return result


def parse_cron(expr: str) -> Dict[str, Set[int]]:
    """
    Validate a 5‑field cron expression and return a mapping of field name to allowed values.
    Raises ValueError with a clear message for any invalid expression.
    """
    fields = expr.strip().split()
    if len(fields) != 5:
        raise ValueError(f"cron expression must have exactly 5 fields, got {len(fields)}")
    minute_f, hour_f, dom_f, month_f, dow_f = fields

    minute_set = _parse_field(minute_f, 0, 59, None)
    hour_set = _parse_field(hour_f, 0, 23, None)
    dom_set = _parse_field(dom_f, 1, 31, None)
    month_set = _parse_field(month_f, 1, 12, _NAME_MAPS["month"])
    dow_set_raw = _parse_field(dow_f, 0, 7, _NAME_MAPS["dow"])

    # Normalize Sunday: both 0 and 7 represent Sunday; collapse to 0
    dow_set = {0 if d in (0, 7) else d for d in dow_set_raw}

    return {
        "minute": minute_set,
        "hour": hour_set,
        "dom": dom_set,
        "month": month_set,
        "dow": dow_set,
    }


def next_run(expr: str, after: datetime) -> datetime:
    """
    Return the first datetime strictly after ``after`` that matches the cron expression ``expr``.
    Seconds are ignored; the result has zero seconds and microseconds.
    """
    schedule = parse_cron(expr)

    # start is the first minute after ``after`` (seconds dropped)
    start = (after.replace(second=0, microsecond=0) + timedelta(minutes=1))

    minutes = sorted(schedule["minute"])
    hours = sorted(schedule["hour"])
    months = sorted(schedule["month"])
    dom_any = len(schedule["dom"]) == 31  # all possible days
    dow_any = len(schedule["dow"]) == 7   # all possible weekdays

    year = start.year
    while True:
        for month in months:
            if year == start.year and month < start.month:
                continue
            # days in month, respecting calendar (including leap years)
            _, month_days = calendar.monthrange(year, month)
            for day in range(1, month_days + 1):
                if year == start.year and month == start.month and day < start.day:
                    continue

                # Day-of-month / day-of-week matching rule
                dow = datetime(year, month, day).weekday()  # Monday=0 ... Sunday=6
                dow = (dow + 1) % 7  # convert to cron where Sunday=0
                dom_match = day in schedule["dom"]
                dow_match = dow in schedule["dow"]
                if not (dom_any or dow_any):
                    if not (dom_match or dow_match):
                        continue
                elif not dom_any:
                    if not dom_match:
                        continue
                elif not dow_any:
                    if not dow_match:
                        continue
                # else both any -> always match

                for hour in hours:
                    if (year, month, day) == (start.year, start.month, start.day) and hour < start.hour:
                        continue
                    for minute in minutes:
                        if (year, month, day, hour) == (start.year, start.month, start.day, start.hour) and minute < start.minute:
                            continue
                        candidate = datetime(year, month, day, hour, minute)
                        if candidate >= start:
                            return candidate
        year += 1
