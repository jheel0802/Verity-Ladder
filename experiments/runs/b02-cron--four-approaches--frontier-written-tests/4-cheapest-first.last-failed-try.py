"""AI Triage lab: empty file for "Build feature". Open this file, right-click, Build feature in this file.
Not part of the bug hunt. See TRIAGE_ERRORS.md (Build a feature)."""
import datetime
import calendar
from typing import List, Set


# Mapping for month and weekday names
_MONTH_NAME_MAP = {
    "JAN": 1, "FEB": 2, "MAR": 3, "APR": 4, "MAY": 5, "JUN": 6,
    "JUL": 7, "AUG": 8, "SEP": 9, "OCT": 10, "NOV": 11, "DEC": 12,
}
_WEEKDAY_NAME_MAP = {
    "SUN": 0, "MON": 1, "TUE": 2, "WED": 3, "THU": 4, "FRI": 5, "SAT": 6,
}


def _value_in_range(v: int, lo: int, hi: int, name: str) -> None:
    if not (lo <= v <= hi):
        raise ValueError(f"{name} value {v} out of range [{lo}-{hi}]")


def _parse_number(token: str, lo: int, hi: int, name: str) -> int:
    try:
        v = int(token)
    except ValueError:
        raise ValueError(f"Invalid {name} token '{token}'")
    _value_in_range(v, lo, hi, name)
    return v


def _expand_part(part: str, lo: int, hi: int, name: str,
                 name_map: dict | None = None) -> Set[int]:
    """Expand a single comma‑separated part (no commas inside)."""
    result: Set[int] = set()
    if '/' in part:
        base, step_str = part.split('/', 1)
        step = _parse_number(step_str, 1, hi - lo + 1, f"{name} step")
        bases = [base] if base else ["*"]
    else:
        step = 1
        bases = [part]

    for base in bases:
        if base == "*":
            start, end = lo, hi
        elif '-' in base:
            a_str, b_str = base.split('-', 1)
            a = _parse_number(a_str, lo, hi, name) if not name_map else _parse_name(a_str, name_map, name)
            b = _parse_number(b_str, lo, hi, name) if not name_map else _parse_name(b_str, name_map, name)
            start, end = a, b
        else:
            val = _parse_number(base, lo, hi, name) if not name_map else _parse_name(base, name_map, name)
            result.add(val)
            continue

        if start > end:
            raise ValueError(f"{name} range start {start} greater than end {end}")
        for v in range(start, end + 1, step):
            result.add(v)

    return result


def _parse_name(token: str, name_map: dict, field_name: str) -> int:
    token_up = token.upper()
    if token_up not in name_map:
        raise ValueError(f"Invalid {field_name} name '{token}'")
    return name_map[token_up]


def _parse_field(field: str, lo: int, hi: int, name: str,
                 name_map: dict | None = None) -> (Set[int], bool):
    """Parse a cron field, returning the set of allowed values and a flag
    indicating whether the field was a wildcard ('*')."""
    field = field.strip()
    if field == "*":
        return set(range(lo, hi + 1)), True

    parts = field.split(',')
    values: Set[int] = set()
    for part in parts:
        values.update(_expand_part(part, lo, hi, name, name_map))

    # Validate after expansion
    for v in values:
        _value_in_range(v, lo, hi, name)

    return values, False


class CronSchedule:
    """Container for a parsed cron expression."""

    def __init__(self,
                 mins: Set[int],
                 hours: Set[int],
                 doms: Set[int],
                 months: Set[int],
                 dows: Set[int],
                 dom_any: bool,
                 dow_any: bool):
        self.mins = sorted(mins)
        self.hours = sorted(hours)
        self.doms = sorted(doms)
        self.months = sorted(months)
        self.dows = sorted(dows)          # stored as Python weekday numbers 0=Mon … 6=Sun
        self.dom_any = dom_any
        self.dow_any = dow_any


