"""AI Triage lab: empty file for "Build feature". Open this file, right-click, Build feature in this file.
Not part of the bug hunt. See TRIAGE_ERRORS.md (Build a feature)."""
from datetime import datetime, timedelta


class CronSchedule:
    def __init__(self, expr):
        if not isinstance(expr, str):
            raise ValueError("cron expression must be a string")

        fields = expr.split()
        if len(fields) != 5:
            raise ValueError("cron expression must contain exactly 5 fields")

        month_names = {
            "JAN": 1, "FEB": 2, "MAR": 3, "APR": 4,
            "MAY": 5, "JUN": 6, "JUL": 7, "AUG": 8,
            "SEP": 9, "OCT": 10, "NOV": 11, "DEC": 12,
        }
        weekday_names = {
            "SUN": 0, "MON": 1, "TUE": 2, "WED": 3,
            "THU": 4, "FRI": 5, "SAT": 6,
        }

        self.minutes = self._parse_field(fields[0], "minute", 0, 59)
        self.hours = self._parse_field(fields[1], "hour", 0, 23)
        self.days_of_month = self._parse_field(fields[2], "day-of-month", 1, 31)
        self.months = self._parse_field(
            fields[3], "month", 1, 12, month_names
        )
        self.days_of_week = self._parse_field(
            fields[4], "day-of-week", 0, 7, weekday_names, True
        )

        self._day_of_month_restricted = len(self.days_of_month) != 31
        self._day_of_week_restricted = len(self.days_of_week) != 7

    @staticmethod
    def _parse_field(field, name, minimum, maximum, names=None, weekday=False):
        if not field:
            raise ValueError("invalid {} field: empty value".format(name))

        values = set()
        for item in field.upper().split(","):
            if not item:
                raise ValueError("invalid {} field: empty list item".format(name))

            parts = item.split("/")
            if len(parts) > 2:
                raise ValueError("invalid {} field: {}".format(name, item))

            base = parts[0]
            step = 1
            if len(parts) == 2:
                if not parts[1].isdigit() or int(parts[1]) < 1:
                    raise ValueError(
                        "invalid {} step: {}".format(name, parts[1])
                    )
                step = int(parts[1])

            if base == "*":
                start, end = minimum, maximum
            elif "-" in base:
                range_parts = base.split("-")
                if len(range_parts) != 2:
                    raise ValueError("invalid {} range: {}".format(name, base))
                start = CronSchedule._parse_value(
                    range_parts[0], name, minimum, maximum, names
                )
                end = CronSchedule._parse_value(
                    range_parts[1], name, minimum, maximum, names
                )
                if start > end:
                    raise ValueError("invalid {} range: {}".format(name, base))
            else:
                if len(parts) == 2:
                    raise ValueError(
                        "invalid {} step base: {}".format(name, base)
                    )
                start = end = CronSchedule._parse_value(
                    base, name, minimum, maximum, names
                )

            for value in range(start, end + 1, step):
                values.add(0 if weekday and value == 7 else value)

        return tuple(sorted(values))

    @staticmethod
    def _parse_value(value, name, minimum, maximum, names):
        if names and value in names:
            return names[value]
        if not value.isdigit():
            raise ValueError("invalid {} value: {}".format(name, value))

        number = int(value)
        if number < minimum or number > maximum:
            raise ValueError(
                "{} value out of range: {}".format(name, value)
            )
        return number

    def matches(self, value):
        if value.minute not in self.minutes or value.hour not in self.hours:
            return False
        if value.month not in self.months:
            return False

        day_of_month_matches = value.day in self.days_of_month
        day_of_week_matches = ((value.weekday() + 1) % 7) in self.days_of_week

        if self._day_of_month_restricted and self._day_of_week_restricted:
            return day_of_month_matches or day_of_week_matches
        if self._day_of_month_restricted:
            return day_of_month_matches
        if self._day_of_week_restricted:
            return day_of_week_matches
        return True


def parse_cron(expr):
    return CronSchedule(expr)


def next_run(expr, after):
    if not isinstance(after, datetime):
        raise ValueError("after must be a datetime")

    schedule = expr if isinstance(expr, CronSchedule) else parse_cron(expr)
    start = after.replace(second=0, microsecond=0) + timedelta(minutes=1)
    current_date = start.date()
    end_year = min(9999, start.year + 400)
    end_date = datetime(end_year, 12, 31).date()

    while current_date <= end_date:
        if current_date.month in schedule.months:
            day_of_month_matches = current_date.day in schedule.days_of_month
            day_of_week_matches = (
                (current_date.weekday() + 1) % 7
            ) in schedule.days_of_week

            if (
                not schedule._day_of_month_restricted
                and not schedule._day_of_week_restricted
            ):
                day_matches = True
            elif (
                schedule._day_of_month_restricted
                and schedule._day_of_week_restricted
            ):
                day_matches = day_of_month_matches or day_of_week_matches
            elif schedule._day_of_month_restricted:
                day_matches = day_of_month_matches
            else:
                day_matches = day_of_week_matches

            if day_matches:
                for hour in schedule.hours:
                    if current_date == start.date() and hour < start.hour:
                        continue
                    for minute in schedule.minutes:
                        if (
                            current_date == start.date()
                            and hour == start.hour
                            and minute < start.minute
                        ):
                            continue

                        candidate = datetime(
                            current_date.year,
                            current_date.month,
                            current_date.day,
                            hour,
                            minute,
                            tzinfo=after.tzinfo,
                            fold=after.fold,
                        )
                        if candidate > after:
                            return candidate

        if current_date == end_date:
            break
        current_date += timedelta(days=1)

    raise ValueError("cron expression has no matching future time")
