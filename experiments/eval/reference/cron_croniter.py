"""Reference built on the croniter library, to check the tests themselves."""
from datetime import datetime
from croniter import croniter
class CronSchedule:
    def __init__(self, expr): self.expr = expr
def parse_cron(expr):
    if not isinstance(expr, str) or len(expr.split()) != 5:
        raise ValueError("cron expression must have 5 fields")
    if not croniter.is_valid(expr):
        raise ValueError("invalid cron expression")
    return CronSchedule(expr)
def next_run(expr, after):
    parse_cron(expr)
    return croniter(expr, after).get_next(datetime)
