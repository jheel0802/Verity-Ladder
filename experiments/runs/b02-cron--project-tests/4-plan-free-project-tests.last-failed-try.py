"""AI Triage lab: empty file for "Build feature". Open this file, right-click, Build feature in this file.
Not part of the bug hunt. See TRIAGE_ERRORS.md (Build a feature)."""
from datetime import datetime, timedelta
import calendar


# Mapping for month and weekday names
_MONTH_MAP = {
    name: i
    for i, name in enumerate(
        ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"], start=1
    )
}
_DOW_MAP = {"SUN": 0, "MON": 1, "TUE": 2, "WED": 3, "THU": 4, "FRI": 5, "SAT": 6}


def _parse_value(token: str, name_map: dict | None, min_val: int, max_val: int) -> int:
    token_up = token.upper()
    if name_map and token_up in name_map:
        return name_map[token_up]
    if token.isdigit():
        return int(token)
    raise ValueError(f"invalid token '{token}'")


def _expand_range(start: int, end: int, step: int) -> set[int]:
    return set(range(start, end + 1, step))


def _parse_field(
    field: str,
    min_val: int,
    max_val: int,
    name_map: dict | None = None,
) -> tuple[set[int] | None, bool]:
    """Return (set_of_values or None for '*', is_wildcard)."""
    if field == "*":
        return None, True

    result: set[int] = set()
    for part in field.split(","):
        if part == "*":
            result.update(range(min_val, max_val + 1))
            continue

        if "/" in part:
            range_part, step_part = part.split("/", 1)
            if not step_part.isdigit() or int(step_part) <= 0:
                raise ValueError(f"step must be positive in '{part}'")
            step = int(step_part)

            if range_part == "*":
                start, end = min_val, max_val
            elif "-" in range_part:
                a, b = range_part.split("-", 1)
                start = _parse_value(a, name_map, min_val, max_val)
                end = _parse_value(b, name_map, min_val, max_val)
                if start > end:
                    raise ValueError(f"reversed range in '{part}'")
            else:
                raise ValueError(f"invalid step syntax in '{part}'")
            result.update(_expand_range(start, end, step))
        elif "-" in part:
            a, b = part.split("-", 1)
            start = _parse_value(a, name_map, min_val, max_val)
            end = _parse_value(b, name_map, min_val, max_val)
            if start > end:
                raise ValueError(f"reversed range in '{part}'")
            result.update(range(start, end + 1))
        else:
            val = _parse_value(part, name_map, min_val, max_val)
            result.add(val)

    # Validate range
    for v in result:
        if not (min_val <= v <= max_val):
            raise ValueError(f"value {v} out of bounds [{min_val}-{max_val}]")
    return result, False


def parse_cron(expr: str):
    """Parse a cron expression into an immutable schedule representation.

    Returns a tuple:
        (minutes, hours, dom, month, dow, dom_is_wild, dow_is_wild)
    where each of the first five items is a set of allowed integers
    (or None for a wildcard) and the last two booleans indicate whether
    the original field was a wildcard.
    """
    if not isinstance(expr, str) or not expr.strip():
        raise ValueError("cron expression must be a non‑empty string")
    parts = expr.strip().split()
    if len(parts) != 5:
        raise ValueError("cron expression must have exactly 5 fields")

    minute_set, _ = _parse_field(parts[0], 0, 59)
    hour_set, _ = _parse_field(parts[1], 0, 23)
    dom_set, dom_wild = _parse_field(parts[2], 1, 31)
    month_set, _ = _parse_field(parts[3], 1, 12, _MONTH_MAP)
    dow_set, dow_wild = _parse_field(parts[4], 0, 7, _DOW_MAP)

    # Normalize Sunday represented as 7 to 0
    if dow_set is not None:
        dow_set = {0 if v == 7 else v for v in dow_set}

    return (
        minute_set,
        hour_set,
        dom_set,
        month_set,
        dow_set,
        dom_wild,
        dow_wild,
    )


def _next_greater(sorted_vals: list[int], cur: int) -> int | None:
    for v in sorted_vals:
        if v > cur:
            return v
    return None


def next_run(expr: str, after: datetime) -> datetime:
    if not isinstance(after, datetime):
        raise ValueError("after must be a datetime instance")
    minute_set, hour_set, dom_set, month_set, dow_set, dom_wild, dow_wild = parse_cron(expr)

    # Prepare sorted lists for fast next lookup
    minutes = sorted(minute_set) if minute_set is not None else list(range(0, 60))
    hours = sorted(hour_set) if hour_set is not None else list(range(0, 24))
    months = sorted(month_set)

    # Start searching strictly after `after`
    cur = after.replace(second=0, microsecond=0) + timedelta(minutes=1)

    while True:
        # ----- month -----
        if cur.month not in month_set:
            nxt_month = _next_greater(months, cur.month)
            if nxt_month is None:
                # wrap to next year
                cur = datetime(cur.year + 1, months[0], 1, 0, 0)
            else:
                cur = datetime(cur.year, nxt_month, 1, 0, 0)
            continue

        # ----- day -----
        max_day = calendar.monthrange(cur.year, cur.month)[1]
        start_day = cur.day
        day = start_day
        while True:
            if day > max_day:
                # No matching day in this month → advance month
                nxt_month = _next_greater(months, cur.month)
                if nxt_month is None:
                    cur = datetime(cur.year + 1, months[0], 1, 0, 0)
                else:
                    cur = datetime(cur.year, nxt_month, 1, 0, 0)
                break

            # day‑of‑month match
            dom_match = (dom_wild or (dom_set is not None and day in dom_set))
            # day‑of‑week match (cron uses 0=SUN)
            py_weekday = datetime(cur.year, cur.month, day).weekday()  # 0=Mon
            cron_dow = (py_weekday + 1) % 7  # 0=Sun
            dow_match = (dow_wild or (dow_set is not None and cron_dow in dow_set))

            if dom_wild and dow_wild:
                day_match = True
            elif not dom_wild and not dow_wild:
                day_match = dom_match or dow_match
            elif not dom_wild:
                day_match = dom_match
            else:
                day_match = dow_match

            if day_match:
                # keep hour/minute if we stayed on the original day,
                # otherwise reset to start of day
                if day != start_day:
                    cur = datetime(cur.year, cur.month, day, 0, 0)
                else:
                    cur = cur.replace(day=day)
                break
            day += 1
        else:
            continue  # month was advanced; restart loop
        if cur.month not in month_set:
            continue  # month changed inside day handling

        # ----- hour -----
        if cur.hour not in hour_set:
            nxt_hour = _next_greater(hours, cur.hour)
            if nxt_hour is None:
                # advance to next day
                cur = cur + timedelta(days=1)
                cur = cur.replace(hour=0, minute=0)
                continue
            cur = cur.replace(hour=nxt_hour, minute=0)

        # ----- minute -----
        if cur.minute not in minute_set:
            nxt_min = _next_greater(minutes, cur.minute)
            if nxt_min is None:
                # advance hour
                nxt_hour = _next_greater(hours, cur.hour)
                if nxt_hour is None:
                    cur = cur + timedelta(days=1)
                    cur = cur.replace(hour=0, minute=0)
                    continue
                cur = cur.replace(hour=nxt_hour, minute=0)
                continue
            cur = cur.replace(minute=nxt_min)

        # All fields match
        return cur
