# Plan only (no tests)

By openai (gpt-5.6-terra), 833 tokens in, 352 out.

```
parse_cron(expr: str) -> tuple
Validates and parses exactly five whitespace-separated cron fields into an internal immutable schedule representation for next_run.
Supports *, numeric values, comma lists, inclusive a-b ranges, */n and a-b/n steps; month JAN-DEC and weekday SUN-SAT names are case-insensitive.
Field limits: minute 0-59, hour 0-23, day-of-month 1-31, month 1-12, day-of-week 0-7; weekday 7 is normalized to Sunday (0).
Raises ValueError with a clear field-specific message for non-string/empty input, wrong field count, malformed tokens, invalid names, zero/negative steps, reversed ranges, out-of-range values, or unsupported mixed syntax.
Returned representation preserves whether day-of-month and day-of-week were wildcard fields, because their matching semantics depend on that distinction.

next_run(expr: str, after: datetime) -> datetime
Parses expr and returns the earliest scheduled naive datetime at minute precision strictly later than after; returned seconds and microseconds are zero.
Drops after's seconds and microseconds, then begins searching at the following minute even when after is exactly on a matching minute.
Matches month, hour, and minute normally; if both day-of-month and day-of-week are restricted, either may match, while if only one is restricted that one must match.
Uses calendar-aware jumps across valid months, days, hours, and minutes rather than iterating minute-by-minute, including schedules years ahead such as February 29.
Raises ValueError for invalid expressions (via parse_cron) or non-datetime after; propagates overflow as ValueError when no representable future datetime exists.
```