def parse_cron(expr: str) -> CronSchedule:
    """
    Parse a 5‑field cron expression and return a CronSchedule.
    Raises ValueError with a clear message for any problem.
    """
    fields = expr.strip().split()
    if len(fields) != 5:
        raise ValueError(f"Cron expression must have exactly 5 fields, got {len(fields)}")

    mins, mins_any = _parse_field(fields[0], 0, 59, "minute")
    hours, hours_any = _parse_field(fields[1], 0, 23, "hour")
    doms, dom_any = _parse_field(fields[2], 1, 31, "day of month")
    months, months_any = _parse_field(fields[3], 1, 12, "month", _MONTH_NAME_MAP)

    # Day‑of‑week: accept 0‑7 where 0 and 7 are Sunday.
    raw_dows, dow_any = _parse_field(fields[4], 0, 7, "day of week")
    dows: Set[int] = set()
    for v in raw_dows:
        if v == 0 or v == 7:
            dows.add(6)                     # Python Sunday = 6
        else:
            dows.add(v - 1)                 # Convert 1‑6 to Python 0‑5 (Mon‑Sat)

    return CronSchedule(mins, hours, doms, months, dows, dom_any, dow_any)


def _next_greater(sorted_vals: List[int], cur: int) -> (int, bool):
    """Return the smallest value > cur and a flag indicating wrap‑around."""
    for v in sorted_vals:
        if v > cur:
            return v, False
    return sorted_vals[0], True  # wrap


def next_run(expr, after: datetime.datetime) -> datetime.datetime:
    """
    Return the first datetime matching the cron expression strictly after `after`.
    Seconds and microseconds are ignored.
    """
    schedule = parse_cron(expr) if isinstance(expr, str) else expr
    # start searching from the next minute
    cur = after.replace(second=0, microsecond=0) + datetime.timedelta(minutes=1)

    while True:
        # ---- month ----
        if cur.month not in schedule.months:
            m, wrap = _next_greater(schedule.months, cur.month - 1)
            year = cur.year + (1 if wrap else 0)
            cur = datetime.datetime(year, m, 1, 0, 0)
            continue

        # ---- day ----
        max_day = calendar.monthrange(cur.year, cur.month)[1]
        day_matched = False
        day = cur.day
        while day <= max_day:
            # day‑of‑month match
            dom_match = (day in schedule.doms) if not schedule.dom_any else True
            # day‑of‑week match (Python weekday)
            dow = datetime.date(cur.year, cur.month, day).weekday()
            dow_match = (dow in schedule.dows) if not schedule.dow_any else True

            if schedule.dom_any:
                day_ok = dow_match
            elif schedule.dow_any:
                day_ok = dom_match
            else:
                day_ok = dom_match or dow_match

            if day_ok:
                day_matched = True
                break
            day += 1

        if not day_matched:
            # advance to next allowed month
            m, wrap = _next_greater(schedule.months, cur.month - 1)
            year = cur.year + (1 if wrap else 0)
            cur = datetime.datetime(year, m, 1, 0, 0)
            continue

        if day != cur.day:
            cur = cur.replace(day=day, hour=0, minute=0)

        # ---- hour ----
        if cur.hour not in schedule.hours:
            h, wrap = _next_greater(schedule.hours, cur.hour - 1)
            if wrap:
                # next day
                cur += datetime.timedelta(days=1)
                cur = cur.replace(hour=h, minute=0)
                continue
            else:
                cur = cur.replace(hour=h, minute=0)
                continue

        # ---- minute ----
        if cur.minute not in schedule.mins:
            mi, wrap = _next_greater(schedule.mins, cur.minute - 1)
            if wrap:
                # next hour
                h, hwrap = _next_greater(schedule.hours, cur.hour)
                if hwrap:
                    # next day
                    cur += datetime.timedelta(days=1)
                    cur = cur.replace(hour=schedule.hours[0], minute=mi)
                else:
                    cur = cur.replace(hour=h, minute=mi)
                continue
            else:
                cur = cur.replace(minute=mi)

        # All fields match
        return cur
