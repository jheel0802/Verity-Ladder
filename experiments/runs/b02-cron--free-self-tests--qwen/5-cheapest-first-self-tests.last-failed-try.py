"""AI Triage lab: empty file for "Build feature". Open this file, right-click, Build feature in this file.
Not part of the bug hunt. See TRIAGE_ERRORS.md (Build a feature)."""
from datetime import datetime, timedelta


MONTH_NAMES = {
    'JAN': 1, 'FEB': 2, 'MAR': 3, 'APR': 4, 'MAY': 5, 'JUN': 6,
    'JUL': 7, 'AUG': 8, 'SEP': 9, 'OCT': 10, 'NOV': 11, 'DEC': 12
}
DOW_NAMES = {
    'SUN': 0, 'MON': 1, 'TUE': 2, 'WED': 3, 'THU': 4, 'FRI': 5, 'SAT': 6
}

class CronSchedule:
    def __init__(self, expr):
        self.expr = expr
        self.minutes, self.hours, self.doms, self.months, self.dows, self.dom_restricted, self.dow_restricted = parse_cron(expr)

def parse_cron(expr):
    if not isinstance(expr, str):
        raise ValueError("Cron expression must be a string")
    fields = expr.split()
    if len(fields) != 5:
        raise ValueError(f"Cron expression must have exactly 5 fields, got {len(fields)}")
    
    def parse_field(field, min_val, max_val, names=None, is_dow=False):
        values = set()
        for part in field.split(','):
            if not part:
                raise ValueError(f"Empty part in field '{field}'")
            
            step = 1
            if '/' in part:
                base, step_str = part.split('/', 1)
                if not step_str.isdigit() or int(step_str) == 0:
                    raise ValueError(f"Invalid step '{step_str}' in field '{field}'")
                step = int(step_str)
            else:
                base = part
            
            if base == '*':
                start, end = min_val, max_val
            elif '-' in base:
                start_str, end_str = base.split('-', 1)
                start = _parse_value(start_str, min_val, max_val, names, is_dow)
                end = _parse_value(end_str, min_val, max_val, names, is_dow)
                if start > end:
                    raise ValueError(f"Invalid range '{base}' in field '{field}'")
            else:
                val = _parse_value(base, min_val, max_val, names, is_dow)
                if '/' in part:
                    start, end = val, max_val
                else:
                    values.add(val)
                    continue
            
            for v in range(start, end + 1, step):
                values.add(v)
        
        if not values:
            raise ValueError(f"No valid values in field '{field}'")
        return values

    def _parse_value(val_str, min_val, max_val, names=None, is_dow=False):
        if names and val_str.upper() in names:
            return names[val_str.upper()]
        if not val_str.isdigit():
            raise ValueError(f"Invalid value '{val_str}'")
        val = int(val_str)
        if is_dow and val == 7:
            val = 0
        if val < min_val or val > max_val:
            raise ValueError(f"Value {val} out of range [{min_val}, {max_val}]")
        return val

    minutes = parse_field(fields[0], 0, 59)
    hours = parse_field(fields[1], 0, 23)
    doms = parse_field(fields[2], 1, 31)
    months = parse_field(fields[3], 1, 12, MONTH_NAMES)
    dows = parse_field(fields[4], 0, 7, DOW_NAMES, is_dow=True)
    
    # Normalize DOW 7 to 0
    if 7 in dows:
        dows.discard(7)
        dows.add(0)
    
    dom_restricted = fields[2] != '*'
    dow_restricted = fields[4] != '*'
    
    return minutes, hours, doms, months, dows, dom_restricted, dow_restricted

def next_run(expr, after):
    if not isinstance(after, datetime):
        raise ValueError("after must be a datetime")
    
    sched = CronSchedule(expr)
    minutes, hours, doms, months, dows, dom_restricted, dow_restricted = sched.minutes, sched.hours, sched.doms, sched.months, sched.dows, sched.dom_restricted, sched.dow_restricted
    
    # Start from the next minute strictly after 'after'
    current = after.replace(second=0, microsecond=0) + timedelta(minutes=1)
    
    # Iterate through months
    year = current.year
    month = current.month
    day = current.day
    
    # Helper to check if a specific date matches
    def date_matches(y, m, d):
        if m not in months:
            return False
        dom_match = d in doms
        # Python's weekday(): Monday=0, Sunday=6. Cron: Sunday=0, Saturday=6.
        # Convert Python weekday to Cron weekday
        py_weekday = datetime(y, m, d).weekday()
        cron_weekday = (py_weekday + 1) % 7
        dow_match = cron_weekday in dows
        
        if dom_restricted and dow_restricted:
            return dom_match or dow_match
        elif dom_restricted:
            return dom_match
        elif dow_restricted:
            return dow_match
        else:
            return True

    # We need to find the first matching minute.
    # To avoid stepping minute by minute, we can jump to the next valid month, then day, then hour, then minute.
    
    while True:
        # Check if current month is valid
        if month not in months:
            # Move to next month
            if month == 12:
                year += 1
                month = 1
            else:
                month += 1
            day = 1
            # Reset time to start of day
            current = datetime(year, month, day, 0, 0)
            continue
        
        # Check if current day is valid
        if not date_matches(year, month, day):
            # Move to next day
            current += timedelta(days=1)
            year = current.year
            month = current.month
            day = current.day
            # Reset time to start of day
            current = datetime(year, month, day, 0, 0)
            continue
        
        # If we are here, the date is valid.
        # Now find the next valid hour and minute.
        
        # If current time is already past the end of the day, move to next day
        if current.hour > 23:
            current += timedelta(days=1)
            year = current.year
            month = current.month
            day = current.day
            current = datetime(year, month, day, 0, 0)
            continue
            
        # Find next valid hour
        valid_hours = sorted([h for h in hours if h >= current.hour])
        if not valid_hours:
            # No valid hours left today, move to next day
            current += timedelta(days=1)
            year = current.year
            month = current.month
            day = current.day
            current = datetime(year, month, day, 0, 0)
            continue
            
        next_hour = valid_hours[0]
        
        # Find next valid minute
        if next_hour == current.hour:
            valid_minutes = sorted([m for m in minutes if m >= current.minute])
            if not valid_minutes:
                # No valid minutes left in this hour, move to next hour
                next_hour += 1
                if next_hour > 23:
                    current += timedelta(days=1)
                    year = current.year
                    month = current.month
                    day = current.day
                    current = datetime(year, month, day, 0, 0)
                    continue
                valid_minutes = sorted(minutes)
                if not valid_minutes:
                    current += timedelta(days=1)
                    year = current.year
                    month = current.month
                    day = current.day
                    current = datetime(year, month, day, 0, 0)
                    continue
                next_minute = valid_minutes[0]
            else:
                next_minute = valid_minutes[0]
        else:
            valid_minutes = sorted(minutes)
            if not valid_minutes:
                current += timedelta(days=1)
                year = current.year
                month = current.month
                day = current.day
                current = datetime(year, month, day, 0, 0)
                continue
            next_minute = valid_minutes[0]
            
        result = datetime(year, month, day, next_hour, next_minute)
        return result
