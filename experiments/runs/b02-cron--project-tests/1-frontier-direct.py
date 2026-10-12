"""AI Triage lab: empty file for "Build feature". Open this file, right-click, Build feature in this file.
Not part of the bug hunt. See TRIAGE_ERRORS.md (Build a feature)."""
from datetime import datetime, timedelta


class _Cron:
    def __init__(self, minutes, hours, days, months, weekdays):
        self.minutes = minutes
        self.hours = hours
        self.days = days
        self.months = months
        self.weekdays = weekdays
        self.days_wildcard = set(days) == set(range(1, 32))
        self.weekdays_wildcard = set(weekdays) == set(range(7))


def parse_cron(expr):
    """Validate and parse a five-field cron expression."""
    if not isinstance(expr, str):
        raise ValueError("cron expression must be a string")

    fields = expr.split()
    if len(fields) != 5:
        raise ValueError("cron expression must contain exactly five fields")

    month_names = {
        "JAN": 1, "FEB": 2, "MAR": 3, "APR": 4,
        "MAY": 5, "JUN": 6, "JUL": 7, "AUG": 8,
        "SEP": 9, "OCT": 10, "NOV": 11, "DEC": 12,
    }
    weekday_names = {
        "SUN": 0, "MON": 1, "TUE": 2, "WED": 3,
        "THU": 4, "FRI": 5, "SAT": 6,
    }

    minutes = _parse_cron_field(fields[0], 0, 59, None, "minute")
    hours = _parse_cron_field(fields[1], 0, 23, None, "hour")
    days = _parse_cron_field(fields[2], 1, 31, None, "day-of-month")
    months = _parse_cron_field(fields[3], 1, 12, month_names, "month")
    weekdays = _parse_cron_field(fields[4], 0, 7, weekday_names, "day-of-week")
    weekdays = tuple(sorted(0 if value == 7 else value for value in weekdays))

    return _Cron(minutes, hours, days, months, weekdays)


def next_run(expr, after):
    """Return the first scheduled minute strictly after ``after``."""
    if not isinstance(after, datetime):
        raise TypeError("after must be a datetime")

    cron = parse_cron(expr)
    try:
        threshold = after.replace(second=0, microsecond=0) + timedelta(minutes=1)
    except OverflowError:
        raise ValueError("no future cron run is available")

    cursor = threshold.replace(hour=0, minute=0, second=0, microsecond=0)
    times = tuple(
        (hour, minute)
        for hour in cron.hours
        for minute in cron.minutes
    )

    for _ in range(146098):
        if cursor.month in cron.months and _cron_day_matches(cron, cursor):
            for hour, minute in times:
                candidate = cursor.replace(hour=hour, minute=minute)
                if candidate >= threshold:
                    return candidate

        try:
            cursor += timedelta(days=1)
        except OverflowError:
            break

    raise ValueError("cron expression has no future matching time")


def _parse_cron_field(text, minimum, maximum, names, field_name):
    values = set()

    if not text:
        raise ValueError("%s field is empty" % field_name)

    for item in text.split(","):
        if not item:
            raise ValueError("%s field contains an empty list item" % field_name)

        if item.count("/") > 1:
            raise ValueError("%s field has an invalid step" % field_name)

        if "/" in item:
            base, step_text = item.split("/")
            if not step_text.isascii() or not step_text.isdigit() or int(step_text) < 1:
                raise ValueError("%s field has an invalid step" % field_name)
            step = int(step_text)
            if base == "*":
                start, end = minimum, maximum
            elif "-" in base:
                start, end = _parse_cron_range(
                    base, minimum, maximum, names, field_name
                )
            else:
                raise ValueError(
                    "%s field steps must use * or a range" % field_name
                )
            values.update(range(start, end + 1, step))
        elif item == "*":
            values.update(range(minimum, maximum + 1))
        elif "-" in item:
            start, end = _parse_cron_range(
                item, minimum, maximum, names, field_name
            )
            values.update(range(start, end + 1))
        else:
            values.add(
                _parse_cron_value(item, minimum, maximum, names, field_name)
            )

    return tuple(sorted(values))


def _parse_cron_range(text, minimum, maximum, names, field_name):
    if text.count("-") != 1:
        raise ValueError("%s field has an invalid range" % field_name)

    start_text, end_text = text.split("-")
    if not start_text or not end_text:
        raise ValueError("%s field has an invalid range" % field_name)

    start = _parse_cron_value(start_text, minimum, maximum, names, field_name)
    end = _parse_cron_value(end_text, minimum, maximum, names, field_name)
    if start > end:
        raise ValueError("%s field range must be ascending" % field_name)
    return start, end


def _parse_cron_value(text, minimum, maximum, names, field_name):
    upper_text = text.upper()
    if names and upper_text in names:
        return names[upper_text]

    if not text.isascii() or not text.isdigit():
        raise ValueError("%s field has an invalid value: %s" % (field_name, text))

    value = int(text)
    if not minimum <= value <= maximum:
        raise ValueError(
            "%s field value must be between %d and %d" %
            (field_name, minimum, maximum)
        )
    return value


def _cron_day_matches(cron, value):
    day_matches = value.day in cron.days
    weekday_matches = ((value.weekday() + 1) % 7) in cron.weekdays

    if cron.days_wildcard and cron.weekdays_wildcard:
        return True
    if cron.days_wildcard:
        return weekday_matches
    if cron.weekdays_wildcard:
        return day_matches
    return day_matches or weekday_matches
