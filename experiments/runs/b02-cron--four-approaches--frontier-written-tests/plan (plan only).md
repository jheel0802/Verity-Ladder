# Plan only (no tests)

By openai (gpt-5.6-terra), 340 tokens in, 922 out.

```
class CronSchedule:
    Represents one validated five-field cron schedule and stores allowed minute, hour, day-of-month, month, and day-of-week values plus whether each day field was unrestricted.
    Edge cases: matching ignores impossible calendar dates (for example day 31 in April); Sunday accepts both 0 and 7; day-of-month/day-of-week use OR only when both were restricted.

parse_cron(expr: str) -> CronSchedule
    Parses and validates exactly five whitespace-separated fields in minute hour day-of-month month day-of-week order, returning a CronSchedule.
    Edge cases: reject non-strings, empty input, wrong field count, empty list items, malformed/reversed ranges, invalid names, out-of-range values, unsupported syntax, and non-positive or out-of-range steps with clear ValueError messages; accept case-insensitive JAN-DEC and SUN-SAT, including names in lists/ranges.

next_run(expr: str, after: datetime) -> datetime
    Returns the first minute matching parse_cron(expr) strictly after after, with seconds and microseconds set to zero and after first truncated to its minute.
    Edge cases: reject non-datetime after with ValueError; preserve after.tzinfo without timezone conversion; search by calendar/day/hour/minute jumps rather than minute-by-minute iteration, including leap-day schedules; raise ValueError if no matching representable datetime exists before datetime.max.
```
