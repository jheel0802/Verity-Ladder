# The three feature tasks

Each approach got exactly this description and an empty target (one file for B-01 and B-02, a package folder with only `__init__.py` for B-03).

## B-01: LRU cache (easy)

an LRUCache class: LRUCache(capacity) with get(key, default=None) and put(key, value); evicts the least recently used key when full; get counts as a use; capacity must be a positive int or raise ValueError

Why this task: everything should pass; the question is whether planning by the paid model is worth its cost.

## B-02: cron parser and next run (hard, one file, about 150 lines)

a cron schedule module: parse_cron(expr) validates a 5-field cron expression (minute hour day-of-month month day-of-week) supporting *, numbers, ranges a-b, lists a,b,c, steps */n and a-b/n, month names JAN-DEC and weekday names SUN-SAT (0 and 7 both mean Sunday), raising ValueError with a clear message for anything invalid; next_run(expr, after) takes a datetime and returns the first matching minute strictly after it (seconds dropped), using the standard rule that when both day-of-month and day-of-week are restricted a day matches if either one matches; it must find runs years ahead (for example Feb 29) without stepping minute by minute

Why this task: long code from a short spec, the case where a plan should be much shorter than the code.

## B-03: notifications package (hard, 5 files, about 250 lines)

a notifications package: templates.py with render(template, context) that fills {name} placeholders, raises MissingField for unknown names, and supports {{ and }} as literal braces; channels.py with an abstract Channel (send(recipient, text)) and EmailChannel and SmsChannel that append to an in-memory outbox list; SMS splits text longer than 160 characters into parts prefixed "(1/3) ", counting the prefix in the 160; preferences.py with PreferenceStore for per-user opt-out by channel name and quiet hours given as start and end hours that may wrap past midnight; dispatcher.py with Dispatcher(channels, preferences, clock) where clock() returns the current datetime, and dispatch(user, template, context, channels=None) renders once, skips opted-out channels, holds messages during the user's quiet hours in a pending queue that flush_pending() sends once quiet hours end, retries a channel that raises up to 3 times and then records it in a failures list, and drops a repeat of the same user and text within 10 minutes; __init__.py exports the public names

Why this task: the multi-file case, where planning the interfaces should matter most.
