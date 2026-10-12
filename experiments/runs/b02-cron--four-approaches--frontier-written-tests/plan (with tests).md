# Plan written with the tests

By openai (gpt-5.6-terra), 430 tokens in, 5521 out.

```
class CronSchedule: opaque immutable parsed schedule returned only by parse_cron.
def parse_cron(expr: str) -> CronSchedule: Parse exactly five whitespace-separated cron fields: minute, hour, day-of-month, month, day-of-week.
It accepts comma lists of `*`, numbers, ascending ranges `a-b`, `*/n`, and `a-b/n`; steps are positive decimal integers.
Months accept 1-12 or case-insensitive JAN-DEC; weekdays accept 0-7 or case-insensitive SUN-SAT, with 7 normalized to Sunday (0).
Field bounds are minute 0-59, hour 0-23, day-of-month 1-31, month 1-12, and day-of-week 0-7; malformed, empty, descending, unsupported, or out-of-range atoms raise ValueError.
ValueError messages identify `expression` for non-string/wrong-field-count input, otherwise identify the offending field by name.
def next_run(expr: str, after: datetime) -> datetime: Return the first matching minute strictly later than after, with seconds and microseconds set to zero.
It preserves after.tzinfo and evaluates calendar fields in that datetime's local calendar values; no wall clock is read.
A day matches a restricted day-of-month and restricted day-of-week when either matches; if only one is restricted it must match.
A day field is unrestricted when its final selected set covers its entire legal domain (including `*/1`); otherwise it is restricted.
It searches calendar candidates rather than iterating one minute at a time, including leap-day schedules years ahead.
If no matching Gregorian calendar minute exists (for example 31 FEB with unrestricted weekday), next_run raises ValueError containing `no matching`.
```
