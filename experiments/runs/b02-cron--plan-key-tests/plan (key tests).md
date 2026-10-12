# Plan written with the key tests

By openai (gpt-5.6-terra), 467 tokens in, 2349 out.

```
parse_cron(expr: str) -> CronSchedule
Parses exactly five whitespace-separated cron fields into a schedule; raises ValueError("cron expression must be a string") for non-str input, ValueError("cron expression must contain exactly 5 fields") for wrong field count, and ValueError("invalid {field} field: {token!r}") for invalid field syntax/value (field is minute, hour, day-of-month, month, or day-of-week).
CronSchedule(minutes: frozenset[int], hours: frozenset[int], days_of_month: frozenset[int], months: frozenset[int], days_of_week: frozenset[int], *, day_of_month_restricted: bool, day_of_week_restricted: bool)
Immutable parsed schedule; normalizes month names JAN-DEC and weekday names SUN-SAT case-insensitively, and normalizes weekday 7 to Sunday value 0.
CronSchedule.matches(self, value: datetime) -> bool
Returns whether value's calendar minute matches; day-of-month and day-of-week use OR when both are restricted, otherwise the restricted field alone, and a field whose expanded set is its entire domain is unrestricted.
CronSchedule.next_after(self, after: datetime) -> datetime
Returns the first matching minute strictly after after, preserving tzinfo and always returning second=microsecond=0; skips by calendar fields rather than examining every minute, handles leap years/invalid month days, and raises ValueError("cron schedule has no future matching time") if none exists through year 9999.
next_run(expr: str, after: datetime) -> datetime
Equivalent to parse_cron(expr).next_after(after); after must be a datetime or raises TypeError("after must be a datetime").
Accepted field forms are *, number/name where applicable, inclusive ascending a-b ranges, comma lists, */n, and a-b/n; steps must be positive and ranges may not wrap.
```
