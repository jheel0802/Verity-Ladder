"""AI Triage lab: empty file for "Build feature". Open this file, right-click, Build feature in this file.
Not part of the bug hunt. See TRIAGE_ERRORS.md (Build a feature)."""
from datetime import datetime, timedelta
import re


# ----------------------------------------------------------------------
# Cron parsing utilities
# ----------------------------------------------------------------------
_MINUTE_RANGE = range(0, 60)
_HOUR_RANGE = range(0, 24)
_DOM_RANGE = range(1, 32)
_MONTH_RANGE = range(1, 13)
_DOW_RANGE = range(0, 7)  # 0 = Sunday, 6 = Saturday (7 is also Sunday)

_MONTH_MAP = {
    "JAN": 1, "FEB": 2, "MAR": 3, "APR": 4,
    "MAY": 5, "JUN": 6, "JUL": 7, "AUG": 8,
    "SEP": 9, "OCT": 10, "NOV": 11, "DEC": 12,
}
_DOW_MAP = {
    "SUN": 0, "MON": 1, "TUE": 2, "WED": 3,
    "THU": 4, "FRI": 5, "SAT": 6,
}


def _full_set(min_val, max_val):
    return set(range(min_val, max_val + 1))


_FULL_MINUTES = _full_set(0, 59)
_FULL_HOURS = _full_set(0, 23)
_FULL_DOM = _full_set(1, 31)
_FULL_MONTH = _full_set(1, 12)
_FULL_DOW = _full_set(0, 6)  # treat 7 as 0 later


def _token_to_int(tok, name_map, min_val, max_val, field_name):
    """Convert a token (number or name) to an int, validating range."""
    if name_map and tok.upper() in name_map:
        val = name_map[tok.upper()]
    else:
        if not re.fullmatch(r"\d+", tok):
            raise ValueError(f"Invalid token '{tok}' in {field_name} field")
        val = int(tok)
    if not (min_val <= val <= max_val):
        raise ValueError(
            f"Value {val} out of range for {field_name} field ({min_val}-{max_val})"
        )
    return val


def _parse_part(part, min_val, max_val, name_map, field_name):
    """Parse a single comma‑separated part (may contain range/step)."""
    if "/" in part:
        base, step_str = part.split("/", 1)
        step = int(step_str)
        if step <= 0:
            raise ValueError(f"Step must be > 0 in {field_name} field")
    else:
        base, step = part, 1

    # Determine the numeric range to expand
    if base == "*":
        start, end = min_val, max_val
    elif "-" in base:
        a, b = base.split("-", 1)
        start = _token_to_int(a, name_map, min_val, max_val, field_name)
        end = _token_to_int(b, name_map, min_val, max_val, field_name)
        if start > end:
            raise ValueError(f"Invalid range {base} in {field_name} field")
    else:
        # single value
        val = _token_to_int(base, name_map, min_val, max_val, field_name)
        return {val}

    # Expand the range with the given step
    values = set()
    for v in range(start, end + 1, step):
        if not (min_val <= v <= max_val):
            continue
        values.add(v)
    return values


def _parse_field(field_str, min_val, max_val, name_map, field_name):
    """Parse a cron field into a set of allowed integers."""
    field_str = field_str.strip()
    if field_str == "*":
        return _full_set(min_val, max_val)

    result = set()
    for part in field_str.split(","):
        part = part.strip()
        if not part:
            raise ValueError(f"Empty part in {field_name} field")
        result.update(_parse_part(part, min_val, max_val, name_map, field_name))

    if not result:
        raise ValueError(f"No valid values in {field_name} field")
    return result


def parse_cron(expr: str):
    """
    Validate a 5‑field cron expression and return a dict with the allowed
    values for each field. Raises ValueError with a clear message on any
    problem.
    """
    fields = expr.split()
    if len(fields) != 5:
        raise ValueError(
            f"Cron expression must have exactly 5 fields, got {len(fields)}"
        )

    minute_str, hour_str, dom_str, month_str, dow_str = fields

    minutes = _parse_field(minute_str, 0, 59, None, "minute")
    hours = _parse_field(hour_str, 0, 23, None, "hour")
    dom = _parse_field(dom_str, 1, 31, None, "day of month")
    month = _parse_field(month_str, 1, 12, _MONTH_MAP, "month")
    dow = _parse_field(dow_str, 0, 7, _DOW_MAP, "day of week")

    # Normalise Sunday represented as 7 to 0
    if 7 in dow:
        dow.discard(7)
        dow.add(0)

    return {
        "minute": minutes,
        "hour": hours,
        "dom": dom,
        "month": month,
        "dow": dow,
    }


# ----------------------------------------------------------------------
# Next run calculation
# ----------------------------------------------------------------------
def _matches_day(dt: datetime, dom_set, dow_set):
    """Return True if the date matches the day‑of‑month or day‑of‑week rule."""
    dom_any = dom_set == _FULL_DOM
    dow_any = dow_set == _FULL_DOW

    day = dt.day
    # Convert Python weekday (Mon=0) to cron weekday (Sun=0)
    cron_dow = (dt.weekday() + 1) % 7

    if dom_any and dow_any:
        return True
    if dom_any:
        return cron_dow in dow_set
    if dow_any:
        return day in dom_set
    # both restricted → OR semantics
    return (day in dom_set) or (cron_dow in dow_set)


def next_run(expr: str, after: datetime) -> datetime:
    """
    Return the first datetime strictly after ``after`` that matches the
    cron expression ``expr``. Seconds and microseconds are ignored.
    """
    schedule = parse_cron(expr)

    # start searching from the next minute
    current = after.replace(second=0, microsecond=0) + timedelta(minutes=1)

    while True:
        if (
            current.minute in schedule["minute"]
            and current.hour in schedule["hour"]
            and current.month in schedule["month"]
            and _matches_day(current, schedule["dom"], schedule["dow"])
        ):
            return current
        current += timedelta(minutes=1)
